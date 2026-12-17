// Tariflar (oylik/yillik), avto-uzaytirish va eslatmalar testlari. Ishga tushirish: npm test
const os = require('os');
const fs = require('fs');
const path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tolov-test-'));
process.env.DB_PATH = path.join(tmp, 'test.sqlite');
process.env.TZ = 'Asia/Tashkent';
delete process.env.BOT_TOKEN;
require('./fixtures/pm2env').setup({ okbot: 'online' });

const test = require('node:test');
const assert = require('node:assert/strict');
const { db, getSetting } = require('../src/db');
const billing = require('../src/billing');
const { addMonths, today } = require('../src/utils');

let phoneN = 910000000;
function mkClient(balance = 0) {
  return db.prepare("INSERT INTO clients (name, phone, password_hash, balance) VALUES ('Test', ?, 'x', ?)").run(String(++phoneN), balance).lastInsertRowid;
}
function mkService(clientId, { price = 100000, price_year = 0, renew_months = 1, auto_renew = 1, paid_until = today(), status = 'active', stop_cmd = null } = {}) {
  return db.prepare(`INSERT INTO services (client_id, name, price, price_year, renew_months, auto_renew, paid_until, status, stop_cmd)
    VALUES (?, 'bot', ?, ?, ?, ?, ?, ?, ?)`).run(clientId, price, price_year, renew_months, auto_renew, paid_until, status, stop_cmd).lastInsertRowid;
}
const svc = id => db.prepare('SELECT * FROM services WHERE id = ?').get(id);
const bal = id => db.prepare('SELECT balance FROM clients WHERE id = ?').get(id).balance;
const plusDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString('sv-SE'); };

test.after(() => { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('standart eslatma kunlari: 3 va 1 kun oldin', () => {
  assert.equal(getSetting('remind_days'), '3,1');
});

test('priceFor: yillik narx bo\'lsa 12 oyga yillik narx olinadi', () => {
  const s = { price: 100000, price_year: 1000000 };
  assert.equal(billing.priceFor(s, 1), 100000);
  assert.equal(billing.priceFor(s, 6), 600000);
  assert.equal(billing.priceFor(s, 12), 1000000);
  assert.equal(billing.priceFor({ price: 100000, price_year: 0 }, 12), 1200000);
  assert.equal(billing.priceFor(s, 99), 1000000); // 12 dan oshmaydi
  const yp = billing.planOptions(s).find(p => p.months === 12);
  assert.equal(yp.label, '1 yil');
  assert.equal(yp.save, 200000);
});

test('payFromBalance yillik tarif narxini yechadi', async () => {
  const c = mkClient(1000000);
  const s = mkService(c, { price_year: 1000000, paid_until: plusDays(10) });
  const r = await billing.payFromBalance(s, 12);
  assert.equal(r.ok, true);
  assert.equal(bal(c), 0);
  assert.equal(svc(s).paid_until, addMonths(plusDays(10), 12));
});

test('avto-uzaytirish: muddat bugun tugasa balansdan yechiladi', async () => {
  const c = mkClient(250000);
  const s = mkService(c, { paid_until: today() });
  await billing.dailyCheck();
  assert.equal(bal(c), 150000);
  assert.equal(svc(s).paid_until, addMonths(today(), 1));
  const p = db.prepare('SELECT * FROM payments WHERE service_id = ?').get(s);
  assert.equal(p.status, 'approved');
  assert.equal(p.comment, 'Avto-uzaytirish');
  // Ikkinchi marta ishga tushsa qayta yechilmaydi
  await billing.dailyCheck();
  assert.equal(bal(c), 150000);
});

test('avto-uzaytirish: muddat hali tugamagan bo\'lsa yechilmaydi', async () => {
  const c = mkClient(500000);
  mkService(c, { paid_until: plusDays(1) });
  await billing.dailyCheck();
  assert.equal(bal(c), 500000);
});

test('avto-uzaytirish o\'chiq bo\'lsa balansga tegilmaydi', async () => {
  const c = mkClient(500000);
  const s = mkService(c, { paid_until: today(), auto_renew: 0 });
  await billing.dailyCheck();
  assert.equal(bal(c), 500000);
  assert.equal(svc(s).paid_until, today());
});

test('yillik tarifga pul yetmasa 1 oyga uzaytiriladi', async () => {
  const c = mkClient(150000);
  const s = mkService(c, { price_year: 1000000, renew_months: 12, paid_until: today() });
  await billing.dailyCheck();
  assert.equal(bal(c), 50000);
  assert.equal(svc(s).paid_until, addMonths(today(), 1));
});

test('yillik tarif: pul yetsa 1 yilga uzaytiriladi', async () => {
  const c = mkClient(1000000);
  const s = mkService(c, { price_year: 1000000, renew_months: 12, paid_until: today() });
  await billing.dailyCheck();
  assert.equal(bal(c), 0);
  assert.equal(svc(s).paid_until, addMonths(today(), 12));
});

test('balans yetmasa va muddat o\'tsa xizmat to\'xtatiladi', async () => {
  const c = mkClient(0);
  const grace = Number(getSetting('grace_days'));
  const s = mkService(c, { paid_until: plusDays(-(grace + 1)), stop_cmd: 'pm2 stop okbot' });
  await billing.dailyCheck();
  assert.equal(svc(s).status, 'suspended');
});

test('balans to\'ldirilganda to\'xtatilgan xizmat darhol uzaytiriladi va yoqiladi', async () => {
  const c = mkClient(0);
  const s = mkService(c, { paid_until: '2020-01-01', status: 'suspended' });
  const t = db.prepare('INSERT INTO topups (client_id, amount) VALUES (?, 120000)').run(c).lastInsertRowid;
  const r = await billing.approveTopup(t);
  assert.equal(r.ok, true);
  assert.equal(r.balance, 20000);
  assert.equal(svc(s).status, 'active');
  assert.equal(svc(s).paid_until, addMonths(today(), 1));
});

test('setRenewal: yillik narx bo\'lmasa yillik tarif tanlanmaydi, boshqa mijoz o\'zgartira olmaydi', () => {
  const c = mkClient();
  const other = mkClient();
  const s = mkService(c);
  let r = billing.setRenewal(s, c, { auto_renew: '1', renew_months: '12' });
  assert.equal(r.renew_months, 1);
  const s2 = mkService(c, { price_year: 900000 });
  r = billing.setRenewal(s2, c, { auto_renew: false, renew_months: 12 });
  assert.deepEqual([svc(s2).auto_renew, svc(s2).renew_months], [0, 12]);
  assert.equal(billing.setRenewal(s2, other, { auto_renew: true }).ok, false);
  assert.equal(svc(s2).auto_renew, 0);
});

test('tasdiqlangan to\'lovda yangi muddat (period_end) saqlanadi', async () => {
  const c = mkClient(100000);
  const s = mkService(c, { paid_until: plusDays(5) });
  const p = db.prepare('INSERT INTO payments (client_id, service_id, months, amount) VALUES (?, ?, 1, 100000)').run(c, s).lastInsertRowid;
  await billing.approvePayment(p);
  assert.equal(db.prepare('SELECT period_end FROM payments WHERE id = ?').get(p).period_end, addMonths(plusDays(5), 1));
  const r = await billing.payFromBalance(s, 1);
  const last = db.prepare('SELECT period_end FROM payments WHERE service_id = ? ORDER BY id DESC LIMIT 1').get(s);
  assert.equal(last.period_end, addMonths(plusDays(5), 2));
  assert.equal(r.ok, true);
});

test('rad etilgan chekda sabab saqlanadi', async () => {
  const c = mkClient();
  const s = mkService(c);
  const p = db.prepare('INSERT INTO payments (client_id, service_id, months, amount) VALUES (?, ?, 1, 100000)').run(c, s).lastInsertRowid;
  await billing.rejectPayment(p, 'Summa mos kelmadi');
  const row = db.prepare('SELECT status, admin_note FROM payments WHERE id = ?').get(p);
  assert.deepEqual([row.status, row.admin_note], ['rejected', 'Summa mos kelmadi']);
});

test('nextDue: eng yaqin muddat va avto-uzaytirish yopadimi', () => {
  const c = mkClient(50000);
  mkService(c, { paid_until: plusDays(30) });
  mkService(c, { paid_until: plusDays(2), price: 40000 });
  const n = billing.nextDue(c);
  assert.equal(n.days_left, 2);
  assert.equal(n.amount, 40000);
  assert.equal(n.covered, true);
});
