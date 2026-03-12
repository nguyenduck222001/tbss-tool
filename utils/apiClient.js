'use strict';

const axios = require('axios');
const https = require('https');
const logger = require('./logger');

const API_URL = process.env.API_URL || 'https://host35.net:8080';

// Tạo HTTPS Agent để bypass SSL certificate error (chỉ dùng cho test)
const httpsAgent = new https.Agent({
  rejectUnauthorized: false
});

// Tạo axios instance
const apiClient = axios.create({
  baseURL: API_URL,
  timeout: 60000, // Tăng timeout lên 60s vì server có thể xử lý lâu
  httpsAgent: httpsAgent,
  headers: {
    'Content-Type': 'application/json'
  }
});

// Request interceptor
apiClient.interceptors.request.use(
  (config) => {
    if (process.env.DEBUG === 'true') {
      logger.info(`API Request: ${config.method.toUpperCase()} ${config.url}`);
    }
    return config;
  },
  (error) => {
    logger.error('Request error:', error.message);
    return Promise.reject(error);
  }
);

// Response interceptor
apiClient.interceptors.response.use(
  (response) => {
    if (process.env.DEBUG === 'true') {
      logger.info(`API Response: ${response.status}`);
    }
    return response.data;
  },
  (error) => {
    if (error.response) {
      const status = error.response.status;
      logger.error(`API Error ${status}: ${error.response.statusText}`);
      
      // Đánh dấu khi token hết hạn/invalid
      if (status === 401) {
        error.tokenExpired = true;
        logger.warn('Token đã hết hạn hoặc không hợp lệ');
      }
      
      if (process.env.DEBUG === 'true') {
        logger.error('Response data:', error.response.data);
      }
    } else {
      logger.error('Network error:', error.message);
    }
    return Promise.reject(error);
  }
);

/**
 * Set JWT token for authenticated requests
 * @param {string} token - JWT token
 */
function setAuthToken(token) {
  if (token) {
    apiClient.defaults.headers.common['Authorization'] = `Bearer ${token}`;
    logger.info('Token đã được set');
  } else {
    delete apiClient.defaults.headers.common['Authorization'];
  }
}

/**
 * Clear authentication token
 */
function clearAuthToken() {
  delete apiClient.defaults.headers.common['Authorization'];
}

module.exports = {
  apiClient,
  setAuthToken,
  clearAuthToken,
  baseURL: API_URL
};
