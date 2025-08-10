// frontend/src/pages/UploadDocument.js
import React, { useState } from 'react';
import api from '../services/api';
import { useNavigate } from 'react-router-dom';

const REQUIRED_ROLES = ['invoice', 'packing_list', 'bol_awb', 'delivery_order', 'declaration'];

const ROLE_LABELS = {
  invoice: 'Invoice',
  packing_list: 'Packing List',
  bol_awb: 'BOL / AWB',
  delivery_order: 'Delivery Order',
  declaration: 'Declaration / Certificate',
};

// Simple heuristics to guess role from filename
function guessRoleFromFilename(filename) {
  const n = (filename || '').toLowerCase();
  if (!n) return null;
  if (n.includes('invoice') || n.includes('inv')) return 'invoice';
  if (n.includes('packing') || n.includes('packinglist') || n.includes('pack')) return 'packing_list';
  if (n.includes('bol') || n.includes('awb') || n.includes('airway') || n.includes('billoflading')) return 'bol_awb';
  if (n.includes('delivery') || n.includes('d.o') || n.includes('do') || n.includes('deliveryorder')) return 'delivery_order';
  if (n.includes('declaration') || n.includes('certificate') || n.includes('cert')) return 'declaration';
  return null;
}

export default function UploadDocument() {
  const navigate = useNavigate();

  const [metadataText, setMetadataText] = useState('{}');
  const [uploadedFiles, setUploadedFiles] = useState([]); // [{id, file, assignedRole}]
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState(null);

  const handleFilesSelected = (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;

    const next = files.map((f, idx) => {
      const guessed = guessRoleFromFilename(f.name);
      return {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 9)}_${idx}`,
        file: f,
        assignedRole: guessed,
      };
    });

    setUploadedFiles(prev => {
      const existingKeys = new Set(prev.map(p => `${p.file.name}::${p.file.size}`));
      const merged = [...prev];
      next.forEach(nf => {
        const key = `${nf.file.name}::${nf.file.size}`;
        if (!existingKeys.has(key)) merged.push(nf);
      });
      return merged;
    });

    e.target.value = null;
  };

  const removeFile = (id) => {
    setUploadedFiles(prev => prev.filter(p => p.id !== id));
  };

  const assignRole = (id, role) => {
    setUploadedFiles(prev => prev.map(p => (p.id === id ? { ...p, assignedRole: role || null } : p)));
  };

  const autoDetectRoles = () => {
    setUploadedFiles(prev => prev.map(p => ({ ...p, assignedRole: guessRoleFromFilename(p.file.name) })));
    setMessage({ type: 'info', text: 'Auto-detection applied. Please review assignments before submitting.' });
  };

  const clearAll = () => {
    setUploadedFiles([]);
  };

  const computeAssignments = (files) => {
    const map = {};
    for (const p of files) {
      if (p.assignedRole) {
        map[p.assignedRole] = map[p.assignedRole] || [];
        map[p.assignedRole].push(p.file.name);
      }
    }
    return map;
  };

  const validateBeforeSubmit = (files) => {
    const assignedRoles = computeAssignments(files);
    const missing = REQUIRED_ROLES.filter(r => !assignedRoles[r] || assignedRoles[r].length === 0);
    const unassignedFiles = files.filter(f => !f.assignedRole);
    return { ok: missing.length === 0, missing, assignedRoles, unassignedFiles };
  };

  // Attempt to auto-resolve missing roles:
  // 1) Try guessing from filename for unassigned files
  // 2) If still missing, ask user to auto-fill remaining missing roles from remaining unassigned files (order-based)
  const tryAutoResolveMissing = async (currentFiles) => {
    let files = currentFiles.map(f => ({ ...f }));
    // Step 1: guess for unassigned
    let changed = false;
    files = files.map(f => {
      if (!f.assignedRole) {
        const g = guessRoleFromFilename(f.file.name);
        if (g && !files.some(x => x.assignedRole === g)) {
          changed = true;
          return { ...f, assignedRole: g };
        }
      }
      return f;
    });

    const v1 = validateBeforeSubmit(files);
    if (v1.ok) return { success: true, files };

    // Step 2: If still missing, if there are unassigned files, offer to auto-fill (user confirm)
    const remainMissing = v1.missing;
    const remainUnassigned = v1.unassignedFiles;
    if (remainMissing.length > 0 && remainUnassigned.length > 0) {
      // Show a confirm dialog describing what would happen
      const confirmMsg = `The following roles are still missing: ${remainMissing.join(', ')}.\n` +
                         `There are ${remainUnassigned.length} unassigned file(s). ` +
                         `Do you want to auto-assign the remaining files to the missing roles automatically (one file per missing role)?\n\n` +
                         `If you cancel, you can manually assign the roles before submitting.`;
      if (window.confirm(confirmMsg)) {
        // assign in order: map first unassigned to first missing, etc, but avoid overwriting roles already present
        const unassignedList = remainUnassigned.slice();
        const newFiles = files.map(f => ({ ...f }));
        for (let i = 0; i < remainMissing.length && unassignedList.length > 0; i++) {
          const role = remainMissing[i];
          // pick the first unassigned file
          const uf = unassignedList.shift();
          // find it in newFiles and set role
          const idx = newFiles.findIndex(x => x.id === uf.id);
          if (idx !== -1) {
            newFiles[idx].assignedRole = role;
          }
        }
        const v2 = validateBeforeSubmit(newFiles);
        if (v2.ok) return { success: true, files: newFiles };
        // if still not ok, fall through to failure
      } else {
        return { success: false, reason: 'user_declined_autoassign', files };
      }
    }

    return { success: false, reason: 'missing_roles', files };
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setMessage(null);

    let metadata = {};
    try {
      metadata = JSON.parse(metadataText || '{}');
    } catch (err) {
      setMessage({ type: 'danger', text: 'Invalid JSON in metadata' });
      return;
    }

    if (uploadedFiles.length === 0) {
      setMessage({ type: 'danger', text: 'Please upload at least one file.' });
      return;
    }

    // First quick validation
    const v = validateBeforeSubmit(uploadedFiles);
    if (!v.ok) {
      // try auto-resolve (guess filenames and/or prompt user)
      const auto = await tryAutoResolveMissing(uploadedFiles);
      if (!auto.success) {
        if (auto.reason === 'user_declined_autoassign') {
          setMessage({ type: 'warning', text: 'Submission cancelled. Please assign the missing roles or enable auto-assign.' });
          // update UI with guessed assignments (if any changes)
          setUploadedFiles(auto.files);
          return;
        }
        setUploadedFiles(auto.files);
        setMessage({ type: 'danger', text: `Missing required document roles: ${v.missing.join(', ')}. Assign each uploaded file to the correct role before submitting.` });
        return;
      } else {
        // auto.files contains resolved assignments
        setUploadedFiles(auto.files);
      }
    }

    // Final validation (after possible auto-resolve)
    const finalValidation = validateBeforeSubmit(uploadedFiles);
    if (!finalValidation.ok) {
      setMessage({ type: 'danger', text: `Missing required document roles: ${finalValidation.missing.join(', ')}. Please assign them.` });
      return;
    }

    // Prepare FormData
    const fd = new FormData();
    fd.append('metadata', JSON.stringify(metadata));

    // append files using the assigned role as the key; only one per role
    const appendedRoles = new Set();
    for (const entry of uploadedFiles) {
      const role = entry.assignedRole;
      if (!role) continue;
      if (!REQUIRED_ROLES.includes(role)) continue;
      if (appendedRoles.has(role)) continue; // only one per role
      fd.append(role, entry.file, entry.file.name);
      appendedRoles.add(role);
    }

    setSubmitting(true);
    try {
      const res = await api.post('/documents/upload/', fd, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      setMessage({ type: 'success', text: 'Upload successful. Validation has been triggered.' });
      const createdDoc = res.data.document || res.data;
      const id = createdDoc?.id || (res.data?.id ? res.data.id : null);
      if (id) {
        navigate(`/documents/${id}`);
      } else if (res.data.document?.id) {
        navigate(`/documents/${res.data.document.id}`);
      } else {
        navigate('/documents');
      }
    } catch (err) {
      console.error('Upload error', err);
      const text = err.response?.data?.detail || err.response?.data || 'Upload failed';
      setMessage({ type: 'danger', text: JSON.stringify(text) });
    } finally {
      setSubmitting(false);
    }
  };

  const roleOptionsForSelect = () => REQUIRED_ROLES.map(r => ({ value: r, label: ROLE_LABELS[r] }));

  // UI: show which roles are missing to guide user
  const assignedSummary = computeAssignments(uploadedFiles);
  const missingRolesNow = REQUIRED_ROLES.filter(r => !assignedSummary[r] || assignedSummary[r].length === 0);

  return (
    <div className="container py-4">
      <h3>Upload Shipment Documents</h3>
      <p className="text-muted">Upload the required documents. File names can be any; assign each file to one of the required document roles below. You can use Auto-detect to help. All five roles are recommended for full validation.</p>

      {message && <div className={`alert alert-${message.type}`}>{message.text}</div>}

      <form onSubmit={handleSubmit}>
        <div className="mb-3">
          <label className="form-label">Select files (you can select multiple)</label>
          <input type="file" accept=".pdf,image/*" className="form-control" multiple onChange={handleFilesSelected} />
          <div className="form-text">You may upload all files at once. Filenames can be anything.</div>
        </div>

        <div className="mb-3">
          <button type="button" className="btn btn-sm btn-outline-secondary me-2" onClick={autoDetectRoles}>Auto-detect roles</button>
          <button type="button" className="btn btn-sm btn-outline-danger" onClick={clearAll}>Clear all files</button>
        </div>

        <div className="mb-3">
          <strong>Missing roles: </strong>
          {missingRolesNow.length === 0 ? <span className="text-success">None</span> : <span className="text-danger">{missingRolesNow.join(', ')}</span>}
        </div>

        <div className="mb-4">
          <h6>Uploaded files</h6>
          {uploadedFiles.length === 0 && <div className="text-muted">No files added yet.</div>}
          {uploadedFiles.map((p) => (
            <div key={p.id} className="d-flex align-items-center mb-2 border rounded p-2">
              <div style={{width:48, height:48, background:'#f7f7f9', borderRadius:6, display:'flex', alignItems:'center', justifyContent:'center', marginRight:12}}>
                <i className="bi bi-file-earmark-fill" />
              </div>
              <div style={{flex:1}}>
                <div className="fw-semibold">{p.file.name}</div>
                <div className="small text-muted">{(p.file.size/1024).toFixed(1)} KB</div>
              </div>

              <div style={{width:220}} className="me-2">
                <select className="form-select form-select-sm" value={p.assignedRole || ''} onChange={(e)=>assignRole(p.id, e.target.value || null)}>
                  <option value="">-- Assign role --</option>
                  {roleOptionsForSelect().map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                </select>
              </div>

              <div>
                <button type="button" className="btn btn-sm btn-outline-danger" onClick={()=>removeFile(p.id)}>Remove</button>
              </div>
            </div>
          ))}
        </div>

        <div className="mb-3">
          <label className="form-label">Metadata (JSON) - optional</label>
          <textarea className="form-control" rows="4" value={metadataText} onChange={e=>setMetadataText(e.target.value)} />
          <div className="form-text">Optional metadata will be merged into the document record. Leave as {} if none.</div>
        </div>

        <div className="d-flex justify-content-end">
          <button className="btn btn-primary" type="submit" disabled={submitting}>
            {submitting ? <span className="spinner-border spinner-border-sm me-2" /> : null}
            Upload & Validate
          </button>
        </div>
      </form>
    </div>
  );
}