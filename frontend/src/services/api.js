// src/services/api.js

import axios from 'axios';
import { resolveApiConfig } from './apiConfig.mjs';

// Development safety guard: in `vite` dev mode a missing, invalid or production
// API URL is refused (see apiConfig.mjs). Production builds are unchanged.
const apiConfig = resolveApiConfig({
  configuredUrl: import.meta.env.VITE_API_URL,
  isDev: import.meta.env.DEV,
  allowRemoteDevApi: import.meta.env.VITE_ALLOW_REMOTE_DEV_API === 'true'
});

export const API_BASE_URL = apiConfig.baseUrl;
export const API_CONFIG_ERROR = apiConfig.error;

if (API_CONFIG_ERROR) {
  console.error(API_CONFIG_ERROR.message);
}

const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 15000,
  headers: {
    'Content-Type': 'application/json'
  },
  // When the development API configuration is unsafe, every request fails
  // inside the browser and nothing is sent over the network.
  ...(API_CONFIG_ERROR ? { adapter: () => Promise.reject(API_CONFIG_ERROR) } : {})
});

// ── Attach JWT token ─────────────────────────────
api.interceptors.request.use((config) => {
  const token = localStorage.getItem('accessToken');

  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }

  return config;
});

// ── Token refresh handling ───────────────────────
let isRefreshing = false;
let failedQueue = [];

const processQueue = (error, token = null) => {
  failedQueue.forEach((p) => {
    if (error) {
      p.reject(error);
    } else {
      p.resolve(token);
    }
  });

  failedQueue = [];
};

api.interceptors.response.use(
  (response) => response,

  async (error) => {
    const original = error.config;

    if (
      error?.response?.status === 401 &&
      error?.response?.data?.code === 'TOKEN_EXPIRED' &&
      !original._retry
    ) {
      if (isRefreshing) {
        return new Promise((resolve, reject) => {
          failedQueue.push({ resolve, reject });
        }).then((token) => {
          original.headers.Authorization = `Bearer ${token}`;
          return api(original);
        });
      }

      original._retry = true;
      isRefreshing = true;

      try {
        const refreshToken = localStorage.getItem('refreshToken');

        if (!refreshToken) {
          throw new Error('No refresh token');
        }

        const { data } = await axios.post(
          `${API_BASE_URL}/auth/refresh`,
          { refreshToken }
        );

        localStorage.setItem(
          'accessToken',
          data.data.accessToken
        );

        localStorage.setItem(
          'refreshToken',
          data.data.refreshToken
        );

        api.defaults.headers.Authorization =
          `Bearer ${data.data.accessToken}`;

        processQueue(null, data.data.accessToken);

        original.headers.Authorization =
          `Bearer ${data.data.accessToken}`;

        return api(original);

      } catch (refreshErr) {

        processQueue(refreshErr, null);

        localStorage.removeItem('accessToken');
        localStorage.removeItem('refreshToken');
        localStorage.removeItem('user');

        window.location.href = '/login';

        return Promise.reject(refreshErr);

      } finally {
        isRefreshing = false;
      }
    }

    return Promise.reject(error);
  }
);

export default api;