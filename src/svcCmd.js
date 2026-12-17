// Xizmatni to'xtatish/yoqish buyruqlari (services.stop_cmd / start_cmd).
//
// Xavfsizlik: ilgari bu maydonlar erkin matn bo'lib, bash orqali bajarilardi — admin
// paneliga kirib olgan odam serverda istalgan buyruqni ishga tushira olardi. Endi faqat
// andoza qabul qilinadi:
//   pm2 stop <nom> | pm2 start <nom> | pm2 restart <nom> | pm2 reload <nom>
// va u shell'siz (execFile), faqat pm2 ro'yxatida BOR jarayon uchun bajariladi
// (aks holda `pm2 start fayl.js` istalgan faylni ishga tushirgan bo'lardi).
//
// Boshqa Linux userlardagi botlar uchun root yozgan tor yordamchi dastur (sudoers'da
// faqat shu fayl ruxsat etilgan), masalan:
//   sudo /usr/local/bin/vps-suspend stop poster-05
// Dastur yo'li ruxsat ro'yxatida bo'lishi kerak (SVC_CMD_BINS, standart: /usr/local/bin/vps-suspend),
// argumentlar faqat oddiy so'zlar; `sudo -n <yo'l> arg...` ko'rinishida shell'siz bajariladi.
//
// Eski erkin buyruqlar kerak bo'lsa — faqat serverdagi .env orqali: ALLOW_SHELL_CMDS=1
// (panelning o'z .env faylini paneldan o'zgartirib bo'lmaydi).
const { exec, execFile } = require('child_process');

const ACTS = ['stop', 'start', 'restart', 'reload'];
// Jarayon nomi: harf/raqam bilan boshlanadi; '-' bilan boshlanmaydi (pm2 bayrog'i bo'lib qolmasin), '/' yo'q
const NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_.@:+ -]{0,99}$/;
const CMD_RE = /^pm2\s+(stop|start|restart|reload)\s+(?:"([^"]*)"|'([^']*)'|(\S+))$/;

const SAFE_ARG = /^[A-Za-z0-9_][A-Za-z0-9_.@:+=-]{0,99}$/;
function allowedBins() {
  return String(process.env.SVC_CMD_BINS || '/usr/local/bin/vps-suspend').split(',').map(x => x.trim()).filter(x => x.startsWith('/'));
}
// "sudo [-n] /usr/local/bin/vps-suspend stop nom" -> { bin, args, sudo }
function parseHelper(c) {
  const parts = c.split(/\s+/);
  let sudo = false;
  if (parts[0] === 'sudo') { sudo = true; parts.shift(); if (parts[0] === '-n') parts.shift(); }
  const bin = parts.shift();
  if (!bin || !allowedBins().includes(bin)) return null;
  if (parts.length < 1 || parts.length > 4 || !parts.every(a => SAFE_ARG.test(a))) return null;
  return { bin, args: parts, sudo };
}

function shellAllowed() { return process.env.ALLOW_SHELL_CMDS === '1'; }

// null — bo'sh; { act, name } — andozaga mos; { error } — mos emas
function parse(cmd) {
  const c = String(cmd ?? '').trim();
  if (!c) return null;
  const m = c.match(CMD_RE);
  if (!m) {
    const h = parseHelper(c);
    if (h) return { helper: h };
    return { error: "Faqat shu ko'rinishdagi buyruq qabul qilinadi: pm2 stop NOM, pm2 start NOM yoki sudo /usr/local/bin/vps-suspend ..." };
  }
  const name = (m[2] ?? m[3] ?? m[4]).trim();
  if (!NAME_RE.test(name) || /^all$/i.test(name)) return { error: `Jarayon nomi noto'g'ri: ${name}` };
  return { act: m[1], name };
}

// Admin formasi uchun: xato matni yoki null
function validate(cmd) {
  const p = parse(cmd);
  if (!p || !p.error || shellAllowed()) return null;
  return p.error;
}

function runShell(cmd) {
  return new Promise(resolve => {
    exec(cmd, { timeout: 60000, shell: '/bin/bash' }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: ((stdout || '') + (stderr || '') + (err ? `\n${err.message}` : '')).slice(-2000) });
    });
  });
}

function runHelper({ bin, args, sudo }) {
  const file = sudo ? 'sudo' : bin;
  const argv = sudo ? ['-n', bin, ...args] : args;
  return new Promise(resolve => {
    execFile(file, argv, { timeout: 60000 }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: (`$ ${[file, ...argv].join(' ')}\n` + (stdout || '') + (stderr || '') + (err ? `\n${err.message}` : '')).slice(-2000) });
    });
  });
}

// Buyruqni bajarish: { ok, out }
async function run(cmd) {
  const p = parse(cmd);
  if (!p) return { ok: true, out: "(buyruq yo'q)" };
  if (p.error) {
    if (shellAllowed()) return runShell(String(cmd).trim());
    return { ok: false, out: `Buyruq bajarilmadi: ${p.error}.\nXizmat sahifasida buyruqni to'g'rilang.` };
  }
  if (p.helper) return runHelper(p.helper);
  const monitor = require('./monitor'); // kechiktirilgan: monitor -> telegram -> ... aylana bog'liqlik bo'lmasin
  const act = p.act === 'reload' ? 'restart' : p.act;
  const r = await monitor.action(p.name, act);
  return { ok: r.ok, out: `$ pm2 ${act} ${p.name}\n` + (r.ok ? (r.out || 'ok') : (r.error || 'xato')) };
}

module.exports = { parse, validate, run, shellAllowed, ACTS, NAME_RE };
