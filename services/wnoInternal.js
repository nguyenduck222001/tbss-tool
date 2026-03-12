"use strict";

const backendWno = require('../../einvoice-app/server/api/wno');
const backendOus = require('../../einvoice-app/server/api/ous');
const config = require('../../einvoice-app/server/util/config');
const jwt = require('jsonwebtoken');
const logger = require('../utils/logger');

/**
 * Wrapper to call backend signandinsdb internally from CLI tool.
 * @param {Object} opts
 * @param {string} opts.schema
 * @param {Object} opts.data  - payload produced by genXML (arr, type, mst, ...)
 * @param {Object} opts.org
 * @param {Object} opts.token
 * @returns {Promise<Object>} { success, affectedRows, error }
 */
async function createTBSSInternal({ schema, data, org, token }) {
  try {
    // Call backend function directly. Pass `null` as req since CLI has no HTTP req.
    const affectedRows = await backendWno.signandinsdb(schema, data, org, token, null);
    return { success: true, affectedRows };
  } catch (err) {
    logger.error('createTBSSInternal error:', err.message || err);
    return { success: false, error: err.message || String(err) };
  }
}

module.exports = { createTBSSInternal };

/**
 * Send TBSS internally by calling backend logic directly.
 * @param {Object} data - payload (same as /wno/now body)
 * @param {string} schema - database schema to use
 * @param {string|Object} tokenInput - JWT string or decoded token object
 * @returns {Promise<Object>} { success: true, affectedRows } | { success: false, error }
 */
async function sendTBSSInternal(data, schema, tokenInput) {
  try {
    // Decode token if it's a JWT string
    let token = tokenInput;
    if (typeof tokenInput === 'string') {
      try {
        token = jwt.verify(tokenInput, config.secret_authen);
      } catch (e) {
        // fallback to decode without verify
        token = jwt.decode(tokenInput);
      }
    }

    if (!token || !schema) {
      throw new Error('Missing token or schema for internal send');
    }

    // Get org information using backend OUS helper
    const org = await backendOus.org(token);

    // Call backend sign and insert logic
    const affectedRows = await backendWno.signandinsdb(schema, data, org, token, null);

    return { success: true, affectedRows };
  } catch (err) {
    logger.error('sendTBSSInternal error:', err.message || err);
    return { success: false, error: err.message || String(err) };
  }
}

module.exports = { createTBSSInternal, sendTBSSInternal };
