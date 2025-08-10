import json
from rest_framework import generics, status, permissions, views
from rest_framework.response import Response
from .models import TradeDocument, DocumentFile, ValidationRule, ValidationResult, Comment, CurrencyRate, AuditLog, UserPreference
from .serializers import UploadDocumentSerializer, TradeDocumentListSerializer, TradeDocumentDetailSerializer, DocumentFileSerializer, CommentSerializer, ValidationRuleSerializer, ValidationResultSerializer, CurrencyRateSerializer, UserPreferenceSerializer
from django.shortcuts import get_object_or_404
from django.db import transaction
from django.contrib.auth import get_user_model
from decimal import Decimal
from .utils import get_rate_to_aed, calculate_duties_from_hs
from rest_framework.parsers import MultiPartParser, FormParser
from django.db import transaction
from django.shortcuts import get_object_or_404
from .models import TradeDocument, DocumentFile, AuditLog
from .serializers import TradeDocumentDetailSerializer
from .tasks import extract_text_and_parse_task, aggregate_and_validate_for_document
User = get_user_model()

# Fields required as file uploads per doc type
REQUIRED_FIELDS = {
    TradeDocument.TYPE_INVOICE: ['hs_code','goods_description','unit_of_measure','quantity','weight','value','currency'],
    TradeDocument.TYPE_PACKING: ['hs_code','goods_description','unit_of_measure','quantity','gross_weight','net_weight','number_of_packages'],
    TradeDocument.TYPE_BOL: ['shipper','consignee','hs_code','weight','number_of_packages','bol_awb_number'],
    TradeDocument.TYPE_DELIVERY: ['consignee','container_number','port_of_discharge','currency','value','hs_code'],
}

class DocumentUploadView(views.APIView):
    """
    Expected multipart/form-data:
      - doc_type (string)
      - metadata (optional JSON string)
      - files with keys: 'invoice', 'packing_list', 'bol_awb', 'delivery_order', 'declaration'
        (if a file is missing we still create the TradeDocument but note missing doc types during validation)
    After creating DocumentFile rows we enqueue extraction tasks for each file.
    """
    parser_classes = (MultiPartParser, FormParser)
    permission_classes = [permissions.IsAuthenticated]

    @transaction.atomic
    def post(self, request, *args, **kwargs):
        user = request.user
        doc_type = request.data.get('doc_type', '').strip()
        metadata_raw = request.data.get('metadata')
        metadata = None
        if metadata_raw:
            try:
                import json
                metadata = json.loads(metadata_raw)
            except Exception:
                metadata = None

        doc = TradeDocument.objects.create(uploader=user, doc_type=doc_type, metadata=metadata or {})

        created_files = []
        expected_fields = ['invoice', 'packing_list', 'bol_awb', 'delivery_order', 'declaration']
        # Accept uploaded files in request.FILES; keys should be the names above.
        for key in expected_fields:
            if key in request.FILES:
                f = request.FILES[key]
                df = DocumentFile.objects.create(document=doc, field_name=key, file=f)
                created_files.append(df)

        # Enqueue extraction tasks for created files
        for df in created_files:
            df.extraction_status = DocumentFile.STATUS_PENDING
            df.extracted_text = ''
            df.save(update_fields=['extraction_status', 'extracted_text'])
            extract_text_and_parse_task.delay(df.id)

        try:
            AuditLog.objects.create(user=user, action='upload_document_5files', details={'doc_id': doc.id, 'uploaded_files': [df.field_name for df in created_files]})
        except Exception:
            pass

        serializer = TradeDocumentDetailSerializer(doc, context={'request': request})
        # Optionally run an initial aggregate validation (asynchronous or synchronous). We'll run sync once to give immediate feedback.
        agg = aggregate_and_validate_for_document(doc.id)
        return Response({'document': serializer.data, 'initial_validation': agg}, status=status.HTTP_201_CREATED)



class DocumentListView(generics.ListAPIView):
    serializer_class = TradeDocumentListSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        user = self.request.user
        qs = TradeDocument.objects.all().order_by('-created_at')
        if user.is_admin():
            return qs
        if user.is_reviewer():
            return (qs.filter(assigned_reviewer=user) | qs.filter(status=TradeDocument.STATUS_PENDING, assigned_reviewer__isnull=True)).distinct()
        return qs.filter(uploader=user)

class DocumentDetailView(generics.RetrieveAPIView):
    serializer_class = TradeDocumentDetailSerializer
    permission_classes = [permissions.IsAuthenticated]
    queryset = TradeDocument.objects.all()

class ApproveRejectView(views.APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, pk):
        doc = get_object_or_404(TradeDocument, pk=pk)
        action = request.data.get('action')
        comment = request.data.get('comment', '')

        if not request.user.is_admin():
            if not request.user.is_reviewer():
                return Response({'detail': 'Not permitted'}, status=403)
            if doc.assigned_reviewer and doc.assigned_reviewer != request.user:
                return Response({'detail': 'Document not assigned to you'}, status=403)

        if action == 'approve':
            doc.status = TradeDocument.STATUS_APPROVED
        elif action == 'reject':
            doc.status = TradeDocument.STATUS_REJECTED
        else:
            return Response({'detail': 'Invalid action'}, status=400)
        doc.save()
        if comment:
            Comment.objects.create(document=doc, user=request.user, text=comment)
        AuditLog.objects.create(user=request.user, action=f'{action}_document', details={'doc_id': doc.id})
        return Response({'detail': f'Document {action}d'})

class RunValidationView(views.APIView):
    """
    Endpoint to run the advanced aggregate validation for a TradeDocument.
    """
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, pk):
        doc = get_object_or_404(TradeDocument, pk=pk)
        # permission check - uploader or staff
        if request.user != doc.uploader and not getattr(request.user, 'is_staff', False):
            return Response({'detail': 'Not permitted'}, status=status.HTTP_403_FORBIDDEN)
        result = aggregate_and_validate_for_document(doc.id)
        return Response({'results': result}, status=status.HTTP_200_OK)

class CommentCreateView(generics.CreateAPIView):
    serializer_class = CommentSerializer
    permission_classes = [permissions.IsAuthenticated]

    def perform_create(self, serializer):
        serializer.save(user=self.request.user)
        AuditLog.objects.create(user=self.request.user, action='add_comment', details={'document': serializer.validated_data.get('document').id})

class CommentListView(generics.ListAPIView):
    serializer_class = CommentSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        doc_id = self.kwargs.get('pk')
        return Comment.objects.filter(document_id=doc_id).order_by('-created_at')

class CurrencyConvertView(views.APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        from_currency = request.query_params.get('from')
        amount = request.query_params.get('amount')
        if not from_currency or not amount:
            return Response({'detail': 'from and amount required'}, status=400)
        try:
            rate = get_rate_to_aed(from_currency)
            converted = (Decimal(str(amount)) * Decimal(str(rate))).quantize(Decimal('0.01'))
            return Response({'from': from_currency, 'amount': amount, 'to': 'AED', 'converted': str(converted)})
        except Exception as e:
            return Response({'detail': str(e)}, status=400)

class DocumentStatsView(views.APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        user = request.user
        qs = TradeDocument.objects.all()
        if not user.is_admin():
            if user.is_reviewer():
                qs = (qs.filter(assigned_reviewer=user) | qs.filter(status=TradeDocument.STATUS_PENDING, assigned_reviewer__isnull=True)).distinct()
            else:
                qs = qs.filter(uploader=user)
        total = qs.count()
        by_status = {}
        for status_choice, _ in TradeDocument.STATUS_CHOICES:
            by_status[status_choice] = qs.filter(status=status_choice).count()
        return Response({'total': total, 'by_status': by_status})

class UserPreferenceView(views.APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        pref, _ = UserPreference.objects.get_or_create(user=request.user)
        return Response(UserPreferenceSerializer(pref).data)

    def post(self, request):
        pref, _ = UserPreference.objects.get_or_create(user=request.user)
        serializer = UserPreferenceSerializer(pref, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data)

class ToggleDarkModeView(views.APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        pref, _ = UserPreference.objects.get_or_create(user=request.user)
        pref.dark_mode = not pref.dark_mode
        pref.save()
        return Response({'dark_mode': pref.dark_mode})



class TriggerExtractionView(views.APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, pk):
        doc = get_object_or_404(TradeDocument, pk=pk)
        # permission check - adjust to your roles/permissions logic
        if request.user != doc.uploader and not getattr(request.user, 'is_staff', False):
            return Response({'detail': 'Not permitted'}, status=status.HTTP_403_FORBIDDEN)

        enqueued = []
        for f in doc.files.all():
            f.extraction_status = DocumentFile.STATUS_PENDING
            f.extracted_text = ''
            f.save(update_fields=['extraction_status', 'extracted_text'])
            extract_text_and_parse_task.delay(f.id)
            enqueued.append(f.field_name)

        try:
            AuditLog.objects.create(user=request.user, action='trigger_extraction', details={'doc_id': doc.id, 'fields': enqueued})
        except Exception:
            pass

        return Response({'detail': 'Extraction enqueued', 'fields': enqueued}, status=status.HTTP_202_ACCEPTED)
