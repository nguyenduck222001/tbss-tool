'use strict';

const mysql = require('mysql2/promise');
const logger = require('../utils/logger');

let pool = null;

/**
 * Run a DB query with timeout to avoid hanging promises
 * @param {Pool} db
 * @param {string} sql
 * @param {Array} params
 * @param {number} timeoutMs
 */
async function runQueryWithTimeout(db, sql, params = [], timeoutMs = 15000) {
  return Promise.race([
    db.query(sql, params),
    new Promise((_, reject) => setTimeout(() => reject(new Error('DB query timeout')), timeoutMs))
  ]);
}

/**
 * Tạo DB connection pool
 */
function createPool() {
  if (pool) return pool;
  
  pool = mysql.createPool({
    host: process.env.DB_HOST || '109.237.64.73',
    port: parseInt(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || 'Fis@admin',
    database: process.env.DB_NAME || 'invoice',
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0
  });
  
  logger.info('DB connection pool created');
  return pool;
}

/**
 * Query company info by MST
 * @param {string} mst - Mã số thuế
 * @returns {Promise<Array>} List of companies matching MST
 */
async function getCompanyByMST(mst) {
  try {
    const db = createPool();
    const [rows] = await db.query(
      'SELECT code, taxc, mst FROM invoice.s_org WHERE mst = ? LIMIT 10',
      [mst]
    );
    
    return rows;
  } catch (error) {
    logger.error('DB Query Error:', error.message);
    throw error;
  }
}

/**
 * Get company info by code and MST
 * @param {string} code - Company code
 * @param {string} mst - Mã số thuế
 * @returns {Promise<Object>} Company info
 */
async function getCompanyByCodeAndMST(code, mst) {
  try {
    const db = createPool();
    const [rows] = await db.query(
      'SELECT code, taxc, mst FROM invoice.s_org WHERE code = ? AND mst = ? LIMIT 1',
      [code, mst]
    );
    
    return rows[0] || null;
  } catch (error) {
    logger.error('DB Query Error:', error.message);
    throw error;
  }
}

/**
 * Close DB connection pool
 */
async function closePool() {
  if (pool) {
    await pool.end();
    pool = null;
    logger.info('DB connection pool closed');
  }
}

/**
 * Get invoice info by ID (from schema-specific table)
 * @param {string} mst - Mã số thuế (để build schema)
 * @param {string} invoiceId - Invoice ID
 * @returns {Promise<Object>} Invoice info
 */
async function getInvoiceById(mst, invoiceId) {
  try {
    const db = createPool();
    // Schema = i + MST (remove dashes)
    const schema = 'i' + mst.replace(/-/g, '');
    
    // Query từ bảng s_inv trước (invoice table chính)
    let [rows] = await db.query(
      `SELECT id, form, serial, seq, idt, bmail, ma_cqthu FROM ${schema}.s_inv WHERE id = ? LIMIT 1`,
      [parseInt(invoiceId)]
    );
    
    // Nếu không tìm thấy, thử bảng b_inv (backup/transaction table)
    if (rows.length === 0) {
      [rows] = await db.query(
        `SELECT id, form, serial, seq, idt, bmail, ma_cqthu FROM ${schema}.b_inv WHERE id = ? LIMIT 1`,
        [parseInt(invoiceId)]
      );
    }
    
    if (rows.length === 0) {
      return null;
    }
    
    const invoice = rows[0];
    return {
      id: invoiceId,
      form: invoice.form || '',
      serial: invoice.serial || '',
      seq: invoice.seq || '',
      idt: invoice.idt ? new Date(invoice.idt).toISOString().split('T')[0] : '',
      bmail: invoice.bmail || '',
      ma_cqthu: invoice.ma_cqthu || ''
    };
  } catch (error) {
    logger.error('Get invoice error:', error.message);
    throw error;
  }
}

/**
 * Lấy danh sách ID hóa đơn gần đây từ DB theo MST
 * @param {string} mst - Mã số thuế
 * @param {number} limit - Số lượng tối đa (default: 100)
 * @returns {Promise<Array>} Danh sách invoice [{ id, form, serial, seq, idt, bmail, ma_cqthu }, ...]
 */
async function getInvoiceListByMST(mst, limit = 100) {
  try {
    const db = createPool();
    const schema = 'i' + mst.replace(/-/g, '');
    
    const [rows] = await db.query(
      `SELECT id, form, serial, seq, idt, bmail, ma_cqthu FROM ${schema}.s_inv 
       WHERE status IN (3, 4, 5, 6) 
       ORDER BY idt DESC LIMIT ?`,
      [limit]
    );
    
    return rows.map(row => ({
      id: row.id,
      form: row.form || '',
      serial: row.serial || '',
      seq: row.seq || '',
      idt: row.idt ? new Date(row.idt).toISOString().split('T')[0] : '',
      bmail: row.bmail || '',
      ma_cqthu: row.ma_cqthu || ''
    }));
  } catch (error) {
    logger.error('Get invoice list error:', error.message);
    throw error;
  }
}

/**
 * Query invoices by form, serial and list of seq values
 * @param {string} mst
 * @param {string|number} form
 * @param {string} serial
 * @param {Array<string>} seqArray - array of padded seq strings
 * @returns {Promise<Array>} list of invoices matching the criteria
 */
async function getInvoicesByFormSerialSeq(mst, form, serial, seqArray = []) {
  try {
    if (!Array.isArray(seqArray) || seqArray.length === 0) {
      logger.info('getInvoicesByFormSerialSeq: empty seqArray, returning []');
      return [];
    }

    const db = createPool();
    const schema = 'i' + mst.replace(/-/g, '');
    // Query only needed columns and avoid reading full table.
    // We run two targeted queries (s_inv and b_inv) with WHERE form=? AND serial=? AND seq IN (...)
    // Then merge results in JS and return rows in the same order as seqArray.
    // Coerce seq params to numbers when they look numeric to match numeric seq column types
    const seqParams = seqArray.map(s => (typeof s === 'string' && /^[0-9]+$/.test(s)) ? parseInt(s, 10) : s);

    // Build SQLs depending on whether we have single seq or multiple
    let sql1, sql2, params;
    if (seqParams.length === 1) {
      sql1 = `SELECT id, form, serial, seq, idt, bmail, ma_cqthu FROM ${schema}.s_inv WHERE form = ? AND serial = ? AND seq = ?`;
      sql2 = `SELECT id, form, serial, seq, idt, bmail, ma_cqthu FROM ${schema}.b_inv WHERE form = ? AND serial = ? AND seq = ?`;
      params = [form, serial, seqParams[0]];
    } else {
      const placeholders = seqParams.map(() => '?').join(',');
      sql1 = `SELECT id, form, serial, seq, idt, bmail, ma_cqthu FROM ${schema}.s_inv WHERE form = ? AND serial = ? AND seq IN (${placeholders})`;
      sql2 = `SELECT id, form, serial, seq, idt, bmail, ma_cqthu FROM ${schema}.b_inv WHERE form = ? AND serial = ? AND seq IN (${placeholders})`;
      params = [form, serial, ...seqParams];
    }

    logger.info('DEBUG: getInvoicesByFormSerialSeq - running EXPLAIN for s_inv', { schema, sql: sql1, params });
    try {
      const explainSql1 = `EXPLAIN ${sql1}`;
      const [explainRows1] = await runQueryWithTimeout(db, explainSql1, params, 5000);
      logger.info('DEBUG EXPLAIN s_inv:', explainRows1);
    } catch (ex) {
      logger.warn('EXPLAIN s_inv failed:', ex.message);
    }

    logger.info('DEBUG: getInvoicesByFormSerialSeq - running query s_inv', { schema, form, serial, countSeq: seqArray.length });
    logger.info(`DEBUG SQL: ${sql1}`);
    logger.info('DEBUG SQL PARAMS:', params);
    const [rows1] = await runQueryWithTimeout(db, sql1, params, 15000);
    logger.info('DEBUG: getInvoicesByFormSerialSeq - query s_inv done', { rows: Array.isArray(rows1) ? rows1.length : 0 });

    logger.info('DEBUG: getInvoicesByFormSerialSeq - running EXPLAIN for b_inv', { schema, sql: sql2, params });
    try {
      const explainSql2 = `EXPLAIN ${sql2}`;
      const [explainRows2] = await runQueryWithTimeout(db, explainSql2, params, 5000);
      logger.info('DEBUG EXPLAIN b_inv:', explainRows2);
    } catch (ex) {
      logger.warn('EXPLAIN b_inv failed:', ex.message);
    }

    logger.info('DEBUG: getInvoicesByFormSerialSeq - running query b_inv', { schema, form, serial, countSeq: seqArray.length });
    logger.info(`DEBUG SQL: ${sql2}`);
    logger.info('DEBUG SQL PARAMS (b_inv):', params);
    const [rows2] = await runQueryWithTimeout(db, sql2, params, 15000);
    logger.info('DEBUG: getInvoicesByFormSerialSeq - query b_inv done', { rows: Array.isArray(rows2) ? rows2.length : 0 });

    logger.info('DEBUG: getInvoicesByFormSerialSeq - merging rows');
    // Merge into map keyed by seq to deduplicate (prefer s_inv over b_inv if duplicate)
    const map = new Map();
    if (Array.isArray(rows2)) {
      for (const r of rows2) {
        map.set(String(r.seq), r);
      }
    }
    if (Array.isArray(rows1)) {
      for (const r of rows1) {
        map.set(String(r.seq), r); // overwrite b_inv with s_inv where present
      }
    }
    logger.info('DEBUG: getInvoicesByFormSerialSeq - merge complete', { found: map.size });

    // Build result array in requested sequence order
    const result = [];
    for (const seq of seqArray) {
      const key = String(seq);
      const row = map.get(key);
      if (row) {
        result.push({
          id: row.id,
          form: row.form || '',
          serial: row.serial || '',
          seq: row.seq || '',
          idt: row.idt ? new Date(row.idt).toISOString().split('T')[0] : '',
          bmail: row.bmail || '',
          ma_cqthu: row.ma_cqthu || ''
        });
      }
    }

    return result;

  } catch (error) {
    logger.error('Query invoices by form/serial/seq error:', error.message);
    throw error;
  }
}

/**
 * Check whether a form exists for the given MST
 * @param {string} mst
 * @param {string|number} form
 * @returns {Promise<boolean>}
 */
async function formExists(mst, form) {
  try {
    const db = createPool();
    const schema = 'i' + mst.replace(/-/g, '');

    const sql1 = `SELECT 1 FROM ${schema}.s_inv WHERE form = ? LIMIT 1`;
    const [r1] = await runQueryWithTimeout(db, sql1, [form], 8000);
    if (Array.isArray(r1) && r1.length > 0) return true;

    const sql2 = `SELECT 1 FROM ${schema}.b_inv WHERE form = ? LIMIT 1`;
    const [r2] = await runQueryWithTimeout(db, sql2, [form], 8000);
    return Array.isArray(r2) && r2.length > 0;
  } catch (error) {
    logger.error('formExists error:', error.message);
    throw error;
  }
}

/**
 * Check whether a serial exists for given form and MST
 * @param {string} mst
 * @param {string|number} form
 * @param {string} serial
 * @returns {Promise<boolean>}
 */
async function serialExists(mst, form, serial) {
  try {
    const db = createPool();
    const schema = 'i' + mst.replace(/-/g, '');

    const sql1 = `SELECT 1 FROM ${schema}.s_inv WHERE form = ? AND serial = ? LIMIT 1`;
    const [r1] = await runQueryWithTimeout(db, sql1, [form, serial], 8000);
    if (Array.isArray(r1) && r1.length > 0) return true;

    const sql2 = `SELECT 1 FROM ${schema}.b_inv WHERE form = ? AND serial = ? LIMIT 1`;
    const [r2] = await runQueryWithTimeout(db, sql2, [form, serial], 8000);
    return Array.isArray(r2) && r2.length > 0;
  } catch (error) {
    logger.error('serialExists error:', error.message);
    throw error;
  }
}

module.exports = {
  createPool,
  getCompanyByMST,
  getCompanyByCodeAndMST,
  getInvoiceById,
  getInvoiceListByMST,
  closePool,
  getInvoicesByFormSerialSeq,
  formExists,
  serialExists
};
