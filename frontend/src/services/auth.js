const ACCESS_KEY = 'workikai_access';
const REFRESH_KEY = 'workikai_refresh';

export function saveToken(access) {
  localStorage.setItem(ACCESS_KEY, access);
}

export function getToken() {
  return localStorage.getItem(ACCESS_KEY);
}

export function saveRefresh(refresh) {
  localStorage.setItem(REFRESH_KEY, refresh);
}

export function getRefresh() {
  return localStorage.getItem(REFRESH_KEY);
}

export function logout() {
  localStorage.removeItem(ACCESS_KEY);
  localStorage.removeItem(REFRESH_KEY);
}