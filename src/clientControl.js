// Mijozning o'z botini boshqarishi (holat, restart, loglar) — sayt kabineti (/xizmat/:id)
// va Telegram Mini App (/tg/svc/...) uchun umumiy mantiq. Faqat:
//  - shu mijozga tegishli xizmat, admin ruxsat bergan (client_control) va pm2 ga bog'langan;
//  - shu pm2 jarayoni boshqa mijozning xizmatiga ham bog'lanmagan bo'lsa (panelning o'zi ham emas);
//  - restart faqat faol (to'lov qilingan) xizmat uchun, daqiqada ko'pi bilan bir marta.
const { db } = require('./db');
const monitor = require('./monitor');
const core = require('./monitorCore');
const tg = require('./telegram');
const { esc, fmtPhone } = require('./utils');

const RESTART_GAP = 60 * 1000;
const lastRestart = new Map();

// Kartada "boshqarish" havolasini ko'rsatish kerakmi (jarayon holatini tekshirmasdan, tez)
function canManage(s) {
  return s.client_control !== 0 && !!monitor.pm2Of(s);
}

async function access(clientId, serviceId) {
  const s = db.prepare('SELECT * FROM services WHERE id = ? AND client_id = ?').get(serviceId, clientId);
  if (!s) return { error: 'Xizmat topilmadi' };
  if (s.client_control === 0) return { error: "Bu xizmatni boshqarish admin tomonidan o'chirilgan" };
  const name = monitor.pm2Of(s);
  if (!name) return { error: "Bu xizmat hali serverga ulanmagan. Admin bilan bog'laning." };
  const shared = monitor.servicesWithMonitor().some(x => x.pm2 === name && x.client_id !== clientId);
  if (shared || name === monitor.SELF_NAME) return { error: 'Bu xizmatni faqat admin boshqara oladi' };
  const { procs } = await monitor.listProcs();
  return { s, name, proc: procs.find(p => p.name === name) || null };
}

function waitSec(serviceId) {
  return Math.ceil(Math.max(0, RESTART_GAP - (Date.now() - (lastRestart.get(serviceId) || 0))) / 1000);
}

// Mijozga ko'rsatiladigan holat: faqat kerakli maydonlar (papka, log yo'llari va h.k. emas)
async function status(t, lines = 100) {
  const l = t.proc ? await monitor.logs(t.name, Math.min(500, Math.max(20, lines | 0))) : null;
  const p = t.proc;
  return {
    service: { id: t.s.id, name: t.s.name, type: t.s.type, status: t.s.status },
    proc: p ? { status: p.status, cpu: Math.round(p.cpu), memory: p.memory, uptime: p.uptime, restarts: p.restarts } : null,
    logs: l ? { out: l.out.text || '', err: l.err.text || '', lines: l.lines } : null,
    waitSec: waitSec(t.s.id),
  };
}

// { ok, error } — error mijozga ko'rsatiladi
async function restart(client, t, via = 'kabinet') {
  if (t.s.status !== 'active') return { ok: false, error: "Xizmat to'lov qilinmagani uchun to'xtatilgan. Avval to'lov qiling." };
  if (!t.proc) return { ok: false, error: "Jarayon serverda topilmadi. Admin bilan bog'laning." };
  const w = waitSec(t.s.id);
  if (w) return { ok: false, error: `Biroz kuting: ${w} soniyadan keyin qayta urinish mumkin` };
  lastRestart.set(t.s.id, Date.now());
  const r = await monitor.action(t.name, core.isAlive(t.proc.status) ? 'restart' : 'start');
  tg.sendAdmin(`👤 Mijoz <b>${esc(client.name)}</b> (${esc(fmtPhone(client.phone))}) <b>${esc(t.s.name)}</b> ni qayta ishga tushirdi (${via})` + (r.ok ? ' ✅' : `\n⚠️ Xato: ${esc(r.error || '')}`));
  if (!r.ok) return { ok: false, error: "Qayta ishga tushirib bo'lmadi. Admin xabardor qilindi." };
  await new Promise(ok => setTimeout(ok, 1500));
  return { ok: true };
}

module.exports = { canManage, access, status, restart, waitSec, RESTART_GAP };
