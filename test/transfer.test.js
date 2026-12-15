// Xizmatni o'tkazish testlari: node --test test/transfer.test.js (xotiradagi baza, haqiqiy baza kerak emas)
const test = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const tr = require('../src/transfer');

function setup({ autoRenew = false } = {}) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE clients (id INTEGER PRIMARY KEY, name TEXT, phone TEXT UNIQUE, password_hash TEXT, tg_chat_id TEXT);
    CREATE TABLE services (id INTEGER PRIMARY KEY, client_id INTEGER, name TEXT, type TEXT, price INTEGER, paid_until TEXT, status TEXT
      ${autoRenew ? ', auto_renew INTEGER DEFAULT 0' : ''});
    CREATE TABLE payments (id INTEGER PRIMARY KEY, client_id INTEGER, service_id INTEGER, status TEXT);
    INSERT INTO clients (id, name, phone) VALUES (1, 'Ali', '998901112233'), (2, 'Vali', '998935556677');
    INSERT INTO services (id, client_id, name, type, price, paid_until, status) VALUES (10, 1, 'shop_bot', 'bot', 50000, '2027-01-20', 'active');
  `);
  if (autoRenew) db.exec('UPDATE services SET auto_renew = 1');
  tr.ensureSchema(db);
  return db;
}

test('mavjud mijozga o\'tkaziladi va jurnalga yoziladi', () => {
  const db = setup();
  const rc = tr.findRecipient(db, '+998 93 555 66 77', 1);
  assert.ok(rc.ok);
  assert.equal(rc.to.id, 2);
  const r = tr.transfer(db, { serviceId: 10, fromClientId: 1, toClientId: 2 });
  assert.ok(r.ok);
  const s = db.prepare('SELECT client_id, paid_until FROM services WHERE id = 10').get();
  assert.equal(s.client_id, 2);
  assert.equal(s.paid_until, '2027-01-20'); // muddat saqlanadi
  const log = db.prepare('SELECT * FROM service_transfers').all();
  assert.equal(log.length, 1);
  assert.equal(log[0].from_client_id, 1);
  assert.equal(log[0].to_client_id, 2);
});

test('mavjud bo\'lmagan raqamga o\'tmaydi', () => {
  const db = setup();
  const rc = tr.findRecipient(db, '998900000000', 1);
  assert.equal(rc.ok, false);
  assert.match(rc.error, /topilmadi/);
  // Hatto to'g'ridan-to'g'ri yo'q id bilan chaqirilsa ham
  const r = tr.transfer(db, { serviceId: 10, fromClientId: 1, toClientId: 999 });
  assert.equal(r.ok, false);
  assert.equal(db.prepare('SELECT client_id FROM services WHERE id = 10').get().client_id, 1);
});

test('noto\'g\'ri yoki chala raqam, o\'ziga o\'tkazish rad etiladi', () => {
  const db = setup();
  assert.equal(tr.findRecipient(db, '', 1).ok, false);
  assert.equal(tr.findRecipient(db, '90 123', 1).ok, false);
  assert.match(tr.findRecipient(db, '901112233', 1).error, /o'zingizga/);
  assert.equal(tr.transfer(db, { serviceId: 10, fromClientId: 1, toClientId: 1 }).ok, false);
});

test('begona xizmatni o\'tkazib bo\'lmaydi', () => {
  const db = setup();
  const r = tr.transfer(db, { serviceId: 10, fromClientId: 2, toClientId: 1 });
  assert.equal(r.ok, false);
  assert.equal(db.prepare('SELECT client_id FROM services WHERE id = 10').get().client_id, 1);
});

test('tekshirilayotgan chek bo\'lsa o\'tkazilmaydi', () => {
  const db = setup();
  db.exec("INSERT INTO payments (client_id, service_id, status) VALUES (1, 10, 'pending')");
  assert.equal(tr.checkService(db, 10, 1).ok, false);
  assert.equal(tr.transfer(db, { serviceId: 10, fromClientId: 1, toClientId: 2 }).ok, false);
});

test('avto-uzaytirish yangi egasida o\'chadi', () => {
  const db = setup({ autoRenew: true });
  assert.ok(tr.transfer(db, { serviceId: 10, fromClientId: 1, toClientId: 2 }).ok);
  assert.equal(db.prepare('SELECT auto_renew FROM services WHERE id = 10').get().auto_renew, 0);
});

test('telefon yashiriladi', () => {
  assert.equal(tr.maskPhone('998901112233'), '+998 90 *** ** 33');
});
