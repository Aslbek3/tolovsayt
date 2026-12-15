const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const dataDir = path.join(__dirname, '..', 'data');
// DB_PATH — testlar uchun alohida baza fayli (standart: data/db.sqlite)
const dbPath = process.env.DB_PATH || path.join(dataDir, 'db.sqlite');
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS clients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  tg_chat_id TEXT,
  tg_link_token TEXT,
  note TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS services (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'bot',          -- bot | sayt
  price INTEGER NOT NULL DEFAULT 0,          -- oylik narx (so'm)
  paid_until TEXT NOT NULL,                  -- YYYY-MM-DD
  status TEXT NOT NULL DEFAULT 'active',     -- active | suspended
  stop_cmd TEXT,                             -- masalan: pm2 stop mybot
  start_cmd TEXT,                            -- masalan: pm2 start mybot
  last_cmd_output TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  months INTEGER NOT NULL DEFAULT 1,
  amount INTEGER NOT NULL,
  receipt_path TEXT,
  comment TEXT,
  status TEXT NOT NULL DEFAULT 'pending',    -- pending | approved | rejected
  admin_note TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  reviewed_at TEXT
);

CREATE TABLE IF NOT EXISTS reminder_log (
  service_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  for_date TEXT NOT NULL,
  PRIMARY KEY (service_id, kind, for_date)
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

-- Admin sessiyalari serverda saqlanadi: logout yoki muddat tugaganda cookie nusxasi ham ishlamay qoladi
CREATE TABLE IF NOT EXISTS admin_sessions (
  id TEXT PRIMARY KEY,
  via TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS topups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL,
  receipt_path TEXT,
  comment TEXT,
  status TEXT NOT NULL DEFAULT 'pending',    -- pending | approved | rejected
  admin_note TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  reviewed_at TEXT
);
`);

// Eski bazalarda clients.balance ustuni bo'lmasligi mumkin — xavfsiz qo'shish
const hasBalance = db.prepare("SELECT 1 FROM pragma_table_info('clients') WHERE name = 'balance'").get();
if (!hasBalance) db.exec('ALTER TABLE clients ADD COLUMN balance INTEGER NOT NULL DEFAULT 0');
// session_ver — parol almashganda mijozning boshqa qurilmalardagi sessiyalarini bekor qilish uchun
const hasSessVer = db.prepare("SELECT 1 FROM pragma_table_info('clients') WHERE name = 'session_ver'").get();
if (!hasSessVer) db.exec('ALTER TABLE clients ADD COLUMN session_ver INTEGER NOT NULL DEFAULT 0');

// Tariflar va avto-uzaytirish ustunlari (eski bazalarga xavfsiz qo'shiladi):
//   price_year   — yillik narx (0 = yillik tarif yo'q, 12 oy = price * 12)
//   renew_months — avto-uzaytirish davri: 1 (oylik) yoki 12 (yillik)
//   auto_renew   — 1 bo'lsa muddat tugaganda balansdan avtomatik yechiladi
function addColumn(table, col, def) {
  const has = db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`).get(col);
  if (!has) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}
addColumn('services', 'price_year', 'INTEGER NOT NULL DEFAULT 0');
addColumn('services', 'renew_months', 'INTEGER NOT NULL DEFAULT 1');
addColumn('services', 'auto_renew', 'INTEGER NOT NULL DEFAULT 1');
// payments.period_end — tasdiqlangan to'lovdan keyin obuna qaysi sanagacha uzaydi (tarixda ko'rsatish uchun)
addColumn('payments', 'period_end', 'TEXT');

const defaults = {
  site_name: "Server to'lovlari",
  card_number: '8600 0000 0000 0000',
  card_holder: 'Ism Familiya',
  card_bank: 'Uzcard',
  grace_days: '3',
  remind_days: '3,1',
  pay_note: "To'lovni amalga oshirgach, chek (skrinshot) rasmini yuklang. Admin tasdiqlagach muddat avtomatik uzayadi.",
  // Mijoz sahifalarida "admin bilan bog'lanish" havolasi uchun
  admin_contact: '@Coder_uzzz',
};
const insDef = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
for (const [k, v] of Object.entries(defaults)) insDef.run(k, v);
// Eski standart qiymat (admin o'zgartirmagan bo'lsa) yangi standartga — 3 va 1 kun oldin
db.prepare("UPDATE settings SET value = '3,1' WHERE key = 'remind_days' AND value = '5,3,1,0'").run();

function getSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : defaults[key];
}
function getSettings() {
  const out = { ...defaults };
  for (const r of db.prepare('SELECT key, value FROM settings').all()) out[r.key] = r.value;
  return out;
}
function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

module.exports = { db, dbPath, getSetting, getSettings, setSetting };
