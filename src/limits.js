// Mijoz chek yuklashlari uchun cheklovlar: disk to'lib ketishi va admin Telegramiga
// spam kelishining oldini oladi. Saytdagi kabinet ham, Mini App ham shu funksiyalardan foydalanadi.
const { db } = require('./db');

const MAX_UPLOADS_PER_DAY = 10;
const MAX_PENDING_TOPUPS = 3;
const MIN_TOPUP = 1000;

function uploadsLast24h(clientId) {
  const q = "SELECT COUNT(*) n FROM %T WHERE client_id = ? AND receipt_path IS NOT NULL AND created_at >= datetime('now','localtime','-1 day')";
  return db.prepare(q.replace('%T', 'payments')).get(clientId).n + db.prepare(q.replace('%T', 'topups')).get(clientId).n;
}

// null — ruxsat; matn — xato sababi
function paymentUploadError(clientId, serviceId) {
  const pending = db.prepare("SELECT 1 FROM payments WHERE client_id = ? AND service_id = ? AND status = 'pending'").get(clientId, serviceId);
  if (pending) return "Bu xizmat uchun yuborilgan chek hali tekshirilmoqda. Admin ko'rib chiqishini kuting yoki avvalgi chekni bekor qiling.";
  if (uploadsLast24h(clientId) >= MAX_UPLOADS_PER_DAY) return "Bir kunda juda ko'p chek yuborildi. Ertaga qayta urinib ko'ring yoki admin bilan bog'laning.";
  return null;
}

function topupUploadError(clientId) {
  const n = db.prepare("SELECT COUNT(*) n FROM topups WHERE client_id = ? AND status = 'pending'").get(clientId).n;
  if (n >= MAX_PENDING_TOPUPS) return `Sizda ${n} ta tekshirilayotgan so'rov bor. Admin ko'rib chiqishini kuting.`;
  if (uploadsLast24h(clientId) >= MAX_UPLOADS_PER_DAY) return "Bir kunda juda ko'p chek yuborildi. Ertaga qayta urinib ko'ring yoki admin bilan bog'laning.";
  return null;
}

// "100 000", "100000 so'm" kabi matndan summa. Noto'g'ri yoki juda kichik bo'lsa — null
function parseAmount(raw) {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (!digits || digits.length > 12) return null;
  const n = parseInt(digits, 10);
  return n >= MIN_TOPUP ? n : null;
}

module.exports = { paymentUploadError, topupUploadError, parseAmount, MIN_TOPUP, MAX_UPLOADS_PER_DAY };
