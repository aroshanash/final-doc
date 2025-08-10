import React, { useEffect, useState } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import Navbar from './components/Navbar';
import Login from './pages/Login';
import Register from './pages/Register';
import Dashboard from './pages/Dashboard';
import DocumentUpload from './pages/DocumentUpload';
import DocumentList from './pages/DocumentList';
import DocumentDetail from './pages/DocumentDetail';
import Preferences from './pages/Preferences';
import PrivateRoute from './components/PrivateRoute';
import { getToken } from './services/auth';
import api from './services/api';

function App() {
  const [meLoaded, setMeLoaded] = useState(false);
  const token = getToken();

  useEffect(() => {
    if (token) {
      // prefetch current user to allow Navbar to display quickly (API caches optional)
      api.get('/auth/me/').catch(()=>{}).finally(()=>setMeLoaded(true));
    } else {
      setMeLoaded(true);
    }
  }, [token]);

  return (
    <div>
      <Navbar />
      <div className="container mt-4">
        {meLoaded ? (
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route path="/register" element={<Register />} />
            <Route path="/" element={<PrivateRoute><Dashboard /></PrivateRoute>} />
            <Route path="/upload" element={<PrivateRoute><DocumentUpload /></PrivateRoute>} />
            <Route path="/documents" element={<PrivateRoute><DocumentList /></PrivateRoute>} />
            <Route path="/documents/:id" element={<PrivateRoute><DocumentDetail /></PrivateRoute>} />
            <Route path="/preferences" element={<PrivateRoute><Preferences /></PrivateRoute>} />
            <Route path="*" element={<Navigate to={token ? '/' : '/login'} replace />} />
          </Routes>
        ) : <div className="text-center mt-4"><div className="spinner-border" role="status"></div></div>}
      </div>
    </div>
  );
}

export default App;