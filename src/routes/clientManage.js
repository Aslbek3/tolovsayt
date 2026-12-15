// Mijoz kabineti: /xizmat/:id — o'z boti/saytining holati, qayta ishga tushirish va oxirgi loglar.
// client.js dagi `auth` dan keyin ulanadi (req.client tayyor). Ruxsat qoidalari: src/clientControl.js
const express = require('express');
const ctl = require('../clientControl');
const core = require('../monitorCore');
const monitor = require('../monitor');

const router = express.Router();

router.get('/:id(\\d+)', async (req, res, next) => {
  try {
    const t = await ctl.access(req.client.id, Number(req.params.id));
    if (t.error) { req.flash('error', t.error); return res.redirect('/'); }
    const lines = Math.min(500, Math.max(20, parseInt(req.query.lines, 10) || 100));
    const l = t.proc ? await monitor.logs(t.name, lines) : null;
    res.render('client/manage', {
      title: t.s.name, s: t.s, proc: t.proc, l, lines, waitSec: ctl.waitSec(t.s.id),
      fmtBytes: core.fmtBytes, fmtDuration: core.fmtDuration,
    });
  } catch (e) { next(e); }
});

router.post('/:id(\\d+)/restart', async (req, res) => {
  const t = await ctl.access(req.client.id, Number(req.params.id));
  if (t.error) { req.flash('error', t.error); return res.redirect('/'); }
  const r = await ctl.restart(req.client, t, 'sayt kabineti');
  req.flash(r.ok ? 'success' : 'error', r.ok ? 'Qayta ishga tushirildi' : r.error);
  res.redirect(`/xizmat/${t.s.id}`);
});

module.exports = router;
