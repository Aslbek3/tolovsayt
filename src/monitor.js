// Server monitoringi: pm2 dagi har bir sayt/bot holati (ishlayaptimi, CPU, xotira, loglar),
// sayt manzillarini (HTTP) tekshirish va muammo bo'lsa adminga Telegram xabari.
//
// pm2 bilan faqat `execFile` orqali gaplashiladi (shell yo'q): jarayon nomi buyruq
// sifatida talqin qilinmaydi. Sozlash (.env, ixtiyoriy):
//   PM2_BIN=pm2              — pm2 buyrug'i (PATH da bo'lmasa to'liq yo'l)
//   MONITOR_INTERVAL=30      — pm2 holatini tekshirish oralig'i (soniya, kamida 15)
//   MONITOR_HTTP_INTERVAL=120 — sayt manzillarini (HTTP) ochib ko'rish oralig'i (soniya, kamida 60)
//   MONITOR_DISABLED=1       — fon tekshiruvini o'chirish
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');
const { db, getSetting, setSetting } = require('./db');
const tg = require('./telegram');
const { esc, today } = require('./utils');
const core = require('./monitorCore');
const svcCmd = require('./svcCmd');

// ---------- Baza: xizmatga pm2 nomi va tekshiriladigan manzil ----------
// client_control — mijoz kabinetidan o'z botini restart qilishi va loglarini ko'rishi mumkinmi
for (const [col, type] of [['pm2_name', 'TEXT'], ['check_url', 'TEXT'], ['client_control', 'INTEGER NOT NULL DEFAULT 1']]) {
  const has = db.prepare("SELECT 1 FROM pragma_table_info('services') WHERE name = ?").get(col);
  if (!has) db.exec(`ALTER TABLE services ADD COLUMN ${col} ${type}`);
}

const PM2_BIN = process.env.PM2_BIN || 'pm2';
// pm2 jlist arzon — 30 soniyada bir; saytlarni ochib ko'rish esa 2 daqiqada bir yetarli
const INTERVAL = Math.max(15, Number(process.env.MONITOR_INTERVAL) || 30) * 1000;
const HTTP_INTERVAL = Math.max(60, Number(process.env.MONITOR_HTTP_INTERVAL) || 120) * 1000;
// Bu panelning o'zi ham pm2 ostida ishlaydi — pm2 `name` env'ini o'zi qo'yadi
const SELF_NAME = process.env.pm_id !== undefined ? process.env.name || null : null;

const DEFAULTS = { monitor_alerts: '1', monitor_autorestart: '1', monitor_notify_clients: '1', monitor_mem_mb: '0', monitor_cpu: '0', monitor_disk: '90', monitor_ignore: '' };
function opt(key) {
  const v = getSetting(key);
  return v === undefined || v === null ? DEFAULTS[key] : v;
}
function getOptions() {
  return {
    alerts: opt('monitor_alerts') === '1',
    autoRestart: opt('monitor_autorestart') === '1',
    notifyClients: opt('monitor_notify_clients') === '1',
    memMb: Math.max(0, parseInt(opt('monitor_mem_mb'), 10) || 0),
    cpuPct: Math.max(0, parseInt(opt('monitor_cpu'), 10) || 0),
    diskPct: Math.max(0, parseInt(opt('monitor_disk'), 10) || 0),
    ignore: String(opt('monitor_ignore') || '').split(',').map(s => s.trim()).filter(Boolean),
  };
}
function saveOptions(b) {
  setSetting('monitor_alerts', b.alerts ? '1' : '0');
  setSetting('monitor_autorestart', b.autoRestart ? '1' : '0');
  setSetting('monitor_notify_clients', b.notifyClients ? '1' : '0');
  setSetting('monitor_mem_mb', String(Math.min(65536, Math.max(0, parseInt(b.memMb, 10) || 0))));
  setSetting('monitor_cpu', String(Math.min(1000, Math.max(0, parseInt(b.cpuPct, 10) || 0))));
  setSetting('monitor_disk', String(Math.min(100, Math.max(0, parseInt(b.diskPct, 10) || 0))));
  setSetting('monitor_ignore', String(b.ignore || '').split(/[,\n]/).map(s => s.trim()).filter(Boolean).join(','));
}

// ---------- pm2 ----------
function pm2(args, timeout = 15000) {
  return new Promise(resolve => {
    execFile(PM2_BIN, args, { timeout, maxBuffer: 32 * 1024 * 1024, env: process.env }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: stdout || '', stderr: stderr || '', error: err ? (err.code === 'ENOENT' ? `"${PM2_BIN}" topilmadi` : (stderr || err.message).trim().slice(-500)) : null });
    });
  });
}

let cache = { at: 0, procs: [], error: null };
let inflight = null;
async function listProcs(maxAgeMs = 5000) {
  if (Date.now() - cache.at < maxAgeMs) return cache;
  if (inflight) return inflight;
  inflight = (async () => {
    const r = await pm2(['jlist']);
    let procs = [], error = r.error;
    if (r.ok) {
      // Ba'zi pm2 versiyalari JSON oldidan ogohlantirish chiqaradi — birinchi '[' dan boshlaymiz
      const i = r.stdout.indexOf('[');
      try { procs = core.normalizeList(JSON.parse(i >= 0 ? r.stdout.slice(i) : r.stdout)); }
      catch { error = "pm2 javobini o'qib bo'lmadi"; }
    }
    cache = { at: Date.now(), procs, error };
    return cache;
  })().finally(() => { inflight = null; });
  return inflight;
}

async function findProc(name) {
  const { procs } = await listProcs(0);
  return procs.find(p => p.name === name) || null;
}

// Panel tugmalari: restart / stop / start. Faqat pm2 ro'yxatida bor nom qabul qilinadi.
async function action(name, act) {
  if (!['restart', 'stop', 'start'].includes(act)) return { ok: false, error: "Noma'lum amal" };
  const p = await findProc(name);
  if (!p) return { ok: false, error: 'Jarayon topilmadi' };
  if (name === SELF_NAME && act === 'stop') return { ok: false, error: "Panelning o'zini to'xtatib bo'lmaydi" };
  // Panel orqali qilingan amal "kutilmagan" deb xabar berilmasin
  const st = loadState();
  st.procs[name] = { ...(st.procs[name] || {}), manual: act === 'stop', skipRestart: act !== 'stop' };
  saveState(st);
  if (name === SELF_NAME) {
    // O'zini restart qilsa javob yuborilmay qoladi — shuning uchun biroz kechiktiramiz
    setTimeout(() => pm2([act, name]), 800);
    return { ok: true, out: 'Panel qayta ishga tushmoqda…' };
  }
  const r = await pm2([act, name], 30000);
  cache.at = 0;
  return { ok: r.ok, error: r.error, out: core.stripAnsi(r.stdout).slice(-1500) };
}

// ---------- Loglar: pm2 log fayllarining oxirgi qatorlari ----------
function tailFile(file, lines) {
  try {
    if (!file || !fs.statSync(file).isFile()) return { text: '', error: file ? null : "Log fayli yo'q" };
    const size = fs.statSync(file).size;
    const len = Math.min(size, Math.max(64 * 1024, lines * 400));
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(file, 'r');
    try { fs.readSync(fd, buf, 0, len, size - len); } finally { fs.closeSync(fd); }
    let arr = core.stripAnsi(buf.toString('utf8')).split('\n');
    if (len < size) arr = arr.slice(1); // birinchi qator chala bo'lishi mumkin
    while (arr.length && arr[arr.length - 1] === '') arr.pop();
    return { text: arr.slice(-lines).join('\n'), size };
  } catch (e) {
    return { text: '', error: e.code === 'ENOENT' ? 'Log fayli topilmadi' : e.message };
  }
}
async function logs(name, lines = 150) {
  const p = await findProc(name);
  if (!p) return null;
  lines = Math.min(2000, Math.max(10, lines | 0));
  return { proc: p, out: tailFile(p.outLog, lines), err: tailFile(p.errLog, lines), lines };
}

// ---------- Server (OS) ko'rsatkichlari ----------
let lastCpu = null;
function cpuSample() {
  let idle = 0, total = 0;
  for (const c of os.cpus()) { for (const v of Object.values(c.times)) total += v; idle += c.times.idle; }
  return { idle, total };
}
function sysInfo() {
  const cur = cpuSample();
  let cpuPct = null;
  if (lastCpu && cur.total > lastCpu.total) cpuPct = Math.round(100 * (1 - (cur.idle - lastCpu.idle) / (cur.total - lastCpu.total)));
  if (!lastCpu || cur.total - lastCpu.total > 0) lastCpu = cur;
  const total = os.totalmem();
  let avail = os.freemem();
  try { // Linux: kesh ham "bo'sh" hisoblanadi (MemAvailable) — free'dagi "available" bilan bir xil
    const m = fs.readFileSync('/proc/meminfo', 'utf8').match(/MemAvailable:\s+(\d+)/);
    if (m) avail = Number(m[1]) * 1024;
  } catch {}
  let disk = null;
  try {
    const s = fs.statfsSync('/');
    const size = s.blocks * s.bsize, free = s.bavail * s.bsize;
    disk = { size, used: size - free, pct: size ? Math.round(100 * (size - free) / size) : 0 };
  } catch {}
  return {
    host: os.hostname(), cores: os.cpus().length, load: os.loadavg().map(x => x.toFixed(2)),
    cpuPct, mem: { total, used: total - avail, pct: Math.round(100 * (total - avail) / total) },
    disk, uptime: os.uptime() * 1000,
  };
}

// ---------- Xizmatlar bilan bog'lash ----------
function servicesWithMonitor() {
  return db.prepare(`SELECT s.id, s.name, s.type, s.status, s.paid_until, s.stop_cmd, s.start_cmd, s.pm2_name, s.check_url, s.client_control, s.client_id, c.name AS client_name
    FROM services s JOIN clients c ON c.id = s.client_id ORDER BY s.name`).all()
    .map(s => ({ ...s, pm2: pm2Of(s) }));
}
// Bitta xizmatning pm2 nomi (aniq yozilgan yoki buyruqdan olingan)
function pm2Of(s) {
  return s.pm2_name || core.pm2NameFromCmd(s.stop_cmd) || core.pm2NameFromCmd(s.start_cmd) || null;
}
function linkMap(services = servicesWithMonitor()) {
  const map = {};
  for (const s of services) if (s.pm2) (map[s.pm2] = map[s.pm2] || []).push(s);
  return map;
}

// ---------- HTTP tekshiruv ----------
const httpLast = {}; // key -> {ok, code, ms, error, at}
async function checkUrl(url) {
  const t0 = Date.now();
  try {
    const r = await fetch(url, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(10000), headers: { 'User-Agent': 'tolovsayt-monitor' } });
    r.body?.cancel?.().catch(() => {});
    return { ok: r.status < 500, code: r.status, ms: Date.now() - t0, error: r.status >= 500 ? `HTTP ${r.status}` : null };
  } catch (e) {
    const msg = e.name === 'TimeoutError' ? "10 soniyada javob bermadi" : (e.cause?.code || e.message);
    return { ok: false, code: null, ms: Date.now() - t0, error: String(msg) };
  }
}

// ---------- Holat (bazada saqlanadi: panel qayta yonsa ham bir xil xabar takrorlanmaydi) ----------
function loadState() {
  try {
    const s = JSON.parse(getSetting('monitor_state') || '{}');
    return { procs: s.procs || {}, http: s.http || {}, disk: s.disk || {}, auto: s.auto || {}, clients: s.clients || {}, sync: s.sync || {} };
  } catch { return { procs: {}, http: {}, disk: {}, auto: {}, clients: {}, sync: {} }; }
}
function saveState(s) { setSetting('monitor_state', JSON.stringify(s)); }

let lastPoll = { at: 0, down: 0 };
let lastHttpAt = 0;
let running = false;

function autoLine(ev) {
  let t = '';
  if (ev.auto === 'ok') t = "\n♻️ Avtomatik qayta ishga tushirildi — <b>ishlayapti</b> ✅";
  else if (ev.auto === 'fail') t = "\n♻️ Avtomatik qayta ishga tushirish <b>yordam bermadi</b> ❌" + (ev.autoError ? ` (${esc(ev.autoError)})` : '');
  else if (ev.auto === 'restarted') t = `\n♻️ <b>${esc(ev.pm2)}</b> avtomatik qayta ishga tushirildi — sayt ochilsa alohida xabar keladi`;
  else if (ev.auto === 'limit') t = "\n♻️ Avto-restart soatiga 3 martadan oshdi — qo'lda tekshiring";
  if (ev.clientsNotified) t += `\n📨 Mijozga "texnik ishlar" xabari yuborildi`;
  return t;
}

function describe(ev, links, errTail) {
  const svc = links[ev.name]?.[0];
  const who = svc ? `\n👤 ${esc(svc.client_name)} — ${esc(svc.name)}` : '';
  const tail = errTail ? `\n<pre>${esc(errTail)}</pre>` : '';
  switch (ev.type) {
    case 'down': return ev.status === 'missing'
      ? `🔴 <b>${esc(ev.name)}</b> pm2 ro'yxatidan yo'qoldi${who}`
      : `🔴 <b>${esc(ev.name)}</b> ishlamay qoldi (${esc(ev.status)})${who}${autoLine(ev)}${tail}`;
    case 'up': return `🟢 <b>${esc(ev.name)}</b> yana ishlayapti${who}`;
    case 'restart': return `🔁 <b>${esc(ev.name)}</b> ${ev.count} marta qayta ishga tushdi (jami ${ev.total}) — ehtimol xato bilan yiqilyapti${who}${tail}`;
    case 'mem': return `🧠 <b>${esc(ev.name)}</b> xotirasi ${ev.mb} MB (chegara ${ev.limit} MB)${who}`;
    case 'cpu': return `🔥 <b>${esc(ev.name)}</b> CPU ${Math.round(ev.cpu)}% (chegara ${ev.limit}%) bir necha daqiqadan beri${who}`;
    case 'http_down': return `🌐🔴 <b>${esc(ev.label)}</b> sayti javob bermayapti\n${esc(ev.url)}\n${esc(ev.error || '')}${autoLine(ev)}`;
    case 'http_up': return `🌐🟢 <b>${esc(ev.label)}</b> sayti yana ochilyapti`;
    case 'sync': return `🔄 <b>${esc(ev.label)}</b> serverda ishlayapti, saytda esa "to'xtatilgan" edi — saytda <b>faol</b> qilindi\n👤 ${esc(ev.client)}`
      + (ev.overdue ? `\n⚠️ Muddati o'tgan (${esc(ev.paidUntil)}): kunlik tekshiruvda yana to'xtatiladi. Ishlab tursin desangiz muddatni uzaytiring.` : '');
    case 'disk': return `💾 Server diski ${ev.pct}% to'ldi (chegara ${ev.limit}%)`;
    default: return '';
  }
}

async function poll({ notify = true } = {}) {
  if (running) return lastPoll;
  running = true;
  try {
    const o = getOptions();
    const { procs, error } = await listProcs(0);
    const services = servicesWithMonitor();
    const links = linkMap(services);
    const st = loadState();
    const events = [];

    if (!error) {
      // Saytdagi holatni serverdagi bilan moslash: serverda ishlayotgan, saytda "to'xtatilgan" xizmatlar
      const rc = core.reconcile(st.sync, services, procs, { today: today() });
      st.sync = rc.state;
      for (const ch of rc.changes) {
        const s = services.find(x => x.id === ch.id);
        const upd = db.prepare("UPDATE services SET status = 'active', last_cmd_output = ? WHERE id = ? AND status = 'suspended'")
          .run(`[SINXRON ${new Date().toLocaleString()}]\nServerda "${s.pm2}" ishlayotgani aniqlandi — holat "faol" qilindi.`, ch.id);
        if (!upd.changes) continue;
        s.status = 'active';
        events.push({ type: 'sync', key: 'svc:' + s.id, label: s.name, client: s.client_name, overdue: ch.overdue, paidUntil: s.paid_until });
      }

      // To'lov uchun to'xtatilgan xizmatlar "tushib qolgan" hisoblanmaydi
      const quiet = new Set(o.ignore);
      for (const s of services) if (s.status === 'suspended' && s.pm2) quiet.add(s.pm2);
      const r = core.evaluate(st.procs, procs, { quiet, memMb: o.memMb, cpuPct: o.cpuPct, cpuPolls: Math.max(2, Math.ceil(180000 / INTERVAL)) });
      st.procs = r.state;
      events.push(...r.events);
    }

    // Sayt manzillari pm2 dan siyrakroq tekshiriladi (HTTP_INTERVAL)
    const doHttp = Date.now() - lastHttpAt >= HTTP_INTERVAL - 2000;
    const targets = doHttp ? services.filter(s => s.check_url) : [];
    if (doHttp) lastHttpAt = Date.now();
    const results = await Promise.all(targets.map(async s => {
      const res = await checkUrl(s.check_url);
      const key = 'svc:' + s.id;
      httpLast[key] = { ...res, at: Date.now() };
      return { key, label: s.name, url: s.check_url, ...res };
    }));
    const httpQuiet = new Set(targets.filter(s => s.status === 'suspended').map(s => 'svc:' + s.id));
    if (doHttp) {
      const h = core.evaluateHttp(st.http, results, { quiet: httpQuiet });
      st.http = h.state;
      events.push(...h.events);
    }

    const sys = sysInfo();
    const d = core.evaluateDisk(st.disk, sys.disk?.pct, o.diskPct);
    st.disk = d.state;
    events.push(...d.events);

    if (!error) await autoRestart(events, st, o, services);
    if (o.notifyClients) notifyClients(events, st, services, links);

    saveState(st);
    const suspended = new Set(services.filter(s => s.status === 'suspended' && s.pm2).map(s => s.pm2));
    lastPoll = {
      at: Date.now(), error,
      down: procs.filter(p => core.isDown(p.status) && !o.ignore.includes(p.name) && !suspended.has(p.name)).length
        + Object.values(st.http).filter(x => x.downAlerted).length,
    };

    if (notify && o.alerts && events.length) {
      const parts = [];
      for (const ev of events) {
        let tail = '';
        if (ev.type === 'down' || ev.type === 'restart') {
          const p = procs.find(x => x.name === ev.name);
          if (p) tail = tailFile(p.errLog, 8).text.slice(-700);
        }
        parts.push(describe(ev, links, tail));
      }
      const link = process.env.SITE_URL ? `\n\n📊 ${process.env.SITE_URL.replace(/\/$/, '')}/admin/monitor` : '';
      // Telegram xabari 4096 belgidan oshmasin
      let text = '';
      for (const part of parts) {
        if ((text + part).length > 3700) { await tg.sendAdmin(text + link); text = ''; }
        text += (text ? '\n\n' : '') + part;
      }
      // Ostiga "🔄 Restart" / "📄 Loglar" tugmalari (hali ham ishlamayotganlar uchun)
      const fresh = (await listProcs(0)).procs;
      const names = [...new Set(events.flatMap(ev =>
        ev.type === 'down' || ev.type === 'restart' ? [ev.name] : ev.type === 'http_down' && ev.pm2 ? [ev.pm2] : []))];
      const kb = require('./monitorBot').alertKeyboard(names.map(n => fresh.find(p => p.name === n)).filter(Boolean));
      if (text) await tg.sendAdmin(text + link, kb ? { reply_markup: kb } : undefined);
    }
    return lastPoll;
  } catch (e) {
    console.error('Monitoring xatosi:', e);
    return lastPoll;
  } finally {
    running = false;
  }
}

// Tushib qolgan jarayonni avtomatik qayta ishga tushirish (har biri uchun soatiga ko'pi bilan 3 marta).
// Sayt manzili ochilmasa va u pm2 jarayoniga bog'langan bo'lsa — o'sha jarayon restart qilinadi.
const AUTO_MAX = 3;
async function autoRestart(events, st, o, services) {
  const now = Date.now();
  const targets = [];
  for (const ev of events) {
    if (ev.type === 'http_down') {
      const s = services.find(x => 'svc:' + x.id === ev.key);
      if (s?.pm2 && s.status !== 'suspended') { ev.pm2 = s.pm2; targets.push([ev, s.pm2]); }
    } else if (ev.type === 'down' && ev.status !== 'missing') targets.push([ev, ev.name]);
  }
  if (!o.autoRestart || !targets.length) return;
  const tried = [];
  for (const [ev, name] of targets) {
    if (name === SELF_NAME) continue;
    const tries = (st.auto[name] || []).filter(t => now - t < 3600e3);
    if (tries.length >= AUTO_MAX) { ev.auto = 'limit'; st.auto[name] = tries; continue; }
    tries.push(now);
    st.auto[name] = tries;
    const r = await pm2(['restart', name], 30000);
    if (!r.ok) { ev.auto = 'fail'; ev.autoError = r.error; continue; }
    tried.push([ev, name]);
  }
  if (!tried.length) return;
  await new Promise(res => setTimeout(res, 5000)); // pm2 ga ishga tushishga vaqt
  const { procs } = await listProcs(0);
  for (const [ev, name] of tried) {
    const p = procs.find(x => x.name === name);
    const ok = p && p.status === 'online';
    // Sayt uchun jarayon "online" bo'lishi sayt ochilganini anglatmaydi — buni keyingi tekshiruv aytadi
    ev.auto = !ok ? 'fail' : ev.type === 'http_down' ? 'restarted' : 'ok';
    if (ok && st.procs[name]) Object.assign(st.procs[name], { status: 'online', restarts: p.restarts, downAlerted: false });
    // Sayt manzili uchun: keyingi tekshiruvda ochilsa "tiklandi" xabari keladi
  }
  for (const k of Object.keys(st.auto)) if (!st.auto[k].some(t => now - t < 3600e3)) delete st.auto[k];
}

// Mijozga "texnik ishlar" xabari: xizmati hali ham ishlamayotgan bo'lsa (avto-restart yordam
// bermagan yoki o'chiq). Tiklanganda — "yana ishlayapti". Har bir uzilish uchun bir martadan.
function notifyClients(events, st, services, links) {
  const byId = new Map(services.map(s => [s.id, s]));
  const affected = ev => ev.type === 'http_down' || ev.type === 'http_up'
    ? [byId.get(Number(String(ev.key).slice(4)))].filter(Boolean)
    : links[ev.name] || [];
  for (const ev of events) {
    // Sayt 2+ daqiqa ochilmagan — restart yordam berdimi, keyingi tekshiruv ko'rsatadi (http_up)
    const isDownEv = ev.type === 'http_down' || (ev.type === 'down' && ev.auto !== 'ok');
    const isUpEv = ev.type === 'up' || ev.type === 'http_up' || (ev.type === 'down' && ev.auto === 'ok');
    for (const s of affected(ev)) {
      const c = db.prepare('SELECT tg_chat_id FROM clients WHERE id = ?').get(s.client_id);
      if (isDownEv && s.status === 'active' && !st.clients[s.id]) {
        st.clients[s.id] = Date.now();
        if (c?.tg_chat_id) {
          tg.send(c.tg_chat_id, `🛠 <b>${esc(s.name)}</b> da texnik ishlar olib borilmoqda. Xizmat tez orada tiklanadi — noqulaylik uchun uzr so'raymiz.`);
          ev.clientsNotified = true;
        }
      } else if (isUpEv && st.clients[s.id]) {
        delete st.clients[s.id];
        if (c?.tg_chat_id) tg.send(c.tg_chat_id, `✅ <b>${esc(s.name)}</b> yana ishlayapti. Sabr uchun rahmat!`);
      }
    }
  }
  // To'lov uchun to'xtatilgan yoki o'chirilgan xizmatlar belgisi tozalanadi
  for (const id of Object.keys(st.clients)) {
    const s = byId.get(Number(id));
    if (!s || s.status !== 'active') delete st.clients[id];
  }
}

// ---------- Xavfsizlik: panel buzilsa butun server qo'lga o'tmasligi uchun ----------
// Panel root bo'lmagan foydalanuvchidan, parolsiz sudo'siz ishlashi kerak; xizmat buyruqlari
// faqat andoza bo'yicha (src/svcCmd.js). Ishga tushganda tekshiriladi va panelda ko'rsatiladi.
const security = { checked: false, root: false, sudo: null, user: '', shellAllowed: false, badCmds: [] };
function checkSecurity() {
  security.root = typeof process.getuid === 'function' && process.getuid() === 0;
  try { security.user = os.userInfo().username; } catch {}
  security.shellAllowed = svcCmd.shellAllowed();
  security.badCmds = db.prepare('SELECT id, name, stop_cmd, start_cmd FROM services ORDER BY name').all()
    .filter(s => svcCmd.parse(s.stop_cmd)?.error || svcCmd.parse(s.start_cmd)?.error)
    .map(s => ({ id: s.id, name: s.name }));
  return new Promise(resolve => {
    // -n: parol so'ramaydi. Muvaffaqiyatli bo'lsa — parolsiz sudo bor (xavfli)
    execFile('sudo', ['-n', 'true'], { timeout: 5000 }, err => { security.sudo = !err; security.checked = true; resolve(security); });
  });
}
async function warnSecurity() {
  await checkSecurity();
  const lines = [];
  if (security.root) lines.push('• Panel <b>root</b> nomidan ishlayapti — oddiy foydalanuvchiga o\'tkazing');
  if (security.sudo) lines.push(`• <b>${esc(security.user)}</b> foydalanuvchisida parolsiz <b>sudo</b> bor — panel buzilsa butun server qo'lga o'tadi`);
  if (security.badCmds.length && !security.shellAllowed) lines.push("• Andozaga mos kelmagan to'xtatish/yoqish buyruqlari endi bajarilmaydi: "
    + security.badCmds.map(s => esc(s.name)).join(', ') + '. Xizmat sahifasida <code>pm2 stop NOM</code> ko\'rinishiga keltiring.');
  if (security.shellAllowed) lines.push('• ALLOW_SHELL_CMDS=1 yoqilgan — xizmat buyruqlari bash orqali bajariladi');
  const sig = lines.join('\n');
  if (!sig) { setSetting('security_warn_sig', ''); return; }
  if (getSetting('security_warn_sig') === sig) return; // har restartda takrorlanmasin
  setSetting('security_warn_sig', sig);
  tg.sendAdmin('🛡 <b>Xavfsizlik ogohlantirishi</b>\n' + sig);
}

let timer = null;
function start() {
  if (timer || process.env.MONITOR_DISABLED === '1') return;
  sysInfo(); // CPU foizi uchun boshlang'ich o'lchov
  setTimeout(() => poll(), 15000);
  setTimeout(() => warnSecurity().catch(e => console.error('Xavfsizlik tekshiruvi:', e)), 20000);
  setTimeout(() => require('./monitorBot').registerCommands(tg.ADMIN_CHAT_IDS).catch(() => {}), 5000);
  timer = setInterval(() => poll(), INTERVAL);
}

// Sidebar'dagi belgi uchun: oxirgi tekshiruvda nechta muammo bor
function downCount() { return lastPoll.down || 0; }

async function snapshot() {
  const [{ procs, error, at }, services] = [await listProcs(), servicesWithMonitor()];
  const links = linkMap(services);
  const o = getOptions();
  return {
    at, error, self: SELF_NAME, options: o, interval: INTERVAL / 1000, httpInterval: HTTP_INTERVAL / 1000, security,
    sys: sysInfo(),
    procs: procs.map(p => ({ ...p, services: links[p.name] || [], ignored: o.ignore.includes(p.name) })),
    sites: services.filter(s => s.check_url).map(s => ({ ...s, last: httpLast['svc:' + s.id] || null })),
    unlinked: services.filter(s => !s.pm2),
    missing: services.filter(s => s.pm2 && !procs.some(p => p.name === s.pm2)),
  };
}

module.exports = { start, poll, snapshot, checkSecurity, action, logs, listProcs, getOptions, saveOptions, downCount, checkUrl, servicesWithMonitor, pm2Of, SELF_NAME };
