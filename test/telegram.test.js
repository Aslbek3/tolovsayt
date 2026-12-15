// Telegram'da chekni tayyor sabab bilan rad etish (fetch soxtalashtiriladi, haqiqiy so'rov ketmaydi)
const os = require('os');
const fs = require('fs');
const path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tolov-test-'));
process.env.DB_PATH = path.join(tmp, 'test.sqlite');
process.env.TZ = 'Asia/Tashkent';
process.env.BOT_TOKEN = 'test:token';
process.env.ADMIN_CHAT_ID = '111';

const calls = [];
global.fetch = async (url, opts) => {
  calls.push({ method: url.split('/').pop(), body: JSON.parse(opts.body || '{}') });
  return { json: async () => ({ ok: true, result: {} }) };
};

const test = require('node:test');
const assert = require('node:assert/strict');
const { db } = require('../src/db');
const tg = require('../src/telegram');
const { today } = require('../src/utils');

test.after(() => { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const cb = data => ({ callback_query: { id: 'q', data, from: { id: 111 }, message: { message_id: 5, chat: { id: 111 } } } });

test('rad etish: sabablar tugmasi, tanlanganda mijozga sabab bilan xabar', async () => {
  const c = db.prepare("INSERT INTO clients (name, phone, password_hash, tg_chat_id) VALUES ('A', '998900000001', 'x', '222')").run().lastInsertRowid;
  const s = db.prepare("INSERT INTO services (client_id, name, price, paid_until) VALUES (?, 'bot', 100000, ?)").run(c, today()).lastInsertRowid;
  const p = db.prepare('INSERT INTO payments (client_id, service_id, months, amount) VALUES (?, ?, 1, 100000)').run(c, s).lastInsertRowid;

  await tg.handleUpdate(cb(`reject:${p}`));
  const kb = calls.find(x => x.method === 'editMessageReplyMarkup').body.reply_markup.inline_keyboard;
  assert.equal(kb[0][0].callback_data, `rp:${p}:0`);
  assert.equal(db.prepare('SELECT status FROM payments WHERE id = ?').get(p).status, 'pending');

  calls.length = 0;
  await tg.handleUpdate(cb(`rp:${p}:0`));
  const row = db.prepare('SELECT status, admin_note FROM payments WHERE id = ?').get(p);
  assert.deepEqual([row.status, row.admin_note], ['rejected', 'Summa mos kelmadi']);
  const msg = calls.find(x => x.method === 'sendMessage' && x.body.chat_id === '222');
  assert.match(msg.body.text, /Sabab: <b>Summa mos kelmadi<\/b>/);
});
