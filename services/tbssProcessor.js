"use strict";

const dbService = require('./dbService');
const tbssService = require('./tbssService');
const logger = require('../utils/logger');

// Import backend utilities to reuse signing/DB logic
// Paths are relative to einvoice-tool/services
const backendUtil = require('../../einvoice-app/server/util/util');
const backendWno = require('../../einvoice-app/server/api/wno');

/**
 * Process a single TBSS (build -> genXML -> sign -> insert DB -> send TVAN)
 * This function tries to reuse existing backend logic (signandinsdb) to keep parity.
 *
 * @param {Object} params
 * @param {string} params.schema - DB schema (i<MST>)
 * @param {string} params.mst
 * @param {string|number} params.invoiceId
 * @param {Array<Object>} params.invoicesData
 * @param {string|null} params.parentId
 * @param {Object} params.options
 */
async function processTBSS({ schema, mst, invoiceId, invoicesData = [], parentId = null, options = {} }) {
  // Resolve company/org info from DB (used to build org object for signandinsdb)
  const companies = await dbService.getCompanyByMST(mst);
  if (!companies || companies.length === 0) {
    throw new Error(`Cannot find company for MST=${mst}`);
  }
  const comp = companies[0];
  const taxc = comp.taxc || comp.code || mst.replace(/-/g, '');

  // Build a minimal token-like object expected by backend util.org
  const tokenLike = {
    schema: schema,
    mst: mst,
    taxc: taxc,
    ou: 1,
    uid: `${taxc}.admin`
  };

  // Get org config via backend util (reuses server logic)
  let org;
  try {
    org = await backendUtil.org(tokenLike);
  } catch (err) {
    logger.error('Failed to load org config from backend util:', err.message || err);
    throw err;
  }

  // Build TBSS payload for a single invoice
  const tbssInput = tbssService.buildTBSSData({
    mst: mst,
    invoiceIds: [invoiceId],
    invoicesData: invoicesData,
    parentId: parentId,
    options: options
  });

  // Generate XML (reuse existing generateTBSSXml implementation)
  const xmlResult = await tbssService.generateTBSSXml(tbssInput);
  if (!xmlResult || !xmlResult.success) {
    const errMsg = xmlResult?.error || 'generateTBSSXml failed';
    throw new Error(errMsg);
  }

  // xmlResult.data is expected to match backend genXML response (mst, date, arr, type, ...)
  const genData = xmlResult.data;

  // Call backend signandinsdb directly to perform signing/DB insert and TVAN send
  try {
    // backendWno.signandinsdb(schema, data, org, token, req)
    const affectedRows = await backendWno.signandinsdb(schema, genData, org, tokenLike, null);
    return { success: true, affectedRows };
  } catch (err) {
    logger.error('processTBSS: signandinsdb error:', err.message || err);
    return { success: false, error: err.message || String(err) };
  }
}

module.exports = {
  processTBSS
};
