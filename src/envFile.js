// Bot/sayt .env faylini o'qish va xavfsiz yozish (admin paneldan tahrirlash uchun).
// Izohlar, bo'sh qatorlar va tartib saqlanadi; faqat o'zgargan qiymatlar yangilanadi.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const KEY_RE = /^[A-Za-z_][A-Za-z0-9_.]*$/;
// Bu so'zlar bo'lgan kalitlarning qiymati brauzerga yuborilmaydi (yashirin ko'rsatiladi)
const SECRET_RE = /TOKEN|SECRET|PASS|PWD|KEY|PRIVATE|AUTH|CREDENTIAL|SALT|DSN|DATABASE_URL|MONGO|REDIS_URL|COOKIE|SESSION/i;

function isSecret(key) { return SECRET_RE.test(key); }

// Qatorlar ro'yxati: { type: 'kv', key, value, export } yoki { type: 'raw', text }
function parse(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.map(line => {
    const m = line.match(/^\s*(export\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*=\s?(.*)$/);
    if (!m) return { type: 'raw', text: line };
    let v = m[3];
    let quote = '';
    const q = v.match(/^(["'`])([\s\S]*?)\1\s*(#.*)?$/);
    if (q) {
      quote = q[1];
      v = q[2];
      if (quote === '"') v = v.replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    } else {
      v = v.replace(/\s+#.*$/, '').trim(); // qo'shtirnoqsiz qiymatda " #" dan keyingisi izoh
    }
    return { type: 'kv', key: m[2], value: v, export: !!m[1], quote, original: line };
  });
}

function formatValue(v) {
  v = String(v ?? '');
  if (v === '') return '';
  if (/^[A-Za-z0-9_\-.:/@+,=~%^*?!]+$/.test(v)) return v; // xavfsiz belgilar — qo'shtirnoqsiz
  return '"' + v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r') + '"';
}

// changes: { set: {KEY: value}, remove: [KEY] } — qolgan qatorlar o'z holicha qoladi
function apply(entries, changes) {
  const set = { ...(changes.set || {}) };
  const remove = new Set(changes.remove || []);
  const out = [];
  for (const e of entries) {
    if (e.type !== 'kv') { out.push(e.text); continue; }
    if (remove.has(e.key)) continue;
    if (Object.prototype.hasOwnProperty.call(set, e.key)) {
      out.push(set[e.key] === e.value ? e.original : `${e.export ? 'export ' : ''}${e.key}=${formatValue(set[e.key])}`);
      delete set[e.key];
    } else out.push(e.original);
  }
  for (const [k, v] of Object.entries(set)) out.push(`${k}=${formatValue(v)}`);
  return out.join('\n') + '\n';
}

function hash(text) { return crypto.createHash('sha256').update(String(text)).digest('hex').slice(0, 16); }

// Jarayon papkasidagi .env (pm2 cwd). Symlink bo'lsa — asl fayl.
function envPath(cwd) {
  if (!cwd || !path.isAbsolute(cwd)) return null;
  const p = path.join(cwd, '.env');
  try { return fs.realpathSync(p); } catch { return p; }
}

function read(file) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    return { exists: true, text, hash: hash(text), entries: parse(text) };
  } catch (e) {
    if (e.code === 'ENOENT') return { exists: false, text: '', hash: hash(''), entries: [] };
    throw e;
  }
}

// Atomar yozish: vaqtinchalik fayl -> rename. Eski nusxa .env.bak ga saqlanadi.
// Egasi va ruxsatlari saqlanadi (panel root bo'lsa ham bot foydalanuvchisi o'qiy olsin).
function write(file, text) {
  let st = null;
  try { st = fs.statSync(file); } catch {}
  if (st) fs.copyFileSync(file, file + '.bak');
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, text, { mode: st ? st.mode & 0o777 : 0o600 });
  if (st && process.getuid && process.getuid() === 0) { try { fs.chownSync(tmp, st.uid, st.gid); } catch {} }
  fs.renameSync(tmp, file);
}

// Ko'rsatish uchun: maxfiy qiymat o'rniga faqat uzunligi va oxirgi 2 belgisi
function mask(v) {
  v = String(v || '');
  if (!v) return '';
  return '•'.repeat(Math.min(12, Math.max(6, v.length - 2))) + (v.length > 8 ? v.slice(-2) : '');
}

module.exports = { parse, apply, formatValue, isSecret, mask, read, write, envPath, hash, KEY_RE };
