'use strict';

const { apiClient } = require('../utils/apiClient');
const logger = require('../utils/logger');

// Internal backend helpers (avoid HTTP when server is down)
const backendUtil = require('../../einvoice-app/server/util/util');
const backendRedis = require('../../einvoice-app/server/util/redis');
const { createTBSSInternal, sendTBSSInternal } = require('./wnoInternal');

/**
 * Generate XML cho TBSS (internal execution)
 *
 * Function này tạo XML TBSS trực tiếp bằng các util của backend,
 * thay vì gọi HTTP API `/api/wno/xml` như trước.
 *
 * Luồng xử lý:
 * 1. Chuẩn hóa payload TBSS (type, createdt)
 * 2. Lấy id tăng dần cho TBSS từ Redis (key: WN.ID), fallback sang timestamp nếu Redis lỗi
 * 3. Convert payload JSON sang XML bằng backendUtil.j2x()
 * 4. Lấy metadata XML: đường dẫn lưu (getPathXml) và mẫu chữ ký (getSignSample)
 * 5. Build structure arr[] giống format response của API cũ để các bước tiếp theo xử lý
 *
 * Trường id_wn được gán bằng inc và dùng làm id_tbss cho quá trình ký và gửi CQT.
 *
 * @param {Object} data - TBSS payload (items array)
 * @returns {Promise<Object>} Object chứa XML TBSS và metadata cần thiết cho bước ký/gửi
 */
async function generateTBSSXml(data) {
  try {
    logger.info('Đang tạo XML cho TBSS (nội bộ)...');

    // Prepare data similar to server genXML handler
    const payload = Object.assign({}, data);
    payload.type = payload.type || '04/SS-HĐĐT';
    payload.createdt = payload.createdt || new Date().toISOString();

    // Get increment id (try backend redis, fallback to timestamp)
    let inc;
    try {
      inc = await backendRedis.incr('WN.ID');
    } catch (e) {
      inc = Date.now();
    }

    // Generate XML using backend util
    const xml = await backendUtil.j2x(payload, inc);
    const PATH_XML = await backendUtil.getPathXml(payload.type);
    const signSample = await backendUtil.getSignSample(payload.type, payload.createdt, inc);

    // Ensure payload contains id_wn which server code uses as id_tbss
    payload.id_wn = inc;

    const arr = [];
    if (payload.use_usb_type == 2) {
      const usbData = backendUtil.getUsbJavaDataSign(payload.type, payload.createdt, inc, xml);
      arr.push(Object.assign({}, usbData, {
        inc: inc,
        idt: payload.createdt,
        data: payload,
        action: payload.action,
        // include explicit id_tbss for callers that expect this field
        id_tbss: inc
      }));
    } else {
      arr.push({
        inc: inc,
        idt: payload.createdt,
        xml: Buffer.from(xml).toString('base64'),
        ref: PATH_XML,
        signSample,
        data: payload,
        action: payload.action,
        // include explicit id_tbss for callers that expect this field
        id_tbss: inc
      });
    }

    const responseData = { mst: payload.stax || '', date: new Date(), arr: arr, type: payload.type, group_type: payload.group_type };
    logger.success('Tạo XML thành công (nội bộ)');
    return { success: true, data: responseData };
    
  } catch (error) {
    logger.error('Tạo XML thất bại:', error.message);
    return {
      success: false,
      error: error.message,
      response: error.response ? error.response.data : null
    };
  }
}

/**
 * Tạo TBSS và gửi CQT (internal execution)
 * 
 * Thay vì gọi API /api/wno/now,
 * function này gọi trực tiếp logic backend:
 * sendTBSSInternal() -> signandinsdb()
 * 
 * @param {Object} data - TBSS payload
 * @returns {Promise<Object>}
 */
async function sendTBSS(data) {
  try {
    logger.info(`Đang gửi TBSS cho ${data.arr.length} hóa đơn...`);
    
    // Debug: Log payload structure
    if (process.env.DEBUG === 'true') {
      logger.info('Payload structure:');
      logger.info(JSON.stringify(data, null, 2));
    }
    
    // Prefer internal execution: derive schema/token from payload or env
    const schema = data?.__internal?.schema || process.env.INTERNAL_SCHEMA;
    const token = data?.__internal?.token || process.env.INTERNAL_TOKEN;

    if (!schema || !token) {
      throw new Error('Missing internal schema or token. Provide data.__internal.schema and data.__internal.token or set INTERNAL_SCHEMA/INTERNAL_TOKEN env vars');
    }

    const res = await sendTBSSInternal(data, schema, token);
    if (res.success) {
      logger.success('Gửi TBSS thành công (nội bộ)');
      return { success: true, data: res };
    }
    throw new Error(res.error || 'sendTBSSInternal failed');
    
  } catch (error) {
    logger.error('Gửi TBSS thất bại:', error.message);
    
    // Kiểm tra xem có phải lỗi token không
    const errorMsg = error.response?.status === 401 ? 
      'Token hết hạn hoặc không hợp lệ (401)' : 
      error.message;
    
    return {
      success: false,
      error: errorMsg,
      response: error.response ? error.response.data : null,
      tokenExpired: error.tokenExpired || false
    };
  }
}

/**
 * Lấy danh sách TBSS từ hệ thống einvoice
 * 
 * Function này gọi HTTP API nội bộ:
 * GET /api/wno/lwngroup
 * 
 * API này dùng để lấy danh sách các TBSS (Waiting Notification)
 * theo phân trang và điều kiện filter.
 * 
 * @param {Object} query - Query parameters
 * @param {number} query.start - Vị trí bắt đầu (pagination offset)
 * @param {number} query.count - Số lượng bản ghi cần lấy
 * @param {Object} query.filter - Điều kiện lọc dữ liệu TBSS
 * 
 * @returns {Promise<Object>} Danh sách TBSS
 */
async function getTBSSList(query) {
  try {
    const params = {
      start: query.start || 0,
      count: query.count || 20,
      filter: JSON.stringify(query.filter || {})
    };
    
    const response = await apiClient.get('/api/wno/lwngroup', { params });
    
    return {
      success: true,
      data: response
    };
    
  } catch (error) {
    logger.error('Lấy danh sách TBSS thất bại:', error.message);
    return {
      success: false,
      error: error.message
    };
  }
}

/**
 * Build TBSS data structure cho API genXML
 * Format: 
 * {
 *   stax: MST,
 *   sname: '',
 *   place: '',
 *   noti_dt: 'DD/MM/YYYY',
 *   noti_taxtype: 1,
 *   items: [...],
 *   action: 'HUY'
 * }
 * 
 * Flow: Nếu có parentId, các invoice khác sẽ dùng thông tin từ parentId
 * 
 * @param {Object} params
 * @param {string} params.mst - Mã số thuế
 * @param {Array<string>} params.invoiceIds - Danh sách ID hóa đơn
 * @param {Array<Object>} params.invoicesData - Thông tin đầy đủ hóa đơn từ DB
 * @param {string} params.parentId - ID cha (hóa đơn tham chiếu)
 * @param {Object} params.options - Tùy chọn
 * @returns {Object} TBSS data structure for /wno/xml
 */
function buildTBSSData(params) {
  const { mst, invoiceIds, invoicesData = [], parentId = null, options = {} } = params;
  
  // Get current date in DD/MM/YYYY format
  const now = new Date();
  const notiDate = `${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()}`;

  // Build items array cho /wno/xml
  // IMPORTANT: Do NOT copy parent invoice fields into child invoices.
  // Each invoice must keep its original form/serial/seq/idt/ma_cqthu from DB.
  // Only shared notification fields from `options` are applied to every item.
  const items = invoiceIds.map((id, index) => {
    // Tìm thông tin hóa đơn từ invoicesData (should contain selected invoices)
    const invOriginal = Array.isArray(invoicesData) && invoicesData.length > 0
      ? invoicesData.find(inv => String(inv.id) === String(id))
      : null;

    return {
      id: id.toString(),
      // Preserve invoice-specific fields from DB
      form: invOriginal?.form || '',
      serial: invOriginal?.serial || '',
      seq: invOriginal?.seq || '',
      idt: invOriginal?.idt || '',
      line: index + 1,

      // Shared notification fields (apply the same values to all items)
      noti_type: options.noti_type || 1,
      type_ref: options.type_ref || 1,
      rea: options.rea || 'Sai sót hóa đơn',
      bmail: options.bmail || '',

      // Preserve invoice-specific tax office code
      ma_cqthu: invOriginal?.ma_cqthu || ''
    };
  });
  
  // Map noti_type to action
  // noti_type 1 = Sai sót, 2 = Điều chỉnh, 3 = Hủy
  const actionMap = {
    1: '', // Sai sót - không cần action
    2: 'DIEU_CHINH', // Điều chỉnh
    3: 'HUY' // Hủy
  };
  const action = options.action || actionMap[options.noti_type] || '';
  
  // Format cho /wno/xml API (matching server expected format)
  const result = {
    stax: mst,
    sname: options.sname || '',
    place: options.place || '',
    noti_dt: notiDate,
    noti_taxtype: options.noti_taxtype || 1,
    items: items
  };
  
  // Chỉ thêm action nếu có giá trị
  if (action) {
    result.action = action;
  }
  
  return result;
}

module.exports = {
  generateTBSSXml,
  sendTBSS,
  getTBSSList,
  buildTBSSData
};
