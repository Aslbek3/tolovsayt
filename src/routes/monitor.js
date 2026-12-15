// Admin panel: /admin/monitor — server monitoringi (admin router ichida, ya'ni faqat kirgan admin uchun)
const express = require('express');
const { db } = require('../db');
const monitor = require('../monitor');
const core = require('../monitorCore');

const router = express.Router();
const back = (req, fallback) => req.get('Referrer') || fallback;

async function render(req, res, view) {
  const m = await monitor.snapshot();
  res.render(view, { title: 'Monitoring', m, fmtBytes: core.fmtBytes, fmtDuration: core.fmtDuration });
}

router.get('/', (req, res, next) => render(req, res, 'admin/monitor').catch(next));
// Sahifa har 10 soniyada faqat shu bo'lakni yangilaydi (public/monitor.js)
router.get('/live', (req, res, next) => render(req, res, 'admin/_monitor_live').catch(next));

// Fon tekshiruvini hoziroq ishga tushirish (xabarlar ham yuboriladi)
router.post('/check', async (req, res) => {
  const r = await monitor.poll();
  req.flash(r.error ? 'error' : 'success', r.error ? 'pm2 xatosi: ' + r.error : `Tekshirildi. Muammolar: ${r.down}`);
  res.redirect('/admin/monitor');
});

router.post('/settings', (req, res) => {
  monitor.saveOptions({
    alerts: req.body.alerts === '1',
    autoRestart: req.body.autoRestart === '1',
    notifyClients: req.body.notifyClients === '1',
    memMb: req.body.memMb, cpuPct: req.body.cpuPct, diskPct: req.body.diskPct,
    ignore: req.body.ignore,
  });
  req.flash('success', 'Monitoring sozlamalari saqlandi');
  res.redirect('/admin/monitor#sozlamalar');
});

// Xizmatni pm2 jarayoni va sayt manzili bilan bog'lash (xizmat sahifasidagi forma)
router.post('/service/:id', async (req, res) => {
  const pm2Name = String(req.body.pm2_name || '').trim().slice(0, 100) || null;
  const raw = String(req.body.check_url || '').trim();
  const url = raw ? core.normUrl(raw) : null;
  if (raw && !url) { req.flash('error', "Manzil noto'g'ri. Masalan: https://shop.uz"); return res.redirect(back(req, '/admin/services')); }
  db.prepare('UPDATE services SET pm2_name = ?, check_url = ? WHERE id = ?').run(pm2Name, url, req.params.id);
  let msg = 'Monitoring sozlandi';
  if (url) {
    const r = await monitor.checkUrl(url);
    msg += r.ok ? ` — sayt ochildi (HTTP ${r.code}, ${r.ms} ms)` : ` — ⚠️ sayt hozir ochilmadi: ${r.error}`;
  }
  req.flash('success', msg);
  res.redirect(`/admin/services/${req.params.id}`);
});

router.get('/p/:name/logs', async (req, res, next) => {
  try {
    const l = await monitor.logs(req.params.name, parseInt(req.query.lines, 10) || 150);
    if (!l) { req.flash('error', 'Jarayon topilmadi'); return res.redirect('/admin/monitor'); }
    res.render('admin/monitor_logs', { title: `${l.proc.name} — loglar`, l, fmtBytes: core.fmtBytes });
  } catch (e) { next(e); }
});

router.post('/p/:name/:act(restart|stop|start)', async (req, res) => {
  const r = await monitor.action(req.params.name, req.params.act);
  const label = { restart: 'qayta ishga tushirildi', stop: "to'xtatildi", start: 'yoqildi' }[req.params.act];
  req.flash(r.ok ? 'success' : 'error', r.ok ? `${req.params.name} ${label}` : `Xato: ${r.error}`);
  res.redirect(back(req, '/admin/monitor'));
});

module.exports = router;
