import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import api from '../services/api';
import { logout, getToken } from '../services/auth';
import logo from '../assets/vdart-logo.png'; 
function Navbar() {
  const navigate = useNavigate();
  const [me, setMe] = useState(null);
  const token = getToken();

  useEffect(() => {
    let mounted = true;
    if (token) {
      api.get('/auth/me/').then(res => { if (mounted) setMe(res.data); }).catch(()=>{ if (mounted) setMe(null); });
    } else {
      setMe(null);
    }
    return () => { mounted = false; };
  }, [token]);

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  return (
    <nav className="navbar navbar-expand-lg navbar-light bg-primary shadow-sm">
      <div className="container">
        <Link className="navbar-brand d-flex align-items-center" to="/">
         <img src={logo} alt="VDart" className="me-2" style={{ width: 40, height: 40, objectFit: 'contain' }} />         
         <span className="text-light fw-bold">VDart Docvalid</span>
        </Link>
        <div className="collapse navbar-collapse">
          <ul className="navbar-nav me-auto  ">
            {token && <>
              <li className="nav-item "><Link className="nav-link text-light fw-bold btn btn-outline-secondary" to="/upload">Upload</Link></li>
              <li className="nav-item "><Link className="nav-link text-light fw-bold btn btn-outline-secondary" to="/documents">Documents</Link></li>
            </>}
          </ul>

          <ul className="navbar-nav">
            {!token && <>
              <li className="nav-item"><Link className="nav-link text-light fw-bold btn btn-outline-secondary" to="/login">Login</Link></li>
              <li className="nav-item"><Link className="nav-link text-light fw-bold btn btn-outline-secondary" to="/register">Register</Link></li>
            </>}
            {token && me && (
              <>
                <li className="nav-item d-flex align-items-center me-3">
                  <div className="text-end">
                    <div className="small  text-light fw-bold">Signed in as</div>
                    <div className="text-light fw-semibold">{me.username} <span className="badge bg-secondary ms-1">{me.role}</span></div>
                  </div>
                </li>
                <li className="nav-item">
                  <Link className="nav-link text-light fw-bold btn btn-outline-secondary" to="/preferences">Preferences</Link>
                </li>
                <li className="nav-item">
                  <button className="btn btn-outline-secondary text-light fw-bold" onClick={handleLogout}>Logout</button>
                </li>
              </>
            )}
          </ul>
        </div>
      </div>
    </nav>
  );
}

export default Navbar;