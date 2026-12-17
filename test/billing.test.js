// Ishga tushirish: npm test
// Har bir test fayli vaqtinchalik alohida bazada ishlaydi (DB_PATH), haqiqiy data/db.sqlite ga tegmaydi.
const os = require('os');
const fs = require('fs');
const path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tolov-test-'));
process.env.DB_PATH = path.join(tmp, 'test.sqlite');
process.env.TZ = 'Asia/Tashkent';
delete process.env.BOT_TOKEN;
const pm2 = require('./fixtures/pm2env').setup({ okbot: 'online' });

const test = require('node:test');
const assert = require('node:assert/strict');
const { db } = require('../src/db');
const billing = require('../src/billing');
const limits = require('../src/limits');
const { addMonths, today, normPhone } = require('../src/utils');

let phoneN = 900000000;
function mkClient(balance = 0) {
  return db.prepare("INSERT INTO clients (name, phone, password_hash, balance) VALUES ('Test', ?, 'x', ?)").run(String(++phoneN), balance).lastInsertRowid;
}
function mkService(clientId, { price = 100000, paid_until = today(), status = 'active', stop_cmd = null } = {}) {
  return db.prepare('INSERT INTO services (client_id, name, price, paid_until, status, stop_cmd) VALUES (?, ?, ?, ?, ?, ?)')
    .run(clientId, 'bot', price, paid_until, status, stop_cmd).lastInsertRowid;
}
const svc = id => db.prepare('SELECT * FROM services WHERE id = ?').get(id);

test.after(() => { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('addMonths oy oxirini to\'g\'ri hisoblaydi', () => {
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonths('2028-01-31', 1), '2028-02-29');
  assert.equal(addMonths('2026-12-15', 1), '2027-01-15');
  assert.equal(addMonths('2026-03-31', 12), '2027-03-31');
});

test('normPhone 9 xonali raqamga 998 qo\'shadi', () => {
  assert.equal(normPhone('90 123 45 67'), '998901234567');
  assert.equal(normPhone('+998 90 123-45-67'), '998901234567');
});

test('parseAmount noto\'g\'ri summani rad etadi', () => {
  assert.equal(limits.parseAmount('abc'), null);
  assert.equal(limits.parseAmount('500'), null);
  assert.equal(limits.parseAmount(''), null);
  assert.equal(limits.parseAmount('100 000'), 100000);
  assert.equal(limits.parseAmount("50000 so'm"), 50000);
});

test('approvePayment muddatni uzaytiradi va ikki marta tasdiqlanmaydi', async () => {
  const c = mkClient();
  const s = mkService(c, { paid_until: addMonths(today(), 1) });
  const p = db.prepare('INSERT INTO payments (client_id, service_id, months, amount) VALUES (?, ?, 2, 200000)').run(c, s).lastInsertRowid;
  const r = await billing.approvePayment(p);
  assert.equal(r.ok, true);
  assert.equal(svc(s).paid_until, addMonths(today(), 3));
  const again = await billing.approvePayment(p);
  assert.equal(again.ok, false);
  assert.equal(svc(s).paid_until, addMonths(today(), 3));
});

test('muddati o\'tgan xizmat bugundan boshlab uzaytiriladi va qayta yoqiladi', async () => {
  const c = mkClient();
  const s = mkService(c, { paid_until: '2020-01-01', status: 'suspended' });
  const p = db.prepare('INSERT INTO payments (client_id, service_id, months, amount) VALUES (?, ?, 1, 100000)').run(c, s).lastInsertRowid;
  await billing.approvePayment(p);
  assert.equal(svc(s).paid_until, addMonths(today(), 1));
  assert.equal(svc(s).status, 'active');
});

test('payFromBalance: yetarli bo\'lmasa rad, yetarli bo\'lsa yechadi', async () => {
  const c = mkClient(150000);
  const s = mkService(c, { price: 100000 });
  const bad = await billing.payFromBalance(s, 2);
  assert.equal(bad.ok, false);
  assert.equal(db.prepare('SELECT balance FROM clients WHERE id = ?').get(c).balance, 150000);
  const ok = await billing.payFromBalance(s, 1);
  assert.equal(ok.ok, true);
  assert.equal(db.prepare('SELECT balance FROM clients WHERE id = ?').get(c).balance, 50000);
  assert.equal(svc(s).paid_until, addMonths(today(), 1));
});

test('approveTopup balansni bir marta to\'ldiradi', async () => {
  const c = mkClient(0);
  const t = db.prepare('INSERT INTO topups (client_id, amount) VALUES (?, 70000)').run(c).lastInsertRowid;
  assert.equal((await billing.approveTopup(t)).balance, 70000);
  assert.equal((await billing.approveTopup(t)).ok, false);
  assert.equal(db.prepare('SELECT balance FROM clients WHERE id = ?').get(c).balance, 70000);
});

test('to\'xtatish buyrug\'i xato bersa xizmat "to\'xtatilgan" deb belgilanmaydi', async () => {
  const c = mkClient();
  const s = mkService(c, { stop_cmd: 'exit 3' });
  const r = await billing.suspendService(s, 'manual');
  assert.equal(r.ok, false);
  assert.equal(svc(s).status, 'active');
  const s2 = mkService(c, { stop_cmd: 'pm2 stop okbot' });
  assert.equal((await billing.suspendService(s2, 'manual')).ok, true);
  assert.equal(svc(s2).status, 'suspended');
  assert.equal(pm2.get().okbot, 'stopped');
});

test('bitta xizmatga ikkinchi pending chek yuborib bo\'lmaydi', () => {
  const c = mkClient();
  const s = mkService(c);
  assert.equal(limits.paymentUploadError(c, s), null);
  db.prepare("INSERT INTO payments (client_id, service_id, months, amount, receipt_path) VALUES (?, ?, 1, 1, '/tmp/x.png')").run(c, s);
  assert.match(limits.paymentUploadError(c, s), /tekshirilmoqda/);
});
