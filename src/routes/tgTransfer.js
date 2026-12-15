// Telegram Mini App: xizmatni boshqa mijozga o'tkazish (JSON API, /tg/transfer/*).
// tg.js ichida requireLinkedClient bilan ulanadi — mijoz Telegram initData orqali tasdiqlangan,
// shuning uchun bu yerda parol so'ralmaydi; o'rniga qabul qiluvchini ko'rsatib tasdiqlash qadami bor.
const express = require('express');
const rateLimit = require('express-rate-limit');
const { db } = require('../db');
const tg = require('../telegram');
const { fmtPhone } = require('../utils');
const tr = require('../transfer');

const router = express.Router();
tr.ensureSchema(db);

// Raqamlarni "skanerlash"ga qarshi: Telegram foydalanuvchisi bo'yicha 15 daqiqada 15 ta tekshiruv
const checkLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 15,
  keyGenerator: req => 'tg:' + req.client.id,
  handler: (req, res) => res.status(429).json({ ok: false, error: "Juda ko'p urinish. 15 daqiqadan so'ng qayta urinib ko'ring." }),
});

function prepare(req) {
  const chk = tr.checkService(db, req.body.service_id, req.client.id);
  if (!chk.ok) return chk;
  const rc = tr.findRecipient(db, req.body.phone, req.client.id);
  if (!rc.ok) return rc;
  return { ok: true, service: chk.service, to: rc.to };
}

// 1-qadam: raqamni tekshirish va qabul qiluvchini ko'rsatish
router.post('/check', checkLimiter, (req, res) => {
  const r = prepare(req);
  if (!r.ok) return res.json({ ok: false, error: r.error });
  res.json({ ok: true, to: { name: r.to.name, phone: fmtPhone(r.to.phone) } });
});

// 2-qadam: tasdiqlangach o'tkazish (hamma shart qayta tekshiriladi)
router.post('/', (req, res) => {
  const p = prepare(req);
  if (!p.ok) return res.json({ ok: false, error: p.error });
  const r = tr.transfer(db, { serviceId: p.service.id, fromClientId: req.client.id, toClientId: p.to.id });
  if (!r.ok) return res.json({ ok: false, error: r.error });
  tr.notify(tg, r, req.client);
  res.json({ ok: true, to: { name: r.to.name } });
});

module.exports = router;
