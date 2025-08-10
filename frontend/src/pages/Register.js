import React, { useState } from 'react';
import api from '../services/api';
import { useNavigate } from 'react-router-dom';

export default function Register() {
  const [form, setForm] = useState({username:'', email:'', password:'', password2:'', role:'uploader'});
  const [message, setMessage] = useState(null);
  const nav = useNavigate();

  const handle = e => setForm({...form, [e.target.name]: e.target.value});

  const submit = async (e) => {
    e.preventDefault();
    setMessage(null);
    try {
      await api.post('/auth/register/', form);
      setMessage({ type:'success', text:'Registered successfully. Please login.'});
      setTimeout(()=>nav('/login'), 1200);
    } catch (err) {
      setMessage({ type:'danger', text: JSON.stringify(err.response?.data || 'Registration failed')});
    }
  };

  return (
    <div className="row justify-content-center">
      <div className="col-md-6">
        <div className="card shadow-sm">
          <div className="card-body">
            <h4 className="card-title mb-3">Register</h4>
            {message && <div className={`alert alert-${message.type}`}>{message.text}</div>}
            <form onSubmit={submit}>
              <input className="form-control mb-2" name="username" placeholder="Username" value={form.username} onChange={handle} required />
              <input className="form-control mb-2" name="email" placeholder="Email" type="email" value={form.email} onChange={handle} />
              <input className="form-control mb-2" name="password" placeholder="Password" type="password" value={form.password} onChange={handle} required />
              <input className="form-control mb-2" name="password2" placeholder="Confirm Password" type="password" value={form.password2} onChange={handle} required />
              <select className="form-select mb-2" name="role" value={form.role} onChange={handle}>
                <option value="uploader">Uploader</option>
                <option value="reviewer">Reviewer</option>
                <option value="admin">Admin</option>
              </select>
              <div className="d-flex justify-content-between align-items-center">
                <button className="btn btn-primary">Register</button>
                <a href="/login" className="small">Already have account?</a>
              </div>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}