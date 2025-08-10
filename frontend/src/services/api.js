import axios from 'axios';
import { getToken, logout, saveToken, saveRefresh } from './auth';

const API_BASE = process.env.REACT_APP_API_BASE || 'http://127.0.0.1:8000/api';

const instance = axios.create({
  baseURL: API_BASE,
});

instance.interceptors.request.use(config => {
  const token = getToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

instance.interceptors.response.use(
  res => res,
  async err => {
    // if 401, try nothing (frontend will redirect). Keep simple.
    if (err.response && err.response.status === 401) {
      // try refresh? We keep simple: logout and redirect
      logout();
      window.location.href = '/login';
    }
    return Promise.reject(err);
  }
);

export default instance;