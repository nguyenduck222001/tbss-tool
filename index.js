'use strict';

/**
 * Tool tự động tạo Thông Báo Sai Sót (TBSS) từ DB
 * 
 * Workflow:
 * 1. Nhập/Tìm token lưu
 * 2. Decode token để lấy MST
 * 3. Query DB để lấy danh sách hóa đơn gần đây
 * 4. User chọn tối đa 4 hóa đơn
 * 5. Chọn 1 hóa đơn làm ID cha (các hóa đơn khác sẽ dùng thông tin từ ID cha)
 * 6. Nhập địa danh
 * 7. Nhập tùy chọn (loại TBSS, lý do, email)
 * 8. Xác nhận và gửi CQT
 * 
 * Usage: npm start
 */

require('dotenv').config();

const inquirer = require('inquirer');
const tbssService = require('./services/tbssService');
const dbService = require('./services/dbService');
const tbssProcessor = require('./services/tbssProcessor');
const logger = require('./utils/logger');
const { setAuthToken } = require('./utils/apiClient');
// authService removed: authentication now via direct DB (MST input)

/**
 * Prompt chọn ID cha cho TBSS
 * Các ID khác sẽ dùng thông tin từ ID cha
 */
async function selectParentInvoice(invoicesData) {
  console.log('');
  console.log('═══════════════════════════════════════════════════════');
  console.log('Danh sách hóa đơn:');
  console.log('═══════════════════════════════════════════════════════');
  
  const choices = invoicesData.map((inv, idx) => ({
    // name: `[${idx + 1}] ID: ${inv.id} | ${inv.form}/${inv.serial} - ${inv.seq} | Ngày: ${inv.idt}`,
    // value: inv.id
    name: `[${inv.form}/${inv.serial} - ${inv.seq} | Ngày: ${inv.idt}`,
    value: inv.id
  }));
  
  const answer = await inquirer.prompt([
    {
      type: 'list',
      name: 'parentId',
      message: '⭐ Chọn hóa đơn làm ID cha (thông tin của hóa đơn này sẽ được áp dụng cho các hóa đơn còn lại):',
      choices: choices
    }
  ]);
  
  return answer.parentId;
}

/**
 * Prompt chọn danh sách hóa đơn từ DB (tối đa 4)
 */
async function selectInvoicesFromList(invoiceList) {
  if (invoiceList.length === 0) {
    throw new Error('Không tìm thấy hóa đơn nào trong DB');
  }
  
  console.log('');
  console.log('═══════════════════════════════════════════════════════');
  console.log(`Tìm thấy ${invoiceList.length} hóa đơn gần đây`);
  console.log('═══════════════════════════════════════════════════════');
  
  
  const choices = invoiceList.map((inv, idx) => ({
    name: `ID: ${inv.id} | ${inv.form}/${inv.serial} - Seq: ${inv.seq} | Ngày: ${inv.idt}`,
    value: {
      id: inv.id,
      
      form: inv.form,
      serial: inv.serial,
      seq: inv.seq,
      idt: inv.idt,
      bmail: inv.bmail,
      ma_cqthu: inv.ma_cqthu
    }
  }));
  
  const answer = await inquirer.prompt([
    {
      type: 'checkbox',
      name: 'selected',
      message: '✅ Chọn hóa đơn để tạo TBSS:',
      choices: choices,
      validate: (val) => {
        if (val.length === 0) return '⚠️  Vui lòng chọn ít nhất 1 hóa đơn';
        return true;
      }
    }
  ]);
  
  return answer.selected;
}

/**
 * Prompt user to enter form, serial and seq list (comma separated)
 * Returns { form, serial, seqArray }
 * KHONG query DB - chi thu thap input
 */
async function promptInvoiceFilter() {
  const answers = await inquirer.prompt([
    {
      type: 'input',
      name: 'form',
      message: 'Nhập Mẫu số:',
      validate: v => (v && String(v).trim() !== '') ? true : 'Mẫu số không được để trống'
    },
    {
      type: 'input',
      name: 'serial',
      message: 'Nhập Ký hiệu:',
      validate: v => (v && String(v).trim() !== '') ? true : 'Ký hiệu không được để trống'
    },
    {
      type: 'input',
      name: 'seqs',
      message: 'Nhập danh sách số hóa đơn:',
      validate: v => (v && String(v).trim() !== '') ? true : 'Vui lòng nhập ít nhất một số hóa đơn'
    }
  ]);

  const form = String(answers.form).trim();
  const serial = String(answers.serial).trim();
  const raw = String(answers.seqs).split(',').map(s => String(s).trim()).filter(s => s !== '');
  
  // Normalize seq values to fixed 8 characters (pad leading zeros)
  const normalizeSeq = (s) => String(s).trim().padStart(8, '0');
  const seqArray = raw.map(s => normalizeSeq(s));

  return { form, serial, seqArray };
}

/**
 * Xử lý luồng mới: validate DB và hỏi tạo TBSS cho tất cả
 */
async function processInvoiceFlow(mst) {
  while (true) {
    // Bước 2: Nhập form, serial, seq list
    logger.info('Nhập thông tin hóa đơn...');
    const { form, serial, seqArray } = await promptInvoiceFilter();

    // Bước 3: Query DB để validate
    logger.info('Đang tìm kiếm hóa đơn...');
    try {
      const invoiceList = await dbService.getInvoicesByFormSerialSeq(mst, form, serial, seqArray);
      
      if (invoiceList.length === 0) {
        // CASE 1: Không tìm thấy hóa đơn
        console.log('');
        console.log('❌ Không tìm thấy hóa đơn với:');
        console.log(`Form: ${form}`);
        console.log(`Serial: ${serial}`);
        console.log(`Seq: ${seqArray.join(', ')}`);
        console.log('');
        
        // Yêu cầu nhập lại từ đầu (không cần nhập lại MST)
        continue;
      }

      // CASE 2: Tìm thấy hóa đơn
      console.log('');
      console.log('═══════════════════════════════════════════════════════');
      console.log(`Tìm thấy ${invoiceList.length} hóa đơn:`);
      console.log('═══════════════════════════════════════════════════════');
      
      invoiceList.forEach((inv, idx) => {
        console.log(`${inv.form}/${inv.serial} - ${inv.seq} - ${inv.idt}`);
      });
      console.log('');

      // Bước 5: Hỏi có muốn tạo TBSS cho tất cả không
      const answer = await inquirer.prompt([
        {
          type: 'list',
          name: 'createAll',
          message: 'Bạn có muốn tạo TBSS cho tất cả các hóa đơn này không?',
          choices: [
            { name: 'Yes', value: true },
            { name: 'No', value: false }
          ]
        }
      ]);

      if (answer.createAll) {
        // Trả về danh sách hóa đơn để xử lý TBSS
        return invoiceList;
      } else {
        // Quay lại bước nhập form, serial, seq
        continue;
      }
    } catch (err) {
      logger.error('Lỗi khi tìm kiếm hóa đơn:', err.message);
      continue;
    }
  }
}

/**
 * Prompt nhập địa danh
 */
async function promptPlace() {
  const answer = await inquirer.prompt([
    {
      type: 'input',
      name: 'place',
      message: 'Địa danh :',
      default: 'HN'
    }
  ]);
  
  return answer.place.trim();
}

/**
 * Prompt tùy chọn TBSS
 */
async function promptTBSSOptions() {
  const answers = await inquirer.prompt([
    {
      type: 'list',
      name: 'type_ref',
      message: 'Chọn loại hóa đơn áp dụng:',
      choices: [
        { name: '1. Hóa đơn điện tử theo Nghị định 123/2020/NĐ-CP', value: 1 },
        { name: '2. Hóa đơn điện tử có mã xác thực của cơ quan thuế', value: 2 },
        { name: '3. Các loại hóa đơn theo Nghị định 51/2010/NĐ-CP và 04/2014/NĐ-CP', value: 3 },
        { name: '4. Hóa đơn đặt in theo Nghị định 123/2020/NĐ-CP', value: 4 }
      ],
      default: 0
    },
    {
      type: 'list',
      name: 'noti_type',
      message: 'Loại thông báo:',
      choices: [
        { name: '1. Sai sót', value: 1 },
        { name: '2. Điều chỉnh', value: 2 },
        { name: '3. Hủy', value: 3 }
      ],
      default: 0
    },
    {
      type: 'input',
      name: 'rea',
      message: 'Lý do:',
      default: ''
    },
    {
      type: 'input',
      name: 'bmail',
      message: 'Email nhận thông báo:',
      default: ''
    }
  ]);
  
  return answers;
}

/**
 * Confirm trước khi gửi
 */
async function confirmSend(mst, ids, parentId) {
  console.log('');
  console.log('═══════════════════════════════════════════════════════');
  console.log('📋 THÔNG TIN TBSS SẼ TẠO:');
  console.log('═══════════════════════════════════════════════════════');
  console.log(`MST: ${mst}`);
  console.log(`Số lượng hóa đơn: ${ids.length}`);
  if (parentId && ids.length > 1) {
    const childIds = ids.filter(id => String(id) !== String(parentId));
    console.log(`ID cha: ${parentId}`);
    console.log(`ID con (${childIds.length}): ${childIds.join(', ')}`);
  } else {
    console.log(`Danh sách ID: ${ids.join(', ')}`);
  }
  console.log('═══════════════════════════════════════════════════════');
  console.log('');
  
  const answer = await inquirer.prompt([
    {
      type: 'confirm',
      name: 'confirm',
      message: '⚠️  Xác nhận tạo TBSS và gửi CQT?',
      default: false
    }
  ]);
  
  return answer.confirm;
}

/**
 * Run the full flow once. This function contains the original main logic
 * but will be invoked repeatedly by the top-level loop. It throws on
 * unexpected errors so that the top-level preserves the original exit-on-error
 * behavior.
 */
async function runOnce() {
  // **Bước 1: Nhập MST doanh nghiệp (không yêu cầu JWT token)**
  logger.info('Bước 1: Nhập MST doanh nghiệp (sử dụng DB trực tiếp)...');
  const { mst: inputMst } = await inquirer.prompt([
    {
      type: 'input',
      name: 'mst',
      message: 'Nhập mã số thuế doanh nghiệp:',
      validate: (val) => {
        if (!val || val.trim() === '') return 'MST không được để trống';
        if (!/^\d{10,13}(-\d{1,3})?$/.test(val.trim())) {
          return 'MST không hợp lệ! Vui lòng nhập định dạng đúng';
        }
        return true;
      }
    }
  ]);
  const mst = inputMst.trim();
  logger.success(`✓ MST được nhập: ${mst}`);
  
  // **Bước 2: Query DB để tìm công ty**
  logger.info('Bước 2: Tìm thông tin công ty trong DB...');
  const companies = await dbService.getCompanyByMST(mst);
  
  if (companies.length === 0) {
    throw new Error(`Không tìm thấy công ty nào với MST: ${mst}`);
  }
  
  logger.success(`✓ Tìm thấy ${companies.length} công ty`);
  companies.forEach((c, idx) => {
    logger.debug(`  ${idx + 1}. Code: ${c.code}, Taxc: ${c.taxc}`);
  });

  // Chọn company mặc định (nếu nhiều) — có thể chỉnh sau nếu cần
  const selectedCompany = companies[0];
  const taxc = selectedCompany.taxc || selectedCompany.code || mst.replace(/-/g, '');
  const schema = 'i' + mst.replace(/-/g, '');

  // Tạo fake JWT (jwt.decode chỉ cần payload base64) để server có token info (schema, mst, taxc, ou, uid)
  const makeFakeToken = (payload) => {
    const header = { alg: 'none', typ: 'JWT' };
    const base64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    const token = `${base64url(header)}.${base64url(payload)}.`; // trailing dot for empty signature
    return token;
  };

  const fakePayload = {
    schema: schema,
    mst: mst,
    taxc: taxc,
    uid: `${taxc}.admin`,
    ou: 1
  };

  const fakeJwt = makeFakeToken(fakePayload);
  setAuthToken(fakeJwt);
  logger.debug(`Đã set fake token cho API client (schema=${schema}, mst=${mst})`);
  
  // **Bước 4: Xử lý luồng mới - nhập form/serial/seq, validate DB, hỏi tạo TBSS cho tất cả**
  logger.info('Bước 4: Tìm kiếm và chọn hóa đơn...');
  const invoicesData = await processInvoiceFlow(mst);
  const invoiceIds = invoicesData.map(inv => String(inv.id));
  
  logger.success(`✓ Đã chọn ${invoiceIds.length} hóa đơn: ${invoiceIds.join(', ')}`);
  
  // **Bước 5: Hỏi địa danh**
  logger.info('Bước 5: Nhập thông tin TBSS...');
  const place = await promptPlace();
  
  // **Bước 6: Nhập tùy chọn TBSS**
  const options = await promptTBSSOptions();
  options.place = place;
  
  // **Bước 7: Xác nhận**
  const confirmed = await confirmSend(mst, invoiceIds, null); // Không có parentId nữa
  
  if (!confirmed) {
    logger.warn('Đã hủy thao tác');
    return;
  }
  
  // **Bước 8: Chuẩn bị và gửi TBSS từng hóa đơn (mỗi TBSS 1 hóa đơn)**
  logger.info('Bước 8: Chuẩn bị và gửi TBSS từng hóa đơn (mỗi TBSS 1 hóa đơn)...');

  let successCount = 0;
  let errorCount = 0;

  for (let i = 0; i < invoiceIds.length; i++) {
    const id = invoiceIds[i];
    console.log(`Đang gửi TBSS cho hóa đơn ${i + 1}/${invoiceIds.length}: ${id}`);

    // Build payload chỉ chứa 1 invoice
    const singleTbssInput = tbssService.buildTBSSData({
      mst: mst,
      invoiceIds: [id],
      invoicesData: invoicesData,
      parentId: null, // Không có parentId trong luồng mới
      options: options
    });

    // Debug / Preview (hidden in normal mode)
    logger.debug('Preview TBSS payload: stax=%s, noti_dt=%s, items=%d', singleTbssInput.stax, singleTbssInput.noti_dt, (singleTbssInput.items || []).length);
    logger.debug('Full TBSS payload (single): %s', JSON.stringify(singleTbssInput, null, 2));

    // Process TBSS via local processor (build XML, sign, insert DB, send CQT)
    logger.info('Xử lý TBSS nội bộ cho hóa đơn %s...', id);
    try {
      const procRes = await tbssProcessor.processTBSS({ schema, mst, invoiceId: id, invoicesData, parentId: null, options });
      if (procRes && procRes.success && procRes.affectedRows && procRes.affectedRows > 0) {
        successCount++;
      } else if (procRes && procRes.success && typeof procRes.affectedRows === 'number') {
        // processed but no affected rows - count as error
        errorCount++;
      } else {
        errorCount++;
      }
    } catch (err) {
      logger.error(`Xử lý TBSS lỗi cho invoice ${id}: ${err.message || err}`);
      errorCount++;
      continue;
    }
  }

  // Hiển thị tóm tắt kết quả
  console.log('');
  console.log('══════════════════════════════');
  console.log('KẾT QUẢ');
  console.log('══════════════════════════════');
  console.log(`TBSS tạo thành công: ${successCount}`);
  console.log(`TBSS lỗi: ${errorCount}`);
  console.log('🎯 KẾT QUẢ');
  console.log('═══════════════════════════════════════════════════════');

  if (successCount > 0) {
    logger.success(`Tạo và gửi TBSS thành công: ${successCount}`);
  }
  if (errorCount > 0) {
    logger.error(`TBSS lỗi: ${errorCount}`);
  }

  console.log('═══════════════════════════════════════════════════════');
  console.log('');
}

/**
 * Top-level main: prints banner once, then repeatedly runs `runOnce()`.
 * If `runOnce()` throws, preserve previous behavior and exit with code 1.
 */
async function main() {
  console.log('');
  console.log('╔═══════════════════════════════════════════════════════╗');
  console.log('║     TOOL TỰ ĐỘNG TẠO TBSS TỪ DANH SÁCH ID HÓA ĐƠN    ║');
  console.log('╚═══════════════════════════════════════════════════════╝');
  console.log('');

  // Infinite loop: after each completed run (including user cancellation)
  // we return to the initial MST prompt. We do not create extra
  // listeners or promisified timers here — each iteration awaits
  // prompts sequentially and then resolves.
  while (true) {
    try {
      await runOnce();
    } catch (error) {
      console.log('');
      logger.error('Có lỗi xảy ra:', error.message);
      if (process.env.DEBUG === 'true') {
        console.error(error.stack);
      }
      process.exit(1);
    }
  }
}

// Run
if (require.main === module) {
  main().catch(err => {
    logger.error('Fatal error:', err.message);
    process.exit(1);
  });
}

module.exports = { main };
