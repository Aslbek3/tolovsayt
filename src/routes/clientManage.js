// Mijoz kabineti: /xizmat/:id — o'z boti/saytining holati, qayta ishga tushirish va oxirgi loglar.
// client.js dagi `auth` dan keyin ulanadi (req.client tayyor). Faqat:
//  - shu mijozga tegishli xizmat, admin ruxsat bergan (client_control) va pm2 ga bog'langan;
//  - shu pm2 jarayoni boshqa mijozning xizmatiga ham bog'lanmagan bo'lsa;
//  - restart faqat faol (to'lov qilingan) xizmat uchun.
const express = require('express');
const { db } = require('../db');
const monitor = require('../monitor');
const core = require('../monitorCore');
const tg = require('../telegram');
const { esc, fmtPhone } = require('../utils');

const router = express.Router();
const RESTART_GAP = 60 * 1000; // bir xizmatni daqiqada ko'pi bilan bir marta
const lastRestart = new Map();

async function load(req) {
  const s = db.prepare('SELECT * FROM services WHERE id = ? AND client_id = ?').get(req.params.id, req.client.id);
  if (!s) return { error: 'Xizmat topilmadi' };
  if (s.client_control === 0) return { error: "Bu xizmatni boshqarish admin tomonidan o'chirilgan" };
  const name = monitor.pm2Of(s);
  if (!name) return { error: "Bu xizmat hali serverga ulanmagan. Admin bilan bog'laning." };
  const others = monitor.servicesWithMonitor().filter(x => x.pm2 === name && x.client_id !== req.client.id);
  if (others.length) return { error: "Bu xizmatni faqat admin boshqara oladi" };
  if (name === monitor.SELF_NAME) return { error: "Bu xizmatni faqat admin boshqara oladi" };
  const { procs, error } = await monitor.listProcs();
  return { s, name, proc: procs.find(p => p.name === name) || null, pm2Error: error };
}

router.get('/:id(\\d+)', async (req, res, next) => {
  try {
    const t = await load(req);
    if (t.error) { req.flash('error', t.error); return res.redirect('/'); }
    const lines = Math.min(500, Math.max(20, parseInt(req.query.lines, 10) || 100));
    const l = t.proc ? await monitor.logs(t.name, lines) : null;
    const wait = Math.max(0, RESTART_GAP - (Date.now() - (lastRestart.get(t.s.id) || 0)));
    res.render('client/manage', {
      title: t.s.name, s: t.s, proc: t.proc, l, lines, waitSec: Math.ceil(wait / 1000),
      fmtBytes: core.fmtBytes, fmtDuration: core.fmtDuration,
    });
  } catch (e) { next(e); }
});

router.post('/:id(\\d+)/restart', async (req, res) => {
  const back = `/xizmat/${req.params.id}`;
  const t = await load(req);
  if (t.error) { req.flash('error', t.error); return res.redirect('/'); }
  if (t.s.status !== 'active') { req.flash('error', "Xizmat to'lov qilinmagani uchun to'xtatilgan. Avval to'lov qiling."); return res.redirect(back); }
  if (!t.proc) { req.flash('error', "Jarayon serverda topilmadi. Admin bilan bog'laning."); return res.redirect(back); }
  const since = Date.now() - (lastRestart.get(t.s.id) || 0);
  if (since < RESTART_GAP) { req.flash('error', `Biroz kuting: ${Math.ceil((RESTART_GAP - since) / 1000)} soniyadan keyin qayta urinish mumkin`); return res.redirect(back); }
  lastRestart.set(t.s.id, Date.now());
  const r = await monitor.action(t.name, core.isAlive(t.proc.status) ? 'restart' : 'start');
  tg.sendAdmin(`👤 Mijoz <b>${esc(req.client.name)}</b> (${esc(fmtPhone(req.client.phone))}) <b>${esc(t.s.name)}</b> ni qayta ishga tushirdi` + (r.ok ? ' ✅' : `\n⚠️ Xato: ${esc(r.error || '')}`));
  if (r.ok) await new Promise(ok => setTimeout(ok, 1500));
  req.flash(r.ok ? 'success' : 'error', r.ok ? 'Qayta ishga tushirildi' : "Qayta ishga tushirib bo'lmadi. Admin xabardor qilindi.");
  res.redirect(back);
});

module.exports = router;
