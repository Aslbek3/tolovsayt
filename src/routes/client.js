const fs = require('fs');
const express = require('express');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const { db } = require('../db');
const upload = require('./upload');
const limits = require('../limits');
const tg = require('../telegram');
const billing = require('../billing');
const adminSession = require('../adminSession');
const { normPhone, token, esc, money } = require('../utils');

const router = express.Router();
const LIMIT_MSG = "Juda ko'p urinish. 15 daqiqadan so'ng qayta urinib ko'ring.";
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, message: LIMIT_MSG });
// Admin loginiga urinishlar uchun qattiqroq cheklov (avvalgi /admin/login dagi kabi 10 ta)
const adminLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 10, message: LIMIT_MSG,
  skip: req => !adminSession.isAdminUsername(req.body.login || req.body.phone),
});

function auth(req, res, next) {
  if (!req.session.clientId) return res.redirect('/login');
  const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(req.session.clientId);
  // Parol almashtirilgan bo'lsa (session_ver oshgan), eski sessiyalar bekor
  if (!client || (req.session.ver || 0) !== client.session_ver) {
    req.session.clientId = null;
    return res.redirect('/login');
  }
  req.client = client;
  res.locals.me = client;
  next();
}

// ---------- Yagona kirish: admin ham, mijoz ham shu sahifadan ----------
// Birinchi maydonga mijoz telefon raqamini, admin esa o'z loginini (ADMIN_USERNAME) yozadi.
// Admin bo'lsa server tomonda admin_sessions yozuvi ochiladi va /admin ga, aks holda
// mijoz kabinetiga yo'naltiriladi. Bitta brauzerda bir vaqtda faqat bitta rol qoladi.
router.get('/login', (req, res) => {
  if (adminSession.isAdmin(req)) return res.redirect('/admin');
  if (req.session.clientId) return res.redirect('/');
  res.render('client/login', { title: 'Kirish' });
});

router.post('/login', loginLimiter, adminLoginLimiter, (req, res) => {
  const login = String(req.body.login || req.body.phone || '').trim();
  const password = req.body.password || '';

  if (adminSession.checkPassword(login, password)) {
    req.session.clientId = null;
    adminSession.login(req, 'password');
    return res.redirect('/admin');
  }

  const phone = normPhone(login);
  const c = phone ? db.prepare('SELECT * FROM clients WHERE phone = ?').get(phone) : null;
  if (!c || !bcrypt.compareSync(password, c.password_hash)) {
    req.flash('error', "Login yoki parol noto'g'ri");
    return res.redirect('/login');
  }
  adminSession.logout(req);
  req.session.clientId = c.id;
  req.session.ver = c.session_ver;
  res.redirect('/');
});

router.post('/logout', (req, res) => {
  adminSession.logout(req);
  req.session.clientId = null;
  res.redirect('/login');
});

// ---------- Asosiy sahifa ----------
router.get('/', auth, (req, res) => {
  const services = db.prepare('SELECT * FROM services WHERE client_id = ? ORDER BY paid_until').all(req.client.id);

  // Tekshirilayotgan cheklar — xizmat id si bo'yicha. Bitta xizmatda bir nechta
  // pending bo'lsa, eng yangisi qoladi (shuning uchun ORDER BY id DESC).
  const pendingByService = {};
  for (const p of db.prepare(`SELECT id, service_id, amount, months, created_at FROM payments
    WHERE client_id = ? AND status = 'pending' ORDER BY id DESC`).all(req.client.id)) {
    if (!pendingByService[p.service_id]) {
      pendingByService[p.service_id] = { id: p.id, amount: p.amount, months: p.months, created_at: p.created_at };
    }
  }

  // Oxirgi rad etilgan to'lov: faqat 14 kun ichidagi VA shu xizmat uchun undan keyin
  // yangi to'lov yuborilmagan bo'lsa (yuborilgan bo'lsa, eslatib o'tirish keraksiz).
  const rejected = db.prepare(`SELECT p.service_id, s.name AS service_name, p.amount, p.admin_note
    FROM payments p JOIN services s ON s.id = p.service_id
    WHERE p.client_id = ? AND p.status = 'rejected'
      AND p.created_at >= date('now','localtime','-14 day')
      AND NOT EXISTS (SELECT 1 FROM payments p2 WHERE p2.service_id = p.service_id AND p2.id > p.id)
    ORDER BY p.id DESC LIMIT 1`).get(req.client.id) || null;

  res.render('client/dashboard', {
    title: 'Mening xizmatlarim',
    services, pendingByService,
    balance: req.client.balance,
    rejected,
    next: billing.nextDue(req.client.id),
    botUsername: tg.getBotUsername(),
  });
});

router.post('/telegram-link', auth, (req, res) => {
  const t = token(12);
  db.prepare('UPDATE clients SET tg_link_token = ? WHERE id = ?').run(t, req.client.id);
  const bot = tg.getBotUsername();
  if (!bot) { req.flash('error', 'Telegram bot hozircha sozlanmagan'); return res.redirect('/'); }
  res.redirect(`https://t.me/${bot}?start=${t}`);
});

router.post('/telegram-unlink', auth, (req, res) => {
  db.prepare('UPDATE clients SET tg_chat_id = NULL WHERE id = ?').run(req.client.id);
  req.flash('success', 'Telegram uzildi');
  res.redirect('/profile');
});

router.get('/pay/:id', auth, (req, res) => {
  const service = db.prepare('SELECT * FROM services WHERE id = ? AND client_id = ?').get(req.params.id, req.client.id);
  if (!service) return res.redirect('/');
  res.render('client/pay', { title: "To'lov", service, plans: billing.planOptions(service), balance: req.client.balance });
});

router.post('/pay/:id/balance', auth, async (req, res) => {
  const service = db.prepare('SELECT * FROM services WHERE id = ? AND client_id = ?').get(req.params.id, req.client.id);
  if (!service) return res.redirect('/');
  const r = await billing.payFromBalance(service.id, billing.clampMonths(req.body.months));
  req.flash(r.ok ? 'success' : 'error', r.ok ? `To'landi! Yangi muddat: ${r.paid_until}` : r.error);
  res.redirect(r.ok ? '/' : `/pay/${service.id}`);
});

// Avto-uzaytirish va tarif (oylik/yillik) — mijoz o'zi tanlaydi
router.post('/pay/:id/renewal', auth, (req, res) => {
  const r = billing.setRenewal(req.params.id, req.client.id, { auto_renew: req.body.auto_renew, renew_months: req.body.renew_months });
  if (!r.ok) return res.redirect('/');
  req.flash('success', r.auto_renew
    ? `Avto-uzaytirish yoqildi (${r.renew_months === 12 ? 'yillik' : 'oylik'}). Muddat tugaganda balansdan yechiladi.`
    : "Avto-uzaytirish o'chirildi");
  res.redirect(`/pay/${req.params.id}`);
});

router.post('/pay/:id', auth, (req, res, next) => {
  upload.single('receipt')(req, res, err => {
    if (err) { req.flash('error', err.message); return res.redirect(`/pay/${req.params.id}`); }
    next();
  });
}, (req, res) => {
  const service = db.prepare('SELECT * FROM services WHERE id = ? AND client_id = ?').get(req.params.id, req.client.id);
  if (!service) { upload.removeFile(req.file); return res.redirect('/'); }
  if (!req.file) { req.flash('error', 'Chek rasmini yuklang'); return res.redirect(`/pay/${service.id}`); }
  const limitErr = !upload.looksValid(req.file.path)
    ? "Fayl buzilgan yoki rasm/PDF emas. Chekning skrinshotini yuklang."
    : limits.paymentUploadError(req.client.id, service.id);
  if (limitErr) { upload.removeFile(req.file); req.flash('error', limitErr); return res.redirect(`/pay/${service.id}`); }
  const months = billing.clampMonths(req.body.months);
  const amount = billing.priceFor(service, months);
  const comment = (req.body.comment || '').slice(0, 500) || null;
  const r = db.prepare('INSERT INTO payments (client_id, service_id, months, amount, receipt_path, comment) VALUES (?, ?, ?, ?, ?, ?)')
    .run(req.client.id, service.id, months, amount, req.file.path, comment);
  tg.notifyAdminPayment({
    id: r.lastInsertRowid, client_name: req.client.name, phone: req.client.phone,
    service_name: service.name, months, amount, comment, receipt_path: req.file.path,
  }).catch(console.error);
  req.flash('success', "Chek yuborildi! Admin tekshirib tasdiqlagach, muddat avtomatik uzayadi.");
  res.redirect('/payments');
});

// ---------- To'lovlar tarixi: to'lovlar va hisob to'ldirishlar bitta ro'yxatda ----------
router.get('/payments', auth, (req, res) => {
  const payments = db.prepare(`SELECT p.id, p.created_at, p.amount, p.status, p.admin_note, p.comment, p.months, p.period_end,
      s.name AS service_name, s.type AS type
    FROM payments p JOIN services s ON s.id = p.service_id
    WHERE p.client_id = ? ORDER BY p.created_at DESC, p.id DESC LIMIT 50`).all(req.client.id)
    .map(r => ({ kind: 'payment', ...r }));

  const topups = db.prepare(`SELECT id, created_at, amount, status, admin_note, comment
    FROM topups WHERE client_id = ? ORDER BY created_at DESC, id DESC LIMIT 50`).all(req.client.id)
    .map(r => ({ kind: 'topup', ...r }));

  // created_at 'YYYY-MM-DD HH:MM:SS' formatida — matn solishtirishi to'g'ri ishlaydi.
  // Vaqtlar teng chiqsa, id bo'yicha ikkilamchi saralaymiz (yangisi yuqorida).
  const history = payments.concat(topups)
    .sort((a, b) => (a.created_at === b.created_at ? b.id - a.id : (a.created_at < b.created_at ? 1 : -1)))
    .slice(0, 50);

  res.render('client/payments', { title: "To'lovlar tarixi", history });
});

// Mijoz o'zining tekshirilayotgan chekini bekor qiladi
router.post('/payments/:id/cancel', auth, (req, res) => {
  const p = db.prepare("SELECT * FROM payments WHERE id = ? AND client_id = ? AND status = 'pending'")
    .get(req.params.id, req.client.id);
  if (!p) {
    req.flash('error', "Chek topilmadi — ehtimol admin allaqachon ko'rib chiqqan");
    return res.redirect('/');
  }
  const service = db.prepare('SELECT name FROM services WHERE id = ?').get(p.service_id);

  // Bekor qilingan chekning rasmi kerak emas — diskdan o'chiramiz
  if (p.receipt_path) {
    try { fs.unlinkSync(p.receipt_path); } catch (e) { /* fayl yo'q bo'lsa jim o'tamiz */ }
  }
  db.prepare('DELETE FROM payments WHERE id = ?').run(p.id);

  tg.sendAdmin("🚫 <b>Chek bekor qilindi</b> — mijoz o'zi bekor qildi\n" +
    `👤 ${esc(req.client.name)}\n` +
    `🤖 ${esc(service ? service.name : '—')}\n` +
    `💰 ${money(p.amount)}`).catch(console.error);

  req.flash('success', 'Chek bekor qilindi. Qaytadan yuborishingiz mumkin.');
  res.redirect('/');
});

// O'z botini boshqarish: holat, restart, loglar (src/routes/clientManage.js)
router.use('/xizmat', auth, require('./clientManage'));

// Eski havolalar va bot xabarlari uchun saqlanadi — "Hisobim" profilga birlashtirildi
router.get('/hisobim', auth, (req, res) => res.redirect('/profile'));

router.get('/topup', auth, (req, res) => res.render('client/topup', { title: "Hisobni to'ldirish" }));

router.post('/topup', auth, (req, res, next) => {
  upload.single('receipt')(req, res, err => {
    if (err) { req.flash('error', err.message); return res.redirect('/topup'); }
    next();
  });
}, (req, res) => {
  const fail = msg => { upload.removeFile(req.file); req.flash('error', msg); res.redirect('/topup'); };
  const amount = limits.parseAmount(req.body.amount);
  if (!amount) return fail("To'g'ri summa kiriting (kamida 1 000 so'm)");
  if (!req.file) return fail('Chek rasmini yuklang');
  if (!upload.looksValid(req.file.path)) return fail('Fayl buzilgan yoki rasm/PDF emas. Chekning skrinshotini yuklang.');
  const limitErr = limits.topupUploadError(req.client.id);
  if (limitErr) return fail(limitErr);
  const comment = (req.body.comment || '').slice(0, 500) || null;
  billing.requestTopup(req.client.id, amount, req.file.path, comment).catch(console.error);
  req.flash('success', "So'rov yuborildi! Admin tekshirib tasdiqlagach, balansingiz to'ldiriladi.");
  // Eski kodda '/hisobim' edi; u endi redirect bo'lgani uchun flash xabar yo'qolib ketardi
  res.redirect('/profile');
});

// ---------- Profil (eski "Hisobim" bo'limi ham shu yerda) ----------
// DIQQAT: top-level local nomi `client` BO'LMASLIGI kerak — bu loyihadagi EJS bagi
// tufayli shunday nomli local include() ni sindiradi. Shuning uchun `summary`.
router.get('/profile', auth, (req, res) => {
  const summary = billing.accountSummary(req.client.id);
  res.render('client/profile', { title: 'Hisobim', summary, botUsername: tg.getBotUsername() });
});

router.post('/profile/password', auth, (req, res) => {
  const { old_password, new_password } = req.body;
  if (!bcrypt.compareSync(old_password || '', req.client.password_hash)) {
    req.flash('error', "Eski parol noto'g'ri"); return res.redirect('/profile');
  }
  if (!new_password || new_password.length < 6) {
    req.flash('error', "Yangi parol kamida 6 belgi bo'lsin"); return res.redirect('/profile');
  }
  // Boshqa qurilmalardagi sessiyalar bekor bo'ladi, joriy sessiya yangi versiyani oladi
  db.prepare('UPDATE clients SET password_hash = ?, session_ver = session_ver + 1 WHERE id = ?').run(bcrypt.hashSync(new_password, 10), req.client.id);
  req.session.ver = req.client.session_ver + 1;
  req.flash('success', "Parol o'zgartirildi. Boshqa qurilmalardan chiqarildingiz.");
  res.redirect('/profile');
});

// Xizmatni boshqa mijozga o'tkazish (adminsiz)
router.use('/transfer', auth, require('./transfer'));

module.exports = router;
