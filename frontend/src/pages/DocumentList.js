import React, { useEffect, useState } from 'react';
import api from '../services/api';
import { Link } from 'react-router-dom';

export default function DocumentList() {
  const [docs, setDocs] = useState([]);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(()=>{
    async function load() {
      setLoading(true);
      try {
        const res = await api.get('/documents/');
        setDocs(res.data);
      } catch (err) {
        console.error(err);
      } finally {
        setLoading(false);
      }
    }
    load();
  }, []);

  const filtered = docs.filter(d => {
    if (statusFilter && d.status !== statusFilter) return false;
    if (query) {
      const q = query.toLowerCase();
      return String(d.id).includes(q) || String(d.doc_type).toLowerCase().includes(q) || String(d.uploader).toLowerCase().includes(q);
    }
    return true;
  });

  return (
    <div>
      <div className="d-flex justify-content-between align-items-center mb-3">
        <h4>Documents</h4>
        <Link to="/upload" className="btn btn-primary">Upload New</Link>
      </div>

      <div className="row mb-3 g-2">
        <div className="col-md-6">
          <input placeholder="Search by id/type/uploader..." className="form-control" value={query} onChange={e=>setQuery(e.target.value)} />
        </div>
        <div className="col-md-3">
          <select className="form-select" value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}>
            <option value="">All statuses</option>
            <option value="uploaded">Uploaded</option>
            <option value="pending">Pending</option>
            <option value="approved">Approved</option>
            <option value="rejected">Rejected</option>
          </select>
        </div>
      </div>

      <div className="card">
        <div className="card-body p-0">
          {loading ? <div className="p-3 text-center"><div className="spinner-border"></div></div> : (
            <table className="table mb-0">
              <thead>
                <tr><th>ID</th><th>Type</th><th>Uploader</th><th>Files</th><th>Status</th><th>Actions</th></tr>
              </thead>
              <tbody>
                {filtered.map(d => (
                  <tr key={d.id}>
                    <td>{d.id}</td>
                    <td className="text-capitalize">{d.doc_type.replace('_',' ')}</td>
                    <td>{d.uploader}</td>
                    <td>{d.files?.length || 0}</td>
                    <td><span className={`badge ${d.status==='approved'?'bg-success':d.status==='rejected'?'bg-danger':'bg-secondary'}`}>{d.status}</span></td>
                    <td><Link to={`/documents/${d.id}`} className="btn btn-sm btn-outline-primary">Open</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}