// Admin sessiyalari serverda (admin_sessions jadvalida) saqlanadi.
// cookie-session faqat tasodifiy sessiya ID sini olib yuradi: logout qilinganda
// yoki muddat tugaganda bazadagi yozuv o'chadi va cookie nusxasi ham kuchini yo'qotadi.
const crypto = require('crypto');
const { db } = require('./db');

const TTL_MS = 12 * 3600 * 1000; // admin sessiyasi 12 soat

function cleanup() {
  db.prepare('DELETE FROM admin_sessions WHERE expires_at < ?').run(Date.now());
}

function login(req, via) {
  cleanup();
  const id = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO admin_sessions (id, via, expires_at) VALUES (?, ?, ?)').run(id, via, Date.now() + TTL_MS);
  req.session.adminSid = id;
  delete req.session.isAdmin; // eski formatdagi belgini olib tashlaymiz
}

function logout(req) {
  if (req.session.adminSid) db.prepare('DELETE FROM admin_sessions WHERE id = ?').run(req.session.adminSid);
  req.session.adminSid = null;
  delete req.session.isAdmin;
}

function isAdmin(req) {
  const id = req.session && req.session.adminSid;
  if (!id || typeof id !== 'string') return false;
  const row = db.prepare('SELECT expires_at FROM admin_sessions WHERE id = ?').get(id);
  if (!row || row.expires_at < Date.now()) {
    req.session.adminSid = null;
    return false;
  }
  return true;
}

// Admin login/parolini tekshirish (.env: ADMIN_USERNAME, ADMIN_PASSWORD).
// Vaqtga bog'liq taqqoslash (timing attack) bo'lmasligi uchun timingSafeEqual.
function safeEq(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function adminUsername() { return process.env.ADMIN_USERNAME || 'admin'; }
function isAdminUsername(username) { return safeEq(String(username || '').trim(), adminUsername()); }
function checkPassword(username, password) {
  return isAdminUsername(username) && !!process.env.ADMIN_PASSWORD && safeEq(password || '', process.env.ADMIN_PASSWORD);
}

// Barcha admin sessiyalarini bekor qilish (masalan, parol almashtirilgandan keyin)
function logoutAll() {
  db.prepare('DELETE FROM admin_sessions').run();
}

module.exports = { login, logout, isAdmin, logoutAll, checkPassword, isAdminUsername, TTL_MS };
