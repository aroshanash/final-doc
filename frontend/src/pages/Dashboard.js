import React, { useEffect, useState } from 'react';
import api from '../services/api';
import { Link } from 'react-router-dom';
import UserSwitcher from '../components/UserSwitcher';

export default function Dashboard() {
  const [stats, setStats] = useState(null);

  useEffect(() => {
    async function load() {
      try {
        const res = await api.get('/documents/document-stats/');
        setStats(res.data);
      } catch (err) {
        console.error(err);
      }
    }
    load();
  }, []);

  return (
    <div>
      <div className="row g-3 mb-3">
        <div className="col-md-8">
          <div className="row g-3">
            <div className="col-md-6">
              <div className="card shadow-sm p-3">
                <h6 className="text-muted">Total Documents</h6>
                <h3>{stats ? stats.total : '—'}</h3>
                <Link to="/documents" className="stretched-link text-decoration-none">View documents</Link>
              </div>
            </div>
            <div className="col-md-6">
              <div className="card shadow-sm p-3">
                <h6 className="text-muted">Statuses</h6>
                {stats ? (
                  <div>
                    {Object.entries(stats.by_status).map(([k,v]) => (
                      <div key={k} className="d-flex justify-content-between">
                        <div className="text-capitalize">{k.replace('_',' ')}</div>
                        <div><span className="badge bg-primary">{v}</span></div>
                      </div>
                    ))}
                  </div>
                ) : <div>Loading...</div>}
              </div>
            </div>
          </div>
        </div>

        <div className="col-md-4">
          {/* Admin user switching panel */}
          <UserSwitcher />
        </div>
      </div>

      <div className="card">
        <div className="card-body">
          <h5>Quick Actions</h5>
          <div className="d-flex gap-2 mt-2">
            <Link to="/upload" className="btn btn-primary">Upload Document</Link>
            <Link to="/documents" className="btn btn-outline-secondary">Browse Documents</Link>
          </div>
        </div>
      </div>
    </div>
  );
}