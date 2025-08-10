// frontend/src/pages/DocumentDetail.js
import React, { useEffect, useState, useRef } from 'react';
import api from '../services/api';
import { useParams } from 'react-router-dom';

export default function DocumentDetail() {
  const { id } = useParams();
  const [doc, setDoc] = useState(null);
  const [comment, setComment] = useState('');
  const [message, setMessage] = useState(null);
  const [validationRunning, setValidationRunning] = useState(false);
  const [extractionRunning, setExtractionRunning] = useState(false);
  const [editingMetadata, setEditingMetadata] = useState(false);
  const [metadataDraft, setMetadataDraft] = useState({});
  const [polling, setPolling] = useState(false);
  const pollRef = useRef(null);

  async function load() {
    try {
      const res = await api.get(`/documents/${id}/`);
      setDoc(res.data);
    } catch (err) {
      console.error(err);
    }
  }

  useEffect(() => {
    load();
    return () => {
      if (pollRef.current) {
        clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };
  }, [id]);

  const postComment = async () => {
    if (!comment) return;
    try {
      await api.post('/documents/comments/create/', { document: id, text: comment });
      setComment('');
      await load();
    } catch (err) {
      setMessage({ type: 'danger', text: 'Failed to post comment' });
    }
  };

  const runValidation = async () => {
    setValidationRunning(true);
    setMessage(null);
    try {
      const res = await api.post(`/documents/${id}/validate/`);
      const results = res.data.results;
      setMessage({ type: 'info', text: results.message || 'Validation run completed' });
      await load();
    } catch (err) {
      setMessage({ type: 'danger', text: err.response?.data?.detail || 'Validation failed' });
    } finally {
      setValidationRunning(false);
    }
  };

  const triggerExtraction = async () => {
    setExtractionRunning(true);
    setMessage(null);
    try {
      await api.post(`/documents/${id}/extract/`);
      setMessage({ type: 'info', text: 'Extraction enqueued. Polling for updates...' });
      startPolling();
    } catch (err) {
      setMessage({ type: 'danger', text: err.response?.data?.detail || 'Extraction trigger failed' });
      setExtractionRunning(false);
    }
  };

  const startPolling = () => {
    if (pollRef.current) return;
    let attempts = 0;
    pollRef.current = setInterval(async () => {
      attempts += 1;
      try {
        const res = await api.get(`/documents/${id}/`);
        setDoc(res.data);
        const statuses = (res.data.files || []).map(f => f.extraction_status);
        const pending = statuses.filter(s => ['pending', 'running'].includes(s));
        if (pending.length === 0 || attempts > 60) {
          clearInterval(pollRef.current);
          pollRef.current = null;
          setExtractionRunning(false);
        }
      } catch (err) {
        console.error('poll error', err);
      }
    }, 2000);
  };

  const openEditMetadata = () => {
    setMetadataDraft(doc?.metadata || {});
    setEditingMetadata(true);
  };

  const saveMetadata = async () => {
    try {
      await api.patch(`/documents/${id}/metadata/`, { metadata: metadataDraft });
      setEditingMetadata(false);
      setMessage({ type: 'success', text: 'Metadata saved' });
      await load();
    } catch (err) {
      setMessage({ type: 'danger', text: err.response?.data?.detail || 'Failed to save metadata' });
    }
  };

  const approveReject = async (action) => {
    try {
      await api.post(`/documents/${id}/approve_reject/`, { action, comment: '' });
      setMessage({ type: 'success', text: `Document ${action}d` });
      await load();
    } catch (err) {
      setMessage({ type: 'danger', text: err.response?.data?.detail || 'Action failed' });
    }
  };

  if (!doc) return <div className="text-center py-5"><div className="spinner-border" /></div>;

  const lastValidation = doc.last_validation || null;

  return (
    <div className="container py-4">
      <div className="d-flex justify-content-between align-items-start mb-3">
        <div>
          <h4 className="mb-0">Document #{doc.id}</h4>
          <div className="small text-muted">{doc.doc_type} — Uploaded by {doc.uploader}</div>
        </div>
        <div>
          <button className="btn btn-success me-2" onClick={()=>approveReject('approve')}>Approve</button>
          <button className="btn btn-danger me-2" onClick={()=>approveReject('reject')}>Reject</button>
          <button className="btn btn-outline-secondary me-2" onClick={runValidation} disabled={validationRunning}>
            {validationRunning ? <span className="spinner-border spinner-border-sm" /> : 'Run Validation'}
          </button>
          <button className="btn btn-outline-primary me-2" onClick={triggerExtraction} disabled={extractionRunning}>
            {extractionRunning ? <span className="spinner-border spinner-border-sm" /> : 'Run OCR / Extract'}
          </button>
          <button className="btn btn-outline-dark" onClick={openEditMetadata}>Edit Metadata</button>
        </div>
      </div>

      {message && <div className={`alert alert-${message.type}`}>{message.text}</div>}

      <div className="card mb-3">
        <div className="card-body">
          <h6>Files & Extraction</h6>
          <div className="row gy-3">
            {doc.files && doc.files.length > 0 ? doc.files.map(f => (
              <div className="col-md-4" key={f.id}>
                <div className="card h-100">
                  <div className="card-body d-flex flex-column">
                    <div className="d-flex align-items-start mb-2">
                      <div className="me-2" style={{width:36, height:36, background:'#eef2f7', display:'flex', alignItems:'center', justifyContent:'center', borderRadius:6}}>
                        <i className="bi bi-file-earmark-text-fill text-primary"></i>
                      </div>
                      <div style={{flex:1}}>
                        <div className="fw-semibold text-capitalize">{f.field_name}</div>
                        <div className="small text-muted">{new Date(f.uploaded_at).toLocaleString()}</div>
                        <div className="mt-2">
                          <span className={`badge ${f.extraction_status === 'done' ? 'bg-success' : f.extraction_status === 'running' ? 'bg-info' : f.extraction_status === 'failed' ? 'bg-danger' : 'bg-secondary'}`}>
                            {f.extraction_status}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="mt-2">
                      <div className="small text-muted">Extracted snippet:</div>
                      <div className="small text-break" style={{maxHeight: 120, overflow: 'auto', whiteSpace: 'pre-wrap'}}>
                        {f.extracted_text ? f.extracted_text : <span className="text-muted">No text extracted yet</span>}
                      </div>
                    </div>

                    <div className="mt-auto d-flex gap-2">
                      {f.file_url ? <a className="btn btn-sm btn-outline-primary" href={f.file_url} target="_blank" rel="noreferrer">View</a> : null}
                      {f.file_url ? <a className="btn btn-sm btn-outline-secondary" href={f.file_url} download>Download</a> : null}
                    </div>
                  </div>
                </div>
              </div>
            )) : <div className="col-12"><div className="text-muted">No files found</div></div>}
          </div>
        </div>
      </div>

      <div className="row gy-3">
        <div className="col-md-7">
          <div className="card mb-3">
            <div className="card-body">
              <h6>Auto-extracted Metadata</h6>
              <pre style={{whiteSpace:'pre-wrap', wordBreak:'break-word'}}>{JSON.stringify(doc.metadata || {}, null, 2)}</pre>
            </div>
          </div>

          <div className="card mb-3">
            <div className="card-body">
              <h6>Validation Result</h6>
              {lastValidation ? (
                <div>
                  <div className="mb-2"><strong>Status:</strong> {lastValidation.ready_for_approval ? <span className="badge bg-success">Ready</span> : <span className="badge bg-warning">Not Ready</span>}</div>
                  <div className="mb-2"><strong>Message:</strong> {lastValidation.message}</div>

                  <div className="mb-3">
                    <strong>Dates Interconnect:</strong>
                    <pre>{JSON.stringify(lastValidation.date_interconnect || {}, null, 2)}</pre>
                  </div>

                  <div className="mb-3">
                    <strong>HS Codes (union):</strong>
                    <div>{(lastValidation.matching_summary && lastValidation.matching_summary.hs_codes_union) ? (lastValidation.matching_summary.hs_codes_union.join(', ')) : 'None'}</div>
                  </div>

                  <div className="mb-3">
                    <strong>Currency conversions (to AED):</strong>
                    <pre>{JSON.stringify(lastValidation.currency_conversions || {}, null, 2)}</pre>
                  </div>

                  <div className="mb-3">
                    <strong>Duties & VAT breakdown:</strong>
                    <pre>{JSON.stringify(lastValidation.duties_vat || {}, null, 2)}</pre>
                  </div>

                </div>
              ) : <div className="text-muted">No validation results yet</div>}
            </div>
          </div>
        </div>

        <div className="col-md-5">
          <div className="card mb-3">
            <div className="card-body">
              <h6>Comments</h6>
              <div className="mb-2">
                <textarea className="form-control mb-2" rows="2" value={comment} onChange={e=>setComment(e.target.value)} />
                <div className="d-flex justify-content-end">
                  <button className="btn btn-primary" onClick={postComment}>Post Comment</button>
                </div>
              </div>

              <ul className="list-group">
                {(doc.comments || []).length === 0 && <li className="list-group-item text-muted">No comments yet</li>}
                {(doc.comments || []).map((c, idx) => (
                  <li key={idx} className="list-group-item">
                    <div className="fw-semibold">{c.user}</div>
                    <div>{c.text}</div>
                    <div className="small text-muted">{new Date(c.created_at).toLocaleString()}</div>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="card mb-3">
            <div className="card-body">
              <h6>Actions</h6>
              <div className="d-grid gap-2">
                <button className="btn btn-outline-primary" onClick={triggerExtraction} disabled={extractionRunning}>
                  {extractionRunning ? <span className="spinner-border spinner-border-sm me-2" /> : null}Re-run OCR & Extract
                </button>
                <button className="btn btn-outline-secondary" onClick={runValidation} disabled={validationRunning}>
                  {validationRunning ? <span className="spinner-border spinner-border-sm me-2" /> : null}Run Validation
                </button>
                <button className="btn btn-outline-dark" onClick={openEditMetadata}>Edit Metadata</button>
              </div>
            </div>
          </div>

        </div>
      </div>

      {/* Edit Metadata modal */}
      {editingMetadata && (
        <div className="modal show d-block" tabIndex="-1" role="dialog">
          <div className="modal-dialog modal-lg" role="document">
            <div className="modal-content">
              <div className="modal-header">
                <h5 className="modal-title">Edit Metadata (patch)</h5>
                <button type="button" className="btn-close" aria-label="Close" onClick={()=>setEditingMetadata(false)} />
              </div>
              <div className="modal-body">
                <p>Edit metadata as JSON. This will be merged into existing metadata.</p>
                <textarea className="form-control" rows="12" value={JSON.stringify(metadataDraft, null, 2)} onChange={e=>{
                  try {
                    setMetadataDraft(JSON.parse(e.target.value));
                    setMessage(null);
                  } catch (err) {
                    setMessage({ type: 'danger', text: 'Invalid JSON' });
                  }
                }} />
                {message && <div className={`alert alert-${message.type} mt-2`}>{message.text}</div>}
              </div>
              <div className="modal-footer">
                <button className="btn btn-secondary" onClick={()=>setEditingMetadata(false)}>Cancel</button>
                <button className="btn btn-primary" onClick={saveMetadata}>Save metadata</button>
              </div>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}