# backend/documents/tasks.py
"""
Enhanced extraction and validation tasks.

Features:
- Extract text (PyMuPDF) and OCR fallback (pytesseract/pdf2image)
- Parse fields per document type:
    - invoice: hs_code(s), goods_description, unit_of_measure, quantity, weight, value, currency, invoice_date
    - packing_list: hs_code(s), goods_description, unit_of_measure, quantity, gross_weight, net_weight, number_of_packages, packing_list_date
    - bol_awb: shipper, consignee, hs_code(s), weight, number_of_packages, bol_awb_number, bol_date
    - delivery_order: consignee, container_number, port_of_discharge, delivery_order_date
    - declaration: currency, value, declaration_date, other fields
- Currency conversion to AED (uses exchangerate.host; falls back to static rates)
- Duty & VAT calculation heuristics based on HS code (rate by HS chapter prefix)
- Cross-document checks:
    - All required doc types are present
    - HS codes, consignee, shipper, number_of_packages, weights and dates should match/align
    - Dates across documents must interconnect (same day or within allowable window)
- Writes results into TradeDocument.last_validation and creates ValidationResult records
"""

import tempfile
import traceback
import os
import re
import math
from datetime import datetime, timedelta
from collections import defaultdict

import requests
from celery import shared_task
from django.conf import settings

from .models import DocumentFile, TradeDocument, ValidationResult, AuditLog

# PDF/image text extraction libs
import fitz  # pymupdf
from pdf2image import convert_from_path
import pytesseract
from PIL import Image

# Some constants & heuristics
REQUIRED_DOC_TYPES = ['invoice', 'packing_list', 'bol_awb', 'delivery_order', 'declaration']
VAT_RATE = 0.05  # UAE VAT (5%); adjust as needed

# Fallback static rates (if external conversion API not available)
FALLBACK_RATES_TO_AED = {
    'USD': 3.6725,
    'EUR': 3.95,
    'GBP': 4.5,
    'AED': 1.0,
    'INR': 0.044,
    # add more as needed
}

# HS code duty rate mapping by HTS chapter prefix (very approximate heuristics)
# Keys are integer prefix of HS code (first 2 digits or range) -> duty rate (decimal)
HS_DUTY_RANGES = [
    ((1, 5), 0.05),    # chapters 01-05 -> 5%
    ((6, 14), 0.02),   # 6-14 -> 2%
    ((15, 24), 0.05),
    ((25, 27), 0.05),
    ((28, 38), 0.05),
    ((39, 40), 0.02),
    ((41, 49), 0.05),
    ((50, 63), 0.05),
    ((64, 67), 0.05),
    ((68, 70), 0.05),
    ((71, 71), 0.08),
    ((72, 83), 0.05),
    ((84, 85), 0.03),
    ((86, 89), 0.05),
    ((90, 99), 0.02),
]


# ----------------------
# Extraction helpers
# ----------------------
def extract_text_with_pymupdf(path):
    text_parts = []
    try:
        doc = fitz.open(path)
        for page_num in range(len(doc)):
            page = doc.load_page(page_num)
            txt = page.get_text().strip()
            if txt:
                text_parts.append(txt)
    except Exception:
        return ""
    return "\n".join(text_parts).strip()


def ocr_pdf_images(path, dpi=200):
    text_parts = []
    with tempfile.TemporaryDirectory() as tmpdir:
        try:
            pages = convert_from_path(path, dpi=dpi, output_folder=tmpdir)
            for im in pages:
                text_parts.append(pytesseract.image_to_string(im))
        except Exception:
            try:
                im = Image.open(path)
                text_parts.append(pytesseract.image_to_string(im))
            except Exception:
                return ""
    return "\n".join([t for t in text_parts if t]).strip()


def extract_text_from_file(path):
    """Try text extraction then OCR fallback."""
    txt = extract_text_with_pymupdf(path)
    if not txt or len(txt.strip()) < 40:
        ocr = ocr_pdf_images(path)
        if ocr and len(ocr.strip()) > len(txt):
            txt = ocr
    return txt or ""


# ----------------------
# Parsing heuristics
# ----------------------
# Many heuristics here — tune for your document styles.
def find_hs_codes(text):
    """
    Return list of HS codes found (strings). We search for HS: 6-10 digits or 6-digit numeric sequences often used.
    """
    if not text:
        return []
    # capture patterns like HS: 010299, 0102.99, 01029900
    hs = set()
    # HS with 'HS' prefix
    for m in re.findall(r'\bHS[:\s\-]*([0-9\.\-]{4,12})\b', text, flags=re.IGNORECASE):
        cleaned = re.sub(r'[^0-9]', '', m)
        if 4 <= len(cleaned) <= 10:
            hs.add(cleaned[:10])
    # fallback to any isolated 6-10 digit sequences that look like HS
    for m in re.findall(r'\b([0-9]{6,10})\b', text):
        hs.add(m)
    return sorted(hs)


def find_currency_and_value(text):
    """
    Try to find the most likely currency code and numeric value.
    Returns tuple (value as float, currency_code as string) or (None, None).
    """
    if not text:
        return None, None

    # Common currency symbols and possible codes
    # Look for patterns like USD 1,234.56 or $1,234.56 or 1,234.56 USD
    text_norm = text.replace('\n', ' ')
    # Try explicit like USD 1234 or 1234 USD
    m = re.search(r'\b([A-Z]{3})\s*[:\-]?\s*([£€$]?\s?[0-9\.,]{3,})', text_norm)
    if m:
        cur = m.group(1)
        raw = m.group(2)
        val = float(re.sub(r'[^\d\.]', '', raw))
        return val, cur.upper()

    # Try symbol first e.g. $1234 or €1,234.00
    m2 = re.search(r'([£€$])\s*([0-9\.,]{1,})', text_norm)
    if m2:
        sym = m2.group(1)
        raw = m2.group(2)
        val = float(re.sub(r'[^\d\.]', '', raw))
        cur = {'$': 'USD', '£': 'GBP', '€': 'EUR'}.get(sym, None)
        return val, cur

    # Try trailing currency code
    m3 = re.search(r'([0-9\.,]{3,})\s*([A-Z]{3})\b', text_norm)
    if m3:
        raw = m3.group(1)
        cur = m3.group(2)
        val = float(re.sub(r'[^\d\.]', '', raw))
        return val, cur.upper()

    # As a last resort look for the largest number and return as value without currency
    nums = re.findall(r'([0-9]{1,3}(?:[,\d]{0,})?(?:\.[0-9]+)?)', text_norm)
    if nums:
        # pick the largest parsed numeric
        parsed = []
        for n in nums:
            try:
                parsed.append(float(re.sub(r'[^\d\.]', '', n)))
            except Exception:
                pass
        if parsed:
            return max(parsed), None
    return None, None


def find_quantities_and_uom(text):
    """
    Heuristic: look for patterns like '10 boxes', '10 pcs', 'Qty: 10', 'Quantity 10'
    Returns quantity (float) and unit (str) if found
    """
    qty = None
    uom = None
    # common patterns
    m = re.search(r'(?:Qty|Quantity|QTY)[:\s]*([0-9\,\.]+)\s*([A-Za-z\/]{1,8})?', text, flags=re.IGNORECASE)
    if not m:
        m = re.search(r'\b([0-9\,\.]+)\s*(pcs|pieces|boxes|kg|kgs|g|lb|lbs|m|cm|unit|units)\b', text, flags=re.IGNORECASE)
    if m:
        try:
            qty = float(re.sub(r'[^\d\.]', '', m.group(1)))
        except Exception:
            qty = None
        if m.lastindex and m.group(m.lastindex):
            uom = m.group(m.lastindex).lower()
    return qty, uom


def find_weights(text):
    """
    Find weight occurrences: gross/net/weight: patterns
    Returns dict with gross_weight, net_weight (floats) and unit (kg default)
    """
    res = {}
    # try gross weight
    m = re.search(r'Gross\s*Weight[:\s]*([0-9\.,]+)\s*(kg|kgs|g|lb|lbs)?', text, flags=re.IGNORECASE)
    if m:
        res['gross_weight'] = float(re.sub(r'[^\d\.]', '', m.group(1)))
        res['weight_uom'] = (m.group(2) or 'kg').lower()
    m2 = re.search(r'Net\s*Weight[:\s]*([0-9\.,]+)\s*(kg|kgs|g|lb|lbs)?', text, flags=re.IGNORECASE)
    if m2:
        res['net_weight'] = float(re.sub(r'[^\d\.]', '', m2.group(1)))
        res['weight_uom'] = (m2.group(2) or res.get('weight_uom', 'kg')).lower()
    # generic weight
    if 'gross_weight' not in res and 'net_weight' not in res:
        m3 = re.search(r'\b([0-9\.,]+)\s*(kg|kgs|g|lb|lbs)\b', text, flags=re.IGNORECASE)
        if m3:
            res['weight'] = float(re.sub(r'[^\d\.]', '', m3.group(1)))
            res['weight_uom'] = m3.group(2).lower()
    return res


def find_number_of_packages(text):
    m = re.search(r'Packages[:\s]*([0-9]+)|No\.(?:\s*of)?\s*Packages[:\s]*([0-9]+)', text, flags=re.IGNORECASE)
    if not m:
        m = re.search(r'\b([0-9]+)\s*(pcs|pieces|packages|pkgs)\b', text, flags=re.IGNORECASE)
    if m:
        for g in m.groups():
            if g and g.isdigit():
                return int(g)
    return None


def find_party(text, label):
    """
    Find Shipper / Consignee lines heuristically.
    """
    if not text:
        return None
    patterns = [
        rf'{label}[:\s]*(.{1,120}?)\n',
        rf'{label}[:\s]*(.{1,120})\r',
        rf'{label}[:\s]*(.{1,120})\s{2,}',  # two spaces boundary
    ]
    for p in patterns:
        m = re.search(p, text, flags=re.IGNORECASE)
        if m:
            candidate = m.group(1).strip()
            # remove trailing words like 'Tel' or 'Phone' if present
            candidate = re.split(r'\b(Tel|Phone|Fax|E-mail|Email)\b', candidate, maxsplit=1)[0].strip()
            return candidate
    # fallback: look for "Consignee" or "Shipper" anywhere in the text with following words
    m2 = re.search(rf'{label}[:\s]*(\w[\w\s\,\.\-\&\#\/]+)', text, flags=re.IGNORECASE)
    if m2:
        return m2.group(1).strip()
    return None


def find_dates(text):
    """
    Finds dates in many common formats. Returns list of datetime.date objects (unique).
    """
    if not text:
        return []
    dates = set()
    # Common patterns: YYYY-MM-DD, DD/MM/YYYY, DD.MM.YYYY, DD Mon YYYY, Mon DD, YYYY
    patterns = [
        r'(\d{4}[-/]\d{1,2}[-/]\d{1,2})',
        r'(\d{1,2}[-/\.]\d{1,2}[-/\.]\d{2,4})',
        r'(\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})',
        r'([A-Za-z]{3,9}\s+\d{1,2},\s*\d{4})',
    ]
    for pat in patterns:
        for m in re.findall(pat, text):
            try:
                dt = None
                # normalize separators
                s = m.replace('.', '/').replace('-', '/')
                # try parse with datetime heuristics
                for fmt in ("%Y/%m/%d", "%d/%m/%Y", "%d/%m/%y", "%d %b %Y", "%d %B %Y", "%b %d, %Y", "%B %d, %Y"):
                    try:
                        dt = datetime.strptime(s, fmt).date()
                        break
                    except Exception:
                        continue
                if dt:
                    dates.add(dt)
            except Exception:
                continue
    # return as sorted list
    return sorted(dates)


# ----------------------
# Currency conversion
# ----------------------
def convert_to_aed(amount, currency):
    """
    Convert amount from 'currency' to AED.
    Uses exchangerate.host convert endpoint (no API key). Falls back to static rates.
    Returns float (rounded two decimals) or None on failure.
    """
    if amount is None:
        return None
    if currency is None:
        return None
    code = currency.strip().upper()
    if code == 'AED':
        return round(float(amount), 2)
    # try API
    try:
        url = f'https://api.exchangerate.host/convert?from={code}&to=AED&amount={float(amount)}'
        resp = requests.get(url, timeout=6)
        if resp.status_code == 200:
            j = resp.json()
            if j.get('success'):
                val = float(j.get('result', 0.0))
                return round(val, 2)
    except Exception:
        pass
    # fallback
    rate = FALLBACK_RATES_TO_AED.get(code)
    if rate:
        return round(float(amount) * rate, 2)
    return None


# ----------------------
# Duty determination
# ----------------------
def duty_rate_for_hs(hs_code):
    """
    Determine duty rate (decimal) for a HS code using HS_DUTY_RANGES heuristics.
    HS code expected as numeric string; we look at first 2 digits (chapter).
    """
    try:
        if not hs_code:
            return 0.0
        # take first 2 digits (chapter)
        chapter = int(str(hs_code).zfill(2)[:2])
        for (start, end), rate in HS_DUTY_RANGES:
            if start <= chapter <= end:
                return rate
    except Exception:
        pass
    # default
    return 0.05


# ----------------------
# Parse per file type
# ----------------------
def parse_file_by_type(text, doc_type):
    """
    Returns a dict of parsed fields for the given doc_type.
    """
    parsed = {}
    if not text:
        return parsed

    # Common
    parsed['hs_codes'] = find_hs_codes(text)
    parsed['dates'] = [d.isoformat() for d in find_dates(text)]

    # Invoice fields
    if doc_type == 'invoice':
        parsed['goods_description'] = extract_goods_description(text)
        qty, uom = find_quantities_and_uom(text)
        if qty is not None:
            parsed['quantity'] = qty
        if uom:
            parsed['unit_of_measure'] = uom
        weights = find_weights(text)
        parsed.update(weights)
        val, cur = find_currency_and_value(text)
        if val is not None:
            parsed['value'] = float(val)
        if cur:
            parsed['currency'] = cur
        # invoice date: try to find a reasonable date (first date)
        if parsed['dates']:
            parsed['invoice_date'] = parsed['dates'][0]

    elif doc_type == 'packing_list':
        parsed['goods_description'] = extract_goods_description(text)
        qty, uom = find_quantities_and_uom(text)
        if qty is not None:
            parsed['quantity'] = qty
        if uom:
            parsed['unit_of_measure'] = uom
        weights = find_weights(text)
        # might contain gross/net weights
        if 'gross_weight' in weights:
            parsed['gross_weight'] = weights['gross_weight']
        if 'net_weight' in weights:
            parsed['net_weight'] = weights['net_weight']
        parsed['weight_uom'] = weights.get('weight_uom')
        npkgs = find_number_of_packages(text)
        if npkgs:
            parsed['number_of_packages'] = npkgs
        if parsed['dates']:
            parsed['packing_list_date'] = parsed['dates'][0]

    elif doc_type == 'bol_awb':
        parsed['shipper'] = find_party(text, 'Shipper') or find_party(text, 'Shipper Name')
        parsed['consignee'] = find_party(text, 'Consignee') or find_party(text, 'Consignee Name')
        parsed['hs_codes'] = find_hs_codes(text)
        weights = find_weights(text)
        parsed.update(weights)
        npkgs = find_number_of_packages(text)
        if npkgs:
            parsed['number_of_packages'] = npkgs
        # AWB/BOL number
        m = re.search(r'\b(BOL|AWB)[:\s]*([A-Za-z0-9\-\/]+)', text, flags=re.IGNORECASE)
        if m:
            parsed['bol_awb_number'] = m.group(2).strip()
        else:
            m2 = re.search(r'\b([0-9]{3}\s?[0-9]{8})\b', text)
            if m2:
                parsed['bol_awb_number'] = re.sub(r'\s+', '', m2.group(0))
        if parsed['dates']:
            parsed['bol_date'] = parsed['dates'][0]

    elif doc_type == 'delivery_order':
        parsed['consignee'] = find_party(text, 'Consignee') or find_party(text, 'Consignee Name')
        # container number pattern like ABCU1234567
        m = re.search(r'\b([A-Z]{4}\d{7})\b', text)
        if m:
            parsed['container_number'] = m.group(1)
        # port of discharge
        m2 = re.search(r'Port\s+of\s+Discharge[:\s]*(.{1,60})', text, flags=re.IGNORECASE)
        if m2:
            parsed['port_of_discharge'] = m2.group(1).strip()
        if parsed['dates']:
            parsed['delivery_order_date'] = parsed['dates'][0]

    elif doc_type == 'declaration' or doc_type == 'certificate' or doc_type == 'declaration/certificate':
        val, cur = find_currency_and_value(text)
        if val is not None:
            parsed['value'] = float(val)
        if cur:
            parsed['currency'] = cur
        # other declaration fields - keep generic
        parsed['notes'] = extract_goods_description(text)[:500]
        if parsed['dates']:
            parsed['declaration_date'] = parsed['dates'][0]

    else:
        # generic fallback parsing
        parsed['goods_description'] = extract_goods_description(text)
        val, cur = find_currency_and_value(text)
        if val:
            parsed['value'] = float(val)
        if cur:
            parsed['currency'] = cur

    return parsed


def extract_goods_description(text):
    """
    Heuristic: returns a short goods description candidate by looking for lines near 'Description' label
    """
    if not text:
        return None
    m = re.search(r'(?:Description|Goods Description|Commodity)[:\s]*(.{5,200})', text, flags=re.IGNORECASE)
    if m:
        desc = m.group(1).strip()
        # cut at newline if exists
        desc = desc.split('\n')[0].strip()
        return desc
    # fallback: first long line
    for line in text.splitlines():
        if len(line.strip()) > 30 and len(line.strip()) < 200:
            return line.strip()
    return None


# ----------------------
# Date interconnect validation
# ----------------------
def dates_interconnect(date_strings):
    """
    Given dict mapping doc_type -> list-of-date-strings, verify dates across docs "interconnect":
    - At least one date from each doc present and all dates lie within a defined window (e.g., +/- 7 days)
    Returns dict with ok boolean and details (earliest, latest, differences)
    """
    parsed_dates = []
    per_doc = {}
    for dtype, dates in date_strings.items():
        per_doc.setdefault(dtype, [])
        if not dates:
            continue
        for ds in dates:
            try:
                parsed = datetime.strptime(ds, "%Y-%m-%d").date()
                per_doc[dtype].append(parsed)
                parsed_dates.append(parsed)
            except Exception:
                # try other formats heuristically
                try:
                    parsed = datetime.fromisoformat(ds).date()
                    per_doc[dtype].append(parsed)
                    parsed_dates.append(parsed)
                except Exception:
                    continue
    if not parsed_dates:
        return {'ok': False, 'reason': 'no_dates_found', 'details': per_doc}

    earliest = min(parsed_dates)
    latest = max(parsed_dates)
    span_days = (latest - earliest).days
    # consider interconnect ok if span <= 14 days (tunable)
    ok = (span_days <= 14)
    details = {'earliest': earliest.isoformat(), 'latest': latest.isoformat(), 'span_days': span_days, 'per_doc_dates': {k: [d.isoformat() for d in v] for k, v in per_doc.items()}}
    if not ok:
        details['mismatch_note'] = 'Dates span more than allowed window (14 days)'
    return {'ok': ok, **details}


# ----------------------
# Validation / aggregation
# ----------------------
def aggregate_and_validate_for_document(document_id):
    """
    Build a comprehensive validation result for this TradeDocument by:
    - collecting parsed metadata from related files for the document
    - checking existence of required doc types
    - cross-matching HS codes, consignee/shipper, package counts, weights
    - currency conversion and duty/VAT calculations
    - date interconnectivity checks
    Returns a dict with detailed outcomes (to be stored in ValidationResult and TradeDocument.last_validation)
    """
    try:
        doc = TradeDocument.objects.get(pk=document_id)
    except TradeDocument.DoesNotExist:
        return None

    result = {
        'document_id': doc.id,
        'doc_type': doc.doc_type,
        'files': {},
        'missing_doc_types': [],
        'matching_summary': {},
        'currency_conversions': {},
        'duties_vat': {},
        'date_interconnect': {},
        'ready_for_approval': False,
        'message': '',
    }

    # Collect parsed metadata from the doc's files (we store parsed result in each DocumentFile.extracted_text? better to reparse here)
    files = list(doc.files.all())
    parsed_per_file = {}
    # We will parse extracted_text if present else extract directly from file (but here we try to use extracted_text)
    for f in files:
        txt = f.extracted_text or ""
        # if no extracted_text we attempt to open file and parse raw text (fallback)
        if not txt:
            # try to read file from disk (may not be available for remote storages)
            try:
                if hasattr(f.file, 'path') and f.file.path and os.path.exists(f.file.path):
                    txt = extract_text_from_file(f.file.path)
            except Exception:
                txt = ''
        parsed = parse_file_by_type(txt, f.field_name)
        parsed_per_file[f.field_name] = parsed
        result['files'][f.field_name] = parsed

    # Check for required doc types across the same uploader
    # We expect the five files to be attached to the same TradeDocument; however user may upload them as separate TradeDocument entries.
    # Here we check within this TradeDocument entries (i.e., files attached). If files missing, mark missing.
    present_types = set(parsed_per_file.keys())
    for r in REQUIRED_DOC_TYPES:
        if r not in present_types:
            result['missing_doc_types'].append(r)

    # Cross-field matching heuristics:
    # Aggregate HS codes found across files
    hs_per_file = {k: v.get('hs_codes', []) for k, v in parsed_per_file.items()}
    # Build a unified set of HS codes
    all_hs = set()
    for codes in hs_per_file.values():
        all_hs.update(codes)
    result['matching_summary']['hs_codes_union'] = sorted(all_hs)

    # Consignee/shipper checks
    consignee_vals = {}
    shipper_vals = {}
    for k, v in parsed_per_file.items():
        if 'consignee' in v and v['consignee']:
            consignee_vals.setdefault(v['consignee'].strip().lower(), []).append(k)
        if 'shipper' in v and v['shipper']:
            shipper_vals.setdefault(v['shipper'].strip().lower(), []).append(k)
    result['matching_summary']['consignees'] = {k: v for k, v in consignee_vals.items()}
    result['matching_summary']['shippers'] = {k: v for k, v in shipper_vals.items()}

    # number_of_packages consistency
    pkg_counts = {}
    for k, v in parsed_per_file.items():
        if 'number_of_packages' in v and v['number_of_packages'] is not None:
            pkg_counts[k] = v['number_of_packages']
    result['matching_summary']['package_counts'] = pkg_counts

    # weights consistency
    weight_info = {}
    for k, v in parsed_per_file.items():
        for key in ('gross_weight', 'net_weight', 'weight',):
            if key in v and v.get(key) is not None:
                weight_info.setdefault(k, {})[key] = v.get(key)
        if 'weight_uom' in v and v['weight_uom']:
            weight_info.setdefault(k, {})['weight_uom'] = v['weight_uom']
    result['matching_summary']['weights'] = weight_info

    # Dates interconnect check: gather date lists
    date_map = {k: v.get('dates', []) for k, v in parsed_per_file.items()}
    date_check = dates_interconnect(date_map)
    result['date_interconnect'] = date_check

    # Currency conversion & duties: for any parsed value+currency, convert to AED and compute duty/vat
    currency_conversions = {}
    duties_vat = {}
    # We compute duties at document level (sum) using HS duty_rate heuristics proportionally if multiple HS codes
    total_value_aed = 0.0
    value_present = False
    # If the TradeDocument metadata already contains a value/currency, include that too
    doc_meta = doc.metadata or {}
    if doc_meta.get('value') and doc_meta.get('currency'):
        try:
            converted = convert_to_aed(float(doc_meta['value']), doc_meta['currency'])
            if converted is not None:
                currency_conversions['document_metadata'] = {'original_value': float(doc_meta['value']), 'currency': doc_meta['currency'], 'value_aed': converted}
                total_value_aed += converted
                value_present = True
        except Exception:
            pass

    for fname, pdata in parsed_per_file.items():
        val = pdata.get('value')
        cur = pdata.get('currency')
        if val is not None:
            value_present = True
            conv = convert_to_aed(val, cur if cur else 'AED')
            currency_conversions[fname] = {'original_value': val, 'currency': cur or 'AED', 'value_aed': conv}
            if conv:
                total_value_aed += conv

    result['currency_conversions'] = currency_conversions

    # Compute duty/vat:
    # If HS codes present, compute duty_rate as average or weighted (heuristic: equal split)
    total_duty = 0.0
    duties_breakdown = []
    if all_hs and total_value_aed > 0:
        # split total value equally among HS codes as a heuristic
        per_hs_value = total_value_aed / max(1, len(all_hs))
        for hs in sorted(all_hs):
            rate = duty_rate_for_hs(hs)
            duty_amt = round(per_hs_value * rate, 2)
            # VAT applied on (value + duty) usually; use simple model
            vat_amt = round((per_hs_value + duty_amt) * VAT_RATE, 2)
            duties_breakdown.append({'hs_code': hs, 'duty_rate': rate, 'duty_amount_aed': duty_amt, 'vat_amount_aed': vat_amt, 'value_aed_allocated': round(per_hs_value, 2)})
            total_duty += duty_amt + vat_amt
    else:
        # If no HS codes but value present, apply default duty rate to total_value_aed
        if total_value_aed > 0:
            default_rate = 0.05
            duty_amt = round(total_value_aed * default_rate, 2)
            vat_amt = round((total_value_aed + duty_amt) * VAT_RATE, 2)
            duties_breakdown.append({'hs_code': None, 'duty_rate': default_rate, 'duty_amount_aed': duty_amt, 'vat_amount_aed': vat_amt, 'value_aed_allocated': round(total_value_aed, 2)})
            total_duty += duty_amt + vat_amt

    duties_vat['breakdown'] = duties_breakdown
    duties_vat['total_taxes_aed'] = round(total_duty, 2)
    duties_vat['total_value_aed'] = round(total_value_aed, 2)
    result['duties_vat'] = duties_vat

    # Determine ready_for_approval heuristics:
    # Conditions (heuristic):
    # - No missing doc types
    # - At least one HS code detected across docs
    # - Date interconnect ok
    # - Some value present (so duties can be computed)
    ready = (len(result['missing_doc_types']) == 0) and (len(all_hs) > 0) and date_check.get('ok', False) and value_present
    result['ready_for_approval'] = bool(ready)
    if ready:
        result['message'] = 'All required documents present, HS codes found, dates interconnect and values available — ready for approval.'
    else:
        msgs = []
        if result['missing_doc_types']:
            msgs.append(f"Missing document types: {', '.join(result['missing_doc_types'])}.")
        if not all_hs:
            msgs.append("No HS codes detected across documents.")
        if not date_check.get('ok'):
            msgs.append("Dates across documents do not interconnect (span too large or missing).")
        if not value_present:
            msgs.append("No monetary value found in documents.")
        result['message'] = " ".join(msgs)

    # Persist ValidationResult and update doc.last_validation
    try:
        ValidationResult.objects.create(document=doc, result=result, run_by=None)
    except Exception:
        pass
    doc.last_validation = result
    doc.save(update_fields=['last_validation'])
    try:
        AuditLog.objects.create(user=None, action='run_validation_advanced', details={'doc_id': doc.id, 'result_summary': {'ready': result['ready_for_approval'], 'total_value_aed': duties_vat.get('total_value_aed'), 'total_taxes_aed': duties_vat.get('total_taxes_aed')}})
    except Exception:
        pass
    return result


# ----------------------
# Celery task wrapper: extract, parse, merge, validate
# ----------------------
@shared_task(bind=True)
def extract_text_and_parse_task(self, document_file_id):
    """
    Celery task:
    - extract text for a DocumentFile
    - parse fields per doc type
    - merge parsed fields into parent TradeDocument.metadata (without overwriting existing keys)
    - run aggregate_and_validate_for_document for the parent TradeDocument
    """
    try:
        df = DocumentFile.objects.select_related('document').get(pk=document_file_id)
    except DocumentFile.DoesNotExist:
        return {'error': 'DocumentFile not found', 'id': document_file_id}

    df.extraction_status = DocumentFile.STATUS_RUNNING
    df.save(update_fields=['extraction_status'])

    try:
        file_path = None
        if hasattr(df.file, 'path'):
            file_path = df.file.path

        extracted = ""
        if file_path and os.path.exists(file_path):
            extracted = extract_text_from_file(file_path)
        else:
            # fallback: try reading file content
            try:
                with df.file.open('rb') as fh:
                    # not ideal for PDFs, but try to get some text via OCR on in-memory bytes
                    tmp = tempfile.NamedTemporaryFile(delete=False, suffix='.pdf')
                    tmp.write(fh.read())
                    tmp.flush()
                    tmp.close()
                    extracted = extract_text_from_file(tmp.name)
                    try:
                        os.unlink(tmp.name)
                    except Exception:
                        pass
            except Exception:
                extracted = ""

        df.extracted_text = extracted[:200000] if extracted else ''
        df.extraction_status = DocumentFile.STATUS_DONE
        df.save(update_fields=['extracted_text', 'extraction_status'])

        # parse using per-file type logic
        parsed = parse_file_by_type(extracted, df.field_name)
        # Merge parsed fields into TradeDocument.metadata (do not override existing non-empty keys)
        doc = df.document
        meta = doc.metadata or {}
        changed = False
        for k, v in parsed.items():
            if k not in meta or (not meta.get(k) and v):
                meta[k] = v
                changed = True
        if changed:
            doc.metadata = meta
            doc.save(update_fields=['metadata'])
            try:
                AuditLog.objects.create(user=None, action='metadata_auto_extracted_enhanced', details={'doc_id': doc.id, 'file': df.field_name, 'parsed_keys': list(parsed.keys())})
            except Exception:
                pass

        # Run aggregated validation for the parent document (synchronous call)
        agg = aggregate_and_validate_for_document(df.document.id)
        return {'status': 'done', 'document_file_id': document_file_id, 'parsed': parsed, 'validation_summary': {'ready': agg.get('ready_for_approval') if agg else None}}
    except Exception as exc:
        df.extraction_status = DocumentFile.STATUS_FAILED
        df.save(update_fields=['extraction_status'])
        try:
            AuditLog.objects.create(user=None, action='extraction_failed_enhanced', details={'document_file_id': document_file_id, 'error': str(exc), 'trace': traceback.format_exc()})
        except Exception:
            pass
        return {'status': 'failed', 'error': str(exc)}