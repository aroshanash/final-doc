import React, { useState } from 'react';
import api from '../services/api';
import { saveToken, saveRefresh } from '../services/auth';
import { useNavigate } from 'react-router-dom';


export default function Login() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(null);
  const nav = useNavigate();

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);
    try {
      const res = await api.post('/auth/login/', { username, password });
      saveToken(res.data.access);
      saveRefresh(res.data.refresh);
      nav('/');
    } catch (err) {
      setError(err.response?.data?.detail || 'Login failed');
    }
  };

  return (
    <div className="row justify-content-center">
      <div className="col-md-5">
        <div className="card shadow-sm">
          <div className="card-body">
            <h4 className="card-title mb-3">Sign in</h4>
            {error && <div className="alert alert-danger">{error}</div>}
            <form onSubmit={handleSubmit}>
              <div className="mb-3">
                <label className="form-label">Username</label>
                <input className="form-control" value={username} onChange={e=>setUsername(e.target.value)} required />
              </div>
              <div className="mb-3">
                <label className="form-label">Password</label>
                <input type="password" className="form-control" value={password} onChange={e=>setPassword(e.target.value)} required />
              </div>
              <div className="d-flex justify-content-between align-items-center">
                <button className="btn btn-primary">Login</button>
                <a href="/register" className="small">Create account</a>
              </div>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}