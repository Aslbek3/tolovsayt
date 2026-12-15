// Mijoz kabineti: xizmatni boshqa mijozga o'tkazish (/transfer/:id). client.js ichida `auth` bilan ulanadi.
// Qadamlar: 1) qabul qiluvchining telefoni + o'z parolingiz  2) tasdiqlash sahifasi  3) o'tkazish.
const express = require('express');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const { db } = require('../db');
const tg = require('../telegram');
const { esc, fmtPhone, fmtDate } = require('../utils');
const tr = require('../transfer');

const router = express.Router();
const CONFIRM_TTL = 10 * 60 * 1000; // tasdiqlash 10 daqiqa amal qiladi

// Parol taxmin qilish va raqamlarni "skanerlash"ga qarshi
const stepLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 10,
  handler: (req, res) => {
    req.flash('error', "Juda ko'p urinish. 15 daqiqadan so'ng qayta urinib ko'ring.");
    res.redirect(`/transfer/${req.params.id}`);
  },
});

tr.ensureSchema(db);

function pendingFor(req, serviceId) {
  const p = req.session.transfer;
  if (!p || p.sid !== Number(serviceId) || p.exp < Date.now()) return null;
  return p;
}

router.get('/:id', (req, res) => {
  const chk = tr.checkService(db, req.params.id, req.client.id);
  if (!chk.service) return res.redirect('/');
  res.render('client/transfer', { title: "Xizmatni o'tkazish", step: 'form', service: chk.service, blocked: chk.ok ? null : chk.error, phone: '' });
});

router.post('/:id', stepLimiter, (req, res) => {
  const back = msg => { req.flash('error', msg); res.redirect(`/transfer/${req.params.id}`); };
  const chk = tr.checkService(db, req.params.id, req.client.id);
  if (!chk.service) return res.redirect('/');
  if (!chk.ok) return back(chk.error);
  if (!bcrypt.compareSync(req.body.password || '', req.client.password_hash)) return back("Parol noto'g'ri");
  const rc = tr.findRecipient(db, req.body.phone, req.client.id);
  if (!rc.ok) return back(rc.error);
  req.session.transfer = { sid: chk.service.id, to: rc.to.id, exp: Date.now() + CONFIRM_TTL };
  res.redirect(`/transfer/${chk.service.id}/confirm`);
});

router.get('/:id/confirm', (req, res) => {
  const p = pendingFor(req, req.params.id);
  if (!p) { req.flash('error', "Tasdiqlash muddati o'tdi, qaytadan boshlang"); return res.redirect(`/transfer/${req.params.id}`); }
  const chk = tr.checkService(db, p.sid, req.client.id);
  const to = db.prepare('SELECT id, name, phone FROM clients WHERE id = ?').get(p.to);
  if (!chk.service || !to) { req.session.transfer = null; return res.redirect('/'); }
  res.render('client/transfer', { title: "O'tkazishni tasdiqlang", step: 'confirm', service: chk.service, blocked: chk.ok ? null : chk.error, to });
});

router.post('/:id/cancel', (req, res) => {
  req.session.transfer = null;
  res.redirect('/');
});

router.post('/:id/confirm', (req, res) => {
  const p = pendingFor(req, req.params.id);
  req.session.transfer = null;
  if (!p) { req.flash('error', "Tasdiqlash muddati o'tdi, qaytadan boshlang"); return res.redirect(`/transfer/${req.params.id}`); }

  const r = tr.transfer(db, { serviceId: p.sid, fromClientId: req.client.id, toClientId: p.to });
  if (!r.ok) { req.flash('error', r.error); return res.redirect('/'); }

  const s = r.service;
  const from = req.client;
  if (r.to.tg_chat_id) {
    tg.send(r.to.tg_chat_id, `🎁 <b>Sizga xizmat o'tkazildi</b>\n` +
      `${s.type === 'sayt' ? '🌐' : '🤖'} ${esc(s.name)}\n` +
      `👤 Kimdan: ${esc(from.name)} (${tr.maskPhone(from.phone)})\n` +
      `📅 To'langan muddat: ${fmtDate(s.paid_until)} gacha\n` +
      'Endi u sizning kabinetingizda ko\'rinadi, keyingi to\'lovlar ham sizdan.').catch(console.error);
  }
  if (from.tg_chat_id) {
    tg.send(from.tg_chat_id, `✅ <b>${esc(s.name)}</b> xizmati ${esc(r.to.name)} (${tr.maskPhone(r.to.phone)}) ga o'tkazildi.`).catch(console.error);
  }
  tg.sendAdmin(`🔁 <b>Xizmat o'tkazildi</b> (mijozlar o'zi)\n` +
    `🤖 ${esc(s.name)}\n` +
    `👤 ${esc(from.name)} · ${fmtPhone(from.phone)}\n` +
    `➡️ ${esc(r.to.name)} · ${fmtPhone(r.to.phone)}`).catch(console.error);

  req.flash('success', `"${s.name}" ${r.to.name} ga o'tkazildi`);
  res.redirect('/');
});

module.exports = router;
