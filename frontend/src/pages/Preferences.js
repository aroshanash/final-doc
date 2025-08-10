import React, { useEffect, useState } from 'react';
import api from '../services/api';

export default function Preferences() {
  const [pref, setPref] = useState({ dark_mode:false, email_notifications:true });
  const [loading, setLoading] = useState(true);

  useEffect(()=>{
    async function load(){
      try {
        const res = await api.get('/documents/user/preferences/');
        setPref(res.data);
      } catch (err) { console.error(err); }
      setLoading(false);
    }
    load();
  }, []);

  const toggle = async () => {
    try {
      const res = await api.post('/documents/user/preferences/toggle-dark-mode/');
      setPref({...pref, dark_mode: res.data.dark_mode});
    } catch (err) { console.error(err); }
  };

  const save = async () => {
    try {
      await api.post('/documents/user/preferences/', pref);
      alert('Saved');
    } catch (err) { console.error(err); }
  };

  if (loading) return <div className="text-center"><div className="spinner-border"></div></div>;

  return (
    <div className="col-md-6">
      <div className="card shadow-sm">
        <div className="card-body">
          <h5>Preferences</h5>
          <div className="form-check form-switch mb-3">
            <input className="form-check-input" type="checkbox" checked={pref.dark_mode} onChange={toggle} />
            <label className="form-check-label">Dark mode</label>
          </div>
          <div className="form-check mb-3">
            <input className="form-check-input" type="checkbox" checked={pref.email_notifications} onChange={e=>setPref({...pref, email_notifications: e.target.checked})} />
            <label className="form-check-label">Email notifications</label>
          </div>
          <button className="btn btn-primary" onClick={save}>Save</button>
        </div>
      </div>
    </div>
  );
}