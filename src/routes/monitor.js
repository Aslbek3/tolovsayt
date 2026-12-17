// Admin panel: /admin/monitor — server monitoringi (admin router ichida, ya'ni faqat kirgan admin uchun)
const express = require('express');
const { db } = require('../db');
const monitor = require('../monitor');
const core = require('../monitorCore');
const envFile = require('../envFile');
const tg = require('../telegram');
const { esc } = require('../utils');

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
  db.prepare('UPDATE services SET pm2_name = ?, check_url = ?, client_control = ? WHERE id = ?').run(pm2Name, url, req.body.client_control === '1' ? 1 : 0, req.params.id);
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

// ---------- Bot/sayt .env faylini tahrirlash ----------
// Fayl jarayonning pm2 papkasidan (cwd) olinadi. Maxfiy kalitlarning qiymati brauzerga
// yuborilmaydi: bo'sh qoldirilsa eski qiymat saqlanadi.
const OWN_ENV = new Set([envFile.envPath(require('path').join(__dirname, '..', '..')), envFile.envPath(process.cwd())].filter(Boolean));
async function envTarget(name) {
  const procs = (await monitor.listProcs(0)).procs;
  const proc = procs.find(p => p.name === name);
  if (!proc) return { error: 'Jarayon topilmadi' };
  if (name === monitor.SELF_NAME) return { error: "Panelning o'z .env faylini bu yerdan o'zgartirib bo'lmaydi (serverda tahrirlang)" };
  const file = envFile.envPath(proc.cwd);
  if (!file) return { error: "Jarayon papkasi noma'lum" };
  // Boshqa nom bilan bo'lsa ham panelning o'z papkasidagi .env himoyalangan (ALLOW_SHELL_CMDS va h.k.)
  if (OWN_ENV.has(file)) return { error: "Panelning o'z .env faylini bu yerdan o'zgartirib bo'lmaydi (serverda tahrirlang)" };
  return { proc, file };
}

router.get('/p/:name/env', async (req, res, next) => {
  try {
    const t = await envTarget(req.params.name);
    if (t.error) { req.flash('error', t.error); return res.redirect('/admin/monitor'); }
    const f = envFile.read(t.file);
    const seen = new Map();
    for (const e of f.entries) if (e.type === 'kv') seen.set(e.key, e.value);
    const rows = [...seen].map(([key, value]) => envFile.isSecret(key)
      ? { key, secret: true, masked: envFile.mask(value), empty: !value }
      : { key, secret: false, value });
    const services = monitor.servicesWithMonitor().filter(s => s.pm2 === t.proc.name);
    res.render('admin/monitor_env', { title: `${t.proc.name} — .env`, proc: t.proc, file: t.file, exists: f.exists, hash: f.hash, rows, services });
  } catch (e) { next(e); }
});

router.post('/p/:name/env', async (req, res) => {
  const self = `/admin/monitor/p/${encodeURIComponent(req.params.name)}/env`;
  try {
    const t = await envTarget(req.params.name);
    if (t.error) { req.flash('error', t.error); return res.redirect('/admin/monitor'); }
    const f = envFile.read(t.file);
    if (f.hash !== req.body.hash) { req.flash('error', "Fayl shu orada boshqa joyda o'zgargan. Sahifani yangilab, qayta kiriting."); return res.redirect(self); }

    const current = new Map(f.entries.filter(e => e.type === 'kv').map(e => [e.key, e.value]));
    const set = {}, remove = [];
    for (const [field, raw] of Object.entries(req.body)) {
      const val = String(Array.isArray(raw) ? raw[0] : raw);
      if (field.startsWith('del:')) { const k = field.slice(4); if (current.has(k)) remove.push(k); continue; }
      if (!field.startsWith('val:')) continue;
      const k = field.slice(4);
      if (!current.has(k)) continue;
      if (envFile.isSecret(k) && val === '') continue; // yashirin qiymat: bo'sh = o'zgarmaydi
      if (val !== current.get(k)) set[k] = val;
    }
    const nk = [].concat(req.body.nk || []), nv = [].concat(req.body.nv || []);
    for (let i = 0; i < nk.length; i++) {
      const k = String(nk[i] || '').trim();
      if (!k) continue;
      if (!envFile.KEY_RE.test(k)) { req.flash('error', `Kalit nomi noto'g'ri: ${k}. Faqat lotin harflari, raqam va _`); return res.redirect(self); }
      set[k] = String(nv[i] ?? '');
    }
    const changed = [...Object.keys(set), ...remove.map(k => '−' + k)];
    if (!changed.length) { req.flash('success', "O'zgarish yo'q"); return res.redirect(self); }

    envFile.write(t.file, envFile.apply(f.entries, { set, remove }));
    let msg = `.env saqlandi (${changed.join(', ')})`;
    if (req.body.restart === '1') {
      const r = await monitor.action(t.proc.name, t.proc.status === 'online' ? 'restart' : 'start');
      msg += r.ok ? ' va bot qayta ishga tushirildi' : `. ⚠️ Restart xatosi: ${r.error}`;
    }
    // Kim nima qilgani hamma adminlarga ko'rinsin — faqat kalit nomlari, qiymatlar emas
    tg.sendAdmin(`🔑 <b>${esc(t.proc.name)}</b> .env o'zgartirildi: ${esc(changed.join(', '))}` + (req.body.restart === '1' ? ' (restart)' : ''));
    req.flash('success', msg);
    res.redirect(self);
  } catch (e) {
    req.flash('error', 'Saqlab bo\'lmadi: ' + (e.code === 'EACCES' ? "faylga yozish ruxsati yo'q" : e.message));
    res.redirect(self);
  }
});

router.post('/p/:name/:act(restart|stop|start)', async (req, res) => {
  const r = await monitor.action(req.params.name, req.params.act);
  const label = { restart: 'qayta ishga tushirildi', stop: "to'xtatildi", start: 'yoqildi' }[req.params.act];
  req.flash(r.ok ? 'success' : 'error', r.ok ? `${req.params.name} ${label}` : `Xato: ${r.error}`);
  res.redirect(back(req, '/admin/monitor'));
});

module.exports = router;
