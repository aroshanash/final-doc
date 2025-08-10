import React, { useEffect, useState } from 'react';
import api from '../services/api';
import { saveToken, saveRefresh, logout } from '../services/auth';

/*
  Admin-facing component to fetch users and allow admin to switch into one.
  On successful impersonation, it replaces stored tokens and reloads app.
*/
export default function UserSwitcher() {
  const [users, setUsers] = useState([]);
  const [selected, setSelected] = useState('');
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState(null);

  useEffect(() => {
    let mounted = true;
    api.get('/auth/users/').then(res => { if (mounted) { setUsers(res.data); } }).catch(err => {
      // ignore - non-admins will receive empty list
      setUsers([]);
    });
    return () => mounted = false;
  }, []);

  const handleSwitch = async () => {
    if (!selected) return setMessage({ type:'danger', text:'Select a user' });
    setLoading(true);
    setMessage(null);
    try {
      const res = await api.post('/auth/impersonate/', { user_id: selected });
      // save tokens and reload
      saveToken(res.data.access);
      saveRefresh(res.data.refresh);
      setMessage({ type:'success', text:'Switched user. Reloading...' });
      setTimeout(() => window.location.reload(), 700);
    } catch (err) {
      setMessage({ type:'danger', text: err.response?.data?.detail || 'Switch failed' });
    } finally {
      setLoading(false);
    }
  };

  if (!users || users.length === 0) return null;

  return (
    <div className="card mb-3">
      <div className="card-body">
        <h6 className="card-title">Switch User (Admin)</h6>
        <div className="row g-2 align-items-center">
          <div className="col">
            <select className="form-select" value={selected} onChange={e=>setSelected(e.target.value)}>
              <option value="">-- Select user --</option>
              {users.map(u => <option key={u.id} value={u.id}>{u.username} ({u.role})</option>)}
            </select>
          </div>
          <div className="col-auto">
            <button className="btn btn-outline-primary" onClick={handleSwitch} disabled={loading || !selected}>
              {loading ? <span className="spinner-border spinner-border-sm"></span> : 'Switch'}
            </button>
          </div>
        </div>
        {message && <div className={`mt-2 alert alert-${message.type}`}>{message.text}</div>}
      </div>
    </div>
  );
}