import axios, { AxiosError } from 'axios';

export const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:4000/api';
const TOKEN_KEY = 'ewms.token';

/** Token storage wrapped in try/catch: storage can be unavailable (private mode, blocked site data). */
export const tokenStore = {
  get(): string | null {
    try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
  },
  set(token: string) {
    try { localStorage.setItem(TOKEN_KEY, token); } catch { /* session-only login */ }
  },
  clear() {
    try { localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ }
  },
};

/** Normalized error for every failed API call (mirrors the backend's { error: { code, message, details } }). */
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

export const http = axios.create({ baseURL: API_URL, timeout: 30_000 });

let onUnauthorized: (() => void) | null = null;
export const setUnauthorizedHandler = (fn: () => void) => { onUnauthorized = fn; };

http.interceptors.request.use((config) => {
  const token = tokenStore.get();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

http.interceptors.response.use(
  (res) => res,
  async (err: AxiosError<any>) => {
    if (!err.response) {
      throw new ApiError(0, 'NETWORK_ERROR', 'Cannot reach the server. Check that the API is running.');
    }
    let body = err.response.data;
    if (body instanceof Blob) {
      try { body = JSON.parse(await body.text()); } catch { body = null; }
    }
    const e = body?.error;
    const apiErr = new ApiError(err.response.status, e?.code ?? 'ERROR', e?.message ?? err.message, e?.details);
    if (apiErr.status === 401 && !err.config?.url?.includes('/auth/login')) onUnauthorized?.();
    throw apiErr;
  },
);

/** Downloads a file from an authenticated endpoint. */
export async function downloadFile(url: string, fallbackName: string) {
  const res = await http.get(url, { responseType: 'blob' });
  const disposition = String(res.headers['content-disposition'] ?? '');
  const name = /filename="?([^"]+)"?/.exec(disposition)?.[1] ?? fallbackName;
  const href = URL.createObjectURL(res.data);
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  a.click();
  URL.revokeObjectURL(href);
}
