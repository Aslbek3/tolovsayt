// Server monitoringining "toza" qismi: tashqi bog'liqliksiz (baza, pm2, Telegram yo'q),
// shuning uchun testlarda to'g'ridan-to'g'ri tekshiriladi. Asosiy ulanish — src/monitor.js.

// Xizmatning to'xtatish/yoqish buyrug'idan pm2 jarayon nomini ajratib olish:
// "pm2 stop shop_bot" -> "shop_bot", "cd x && pm2 restart 'my bot'" -> "my bot"
function pm2NameFromCmd(cmd) {
  const m = String(cmd || '').match(/\bpm2\s+(?:stop|start|restart|reload|delete)\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/);
  if (!m) return null;
  const name = m[1] || m[2] || m[3];
  return /^(all|--)/.test(name) ? null : name;
}

const STATUS_RANK = { errored: 0, stopped: 1, stopping: 2, launching: 3, 'one-launch-status': 4, online: 5 };

// `pm2 jlist` natijasini qisqa ko'rinishga keltiradi. Muhim: pm2_env ichida jarayonning
// .env qiymatlari (tokenlar, parollar) bor — ular hech qachon tashqariga chiqmasligi kerak,
// shuning uchun faqat kerakli maydonlar olinadi. Cluster rejimidagi bir nechta nusxa
// (bir xil nom) bitta qatorga yig'iladi: CPU/xotira yig'indisi, holat — eng yomoni.
function normalizeList(list, now = Date.now()) {
  const byName = new Map();
  for (const p of Array.isArray(list) ? list : []) {
    const env = p.pm2_env || {};
    const name = String(p.name ?? env.name ?? '');
    if (!name) continue;
    const status = String(env.status || 'unknown');
    const one = {
      name,
      ids: [p.pm_id],
      pids: p.pid ? [p.pid] : [],
      status,
      cpu: Number(p.monit?.cpu) || 0,
      memory: Number(p.monit?.memory) || 0,
      uptime: status === 'online' && env.pm_uptime ? Math.max(0, now - env.pm_uptime) : 0,
      restarts: Number(env.restart_time) || 0,
      unstable: Number(env.unstable_restarts) || 0,
      mode: env.exec_mode === 'cluster_mode' ? 'cluster' : 'fork',
      version: env.version && env.version !== 'N/A' ? String(env.version) : '',
      cwd: env.pm_cwd || '',
      outLog: env.pm_out_log_path || '',
      errLog: env.pm_err_log_path || '',
    };
    const cur = byName.get(name);
    if (!cur) { byName.set(name, one); continue; }
    cur.ids.push(...one.ids);
    cur.pids.push(...one.pids);
    cur.cpu += one.cpu;
    cur.memory += one.memory;
    cur.restarts += one.restarts;
    cur.unstable += one.unstable;
    cur.uptime = Math.min(cur.uptime || one.uptime, one.uptime || cur.uptime);
    if ((STATUS_RANK[one.status] ?? 9) < (STATUS_RANK[cur.status] ?? 9)) cur.status = one.status;
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const isDown = s => s === 'stopped' || s === 'errored' || s === 'missing';
// pm2 yiqilgan jarayonni qayta yoqish oldidan "waiting restart" holatida ushlab turadi
const isAlive = s => s === 'online' || s === 'waiting restart' || s === 'launching';

// Bir tekshiruv natijasini oldingi holat bilan solishtirib, Telegramga yuboriladigan
// hodisalarni qaytaradi. Har bir muammo haqida BIR marta xabar beriladi va tuzalganda
// yana bir marta ("ishlayapti") — har daqiqada takrorlanmaydi.
//
// prev    — oldingi holat { [nom]: {...} } (bazada saqlanadi, restartdan keyin ham saqlanadi)
// procs   — normalizeList() natijasi
// opt.quiet   — Set: xabar berilmaydigan nomlar (to'lov uchun to'xtatilgan xizmatlar, e'tiborsiz ro'yxat)
// opt.memMb   — xotira chegarasi (MB), 0 = o'chiq
// opt.cpuPct  — CPU chegarasi (%), 0 = o'chiq; ketma-ket opt.cpuPolls marta oshsa xabar
function evaluate(prev, procs, opt = {}) {
  const now = opt.now ?? Date.now();
  const quiet = opt.quiet || new Set();
  const memMb = Number(opt.memMb) || 0;
  const cpuPct = Number(opt.cpuPct) || 0;
  const cpuPolls = opt.cpuPolls || 3;
  const restartCooldown = opt.restartCooldownMs ?? 10 * 60 * 1000;
  const state = {};
  const events = [];
  const seen = new Set();

  for (const p of procs) {
    seen.add(p.name);
    const o = prev[p.name] || null;
    const s = {
      status: p.status,
      restarts: p.restarts,
      downAlerted: !!o?.downAlerted,
      manual: !!o?.manual,
      skipRestart: !!o?.skipRestart,
      lastRestartAlert: o?.lastRestartAlert || 0,
      memAlerted: !!o?.memAlerted,
      cpuHigh: 0,
      cpuAlerted: !!o?.cpuAlerted,
    };
    const silent = quiet.has(p.name) || s.manual;

    // pm2 yiqilgan jarayonni o'zi qayta yoqadi — holat "online" (yoki "waiting restart")
    // bo'lib qoladi, lekin restart soni oshadi. Shuni ushlaymiz (panel restarti bundan mustasno).
    if (o && isAlive(o.status) && isAlive(p.status) && p.restarts > o.restarts && !s.skipRestart && !silent && now - s.lastRestartAlert >= restartCooldown) {
      events.push({ type: 'restart', name: p.name, count: p.restarts - o.restarts, total: p.restarts });
      s.lastRestartAlert = now;
    }

    if (p.status === 'online') {
      if (s.downAlerted) events.push({ type: 'up', name: p.name });
      s.downAlerted = false;
      s.manual = false;
      s.skipRestart = false;

      if (memMb > 0) {
        const mb = p.memory / 1048576;
        if (mb >= memMb && !s.memAlerted && !silent) { events.push({ type: 'mem', name: p.name, mb: Math.round(mb), limit: memMb }); s.memAlerted = true; }
        else if (mb < memMb * 0.9) s.memAlerted = false;
      } else s.memAlerted = false;

      if (cpuPct > 0 && p.cpu >= cpuPct) {
        s.cpuHigh = (o?.cpuHigh || 0) + 1;
        if (s.cpuHigh >= cpuPolls && !s.cpuAlerted && !silent) { events.push({ type: 'cpu', name: p.name, cpu: p.cpu, limit: cpuPct }); s.cpuAlerted = true; }
      } else s.cpuAlerted = false;
    } else if (isDown(p.status)) {
      if (!s.downAlerted && !silent) {
        events.push({ type: 'down', name: p.name, status: p.status });
        s.downAlerted = true;
      }
      s.memAlerted = false;
      s.cpuAlerted = false;
    }
    // launching / stopping — o'tkinchi holat, hech narsa o'zgarmaydi
    state[p.name] = s;
  }

  // pm2 ro'yxatidan butunlay yo'qolgan jarayonlar (pm2 delete yoki server qayta yonib, saqlanmagan)
  for (const [name, o] of Object.entries(prev)) {
    if (seen.has(name)) continue;
    const s = { ...o, status: 'missing', missingSince: o.missingSince || now };
    if (now - s.missingSince > 7 * 86400000) continue; // bir haftadan keyin unutamiz
    if (!s.downAlerted && !s.manual && !quiet.has(name)) {
      events.push({ type: 'down', name, status: 'missing' });
      s.downAlerted = true;
    }
    state[name] = s;
  }
  return { state, events };
}

// Sayt manzili (HTTP) tekshiruvi: ketma-ket `failsToAlert` marta xato bo'lsa — xabar,
// keyin tiklansa — yana bir xabar. Bir martalik uzilish (tarmoq) uchun bezovta qilmaydi.
function evaluateHttp(prev, results, opt = {}) {
  const failsToAlert = opt.failsToAlert || 2;
  const quiet = opt.quiet || new Set();
  const state = {};
  const events = [];
  for (const r of results) {
    const o = prev[r.key] || {};
    const s = { fails: r.ok ? 0 : (o.fails || 0) + 1, downAlerted: !!o.downAlerted };
    if (r.ok && s.downAlerted) { events.push({ type: 'http_up', key: r.key, label: r.label, url: r.url }); s.downAlerted = false; }
    if (!r.ok && s.fails >= failsToAlert && !s.downAlerted && !quiet.has(r.key)) {
      events.push({ type: 'http_down', key: r.key, label: r.label, url: r.url, error: r.error });
      s.downAlerted = true;
    }
    state[r.key] = s;
  }
  return { state, events };
}

// Disk to'lib qolishi haqida: chegaradan oshsa bir marta, 5% pastga tushgach qayta "qurollanadi"
function evaluateDisk(prev, usedPct, limitPct) {
  const o = prev || {};
  if (!limitPct || usedPct == null) return { state: { alerted: false }, events: [] };
  if (usedPct >= limitPct && !o.alerted) return { state: { alerted: true }, events: [{ type: 'disk', pct: usedPct, limit: limitPct }] };
  if (usedPct < limitPct - 5) return { state: { alerted: false }, events: [] };
  return { state: { alerted: !!o.alerted }, events: [] };
}

// Saytdagi xizmat holatini serverdagi (pm2) haqiqiy holat bilan solishtirish.
// Asosiy holat: saytda "to'xtatilgan" (suspended), lekin serverda jarayon ishlayapti
// (masalan, SSH orqali qo'lda yoqilgan). Bunday xizmat saytda "faol" deb belgilanadi.
// Tasodifiy poyga (to'xtatish buyrug'i ayni paytda bajarilayotgan bo'lsa) sabab bo'lmasligi
// uchun nomuvofiqlik ketma-ket `confirm` marta ko'rilishi kerak.
//
// services — { id, status, paid_until, pm2 } ro'yxati; procs — normalizeList() natijasi
// prev     — { [serviceId]: ketma-ket ko'rilgan soni }
// Natija:  { state, changes: [{ id, from, to, overdue }] }
function reconcile(prev, services, procs, opt = {}) {
  const confirm = opt.confirm || 2;
  const today = opt.today || new Date().toISOString().slice(0, 10);
  const byName = new Map(procs.map(p => [p.name, p]));
  const state = {};
  const changes = [];
  for (const s of services) {
    if (s.status !== 'suspended' || !s.pm2) continue;
    const p = byName.get(s.pm2);
    if (!p || p.status !== 'online') continue;
    const n = (prev?.[s.id] || 0) + 1;
    if (n >= confirm) changes.push({ id: s.id, from: 'suspended', to: 'active', overdue: !!s.paid_until && s.paid_until < today });
    else state[s.id] = n;
  }
  return { state, changes };
}

function stripAnsi(s) {
  return String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
}

function fmtBytes(n) {
  n = Number(n) || 0;
  if (n < 1024) return n + ' B';
  const u = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
  return (n >= 100 ? n.toFixed(0) : n.toFixed(1)) + ' ' + u[i];
}

function fmtDuration(ms) {
  const s = Math.floor((Number(ms) || 0) / 1000);
  if (s < 60) return s + ' s';
  const m = Math.floor(s / 60);
  if (m < 60) return m + ' daq';
  const h = Math.floor(m / 60);
  if (h < 24) return h + ' soat ' + (m % 60) + ' daq';
  const d = Math.floor(h / 24);
  return d + ' kun ' + (h % 24) + ' soat';
}

// Ruxsat etilgan manzil: faqat http(s)
function normUrl(u) {
  u = String(u || '').trim();
  if (!u) return null;
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  try {
    const x = new URL(u);
    return /^https?:$/.test(x.protocol) ? x.toString() : null;
  } catch { return null; }
}

module.exports = { pm2NameFromCmd, normalizeList, evaluate, reconcile, evaluateHttp, evaluateDisk, stripAnsi, fmtBytes, fmtDuration, normUrl, isDown, isAlive };
