// Xizmatni (bot/sayt) bir mijozdan boshqasiga o'tkazish — BotFather'dagi "Transfer ownership" kabi.
// Admin aralashuvisiz: mijoz parolini kiritadi, qabul qiluvchini telefon raqami bo'yicha tanlaydi,
// so'ng tasdiqlaydi. Qabul qiluvchi saytda MAVJUD mijoz bo'lishi shart — aks holda xato,
// xizmat hech qachon "yo'q" foydalanuvchiga o'tib ketmaydi.
//
// Mantiq `db` ni parametr sifatida oladi — testlarda vaqtinchalik bazada sinash uchun.
const { normPhone, esc, fmtPhone, fmtDate } = require('./utils');

function ensureSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS service_transfers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    service_id INTEGER NOT NULL,
    service_name TEXT,
    from_client_id INTEGER NOT NULL,
    to_client_id INTEGER NOT NULL,
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`);
}

function hasColumn(db, table, col) {
  return !!db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`).get(col);
}

// Xizmatni o'tkazish mumkinmi? (egasi tekshiriladi, tekshirilayotgan chek bo'lsa — yo'q)
function checkService(db, serviceId, fromClientId) {
  const service = db.prepare('SELECT * FROM services WHERE id = ? AND client_id = ?').get(serviceId, fromClientId);
  if (!service) return { ok: false, error: 'Xizmat topilmadi' };
  const pending = db.prepare("SELECT 1 FROM payments WHERE service_id = ? AND status = 'pending'").get(service.id);
  if (pending) {
    return { ok: false, service, error: "Bu xizmat bo'yicha chek tekshirilmoqda. Admin ko'rib chiqishini kuting yoki chekni bekor qiling, so'ng o'tkazing." };
  }
  return { ok: true, service };
}

// Qabul qiluvchini telefon raqami bo'yicha topish. Faqat bazada bor mijoz qaytadi.
function findRecipient(db, phoneRaw, fromClientId) {
  const phone = normPhone(phoneRaw);
  if (!/^\d{12}$/.test(phone)) return { ok: false, error: "Telefon raqamni to'liq kiriting, masalan: +998 90 123 45 67" };
  const to = db.prepare('SELECT id, name, phone, tg_chat_id FROM clients WHERE phone = ?').get(phone);
  if (!to) {
    return { ok: false, error: "Bu raqam bilan ro'yxatdan o'tgan mijoz topilmadi. Qabul qiluvchi avval saytda hisob ochgan bo'lishi kerak." };
  }
  if (to.id === fromClientId) return { ok: false, error: "Xizmatni o'zingizga o'tkaza olmaysiz" };
  return { ok: true, to };
}

// O'tkazishni bajarish. Hamma shartlar tranzaksiya ichida qaytadan tekshiriladi:
// tasdiqlash sahifasi ochilgandan beri holat o'zgargan bo'lishi mumkin.
function transfer(db, { serviceId, fromClientId, toClientId }) {
  ensureSchema(db);
  const run = db.transaction(() => {
    const chk = checkService(db, serviceId, fromClientId);
    if (!chk.ok) return chk;
    const to = db.prepare('SELECT id, name, phone, tg_chat_id FROM clients WHERE id = ?').get(toClientId);
    if (!to) return { ok: false, error: 'Qabul qiluvchi topilmadi' };
    if (to.id === fromClientId) return { ok: false, error: "Xizmatni o'zingizga o'tkaza olmaysiz" };

    // Avto-uzaytirish eski egasining balansiga bog'langan edi — yangi egasi o'zi yoqadi
    const resetAuto = hasColumn(db, 'services', 'auto_renew') ? ', auto_renew = 0' : '';
    const r = db.prepare(`UPDATE services SET client_id = ?${resetAuto} WHERE id = ? AND client_id = ?`)
      .run(to.id, chk.service.id, fromClientId);
    if (r.changes !== 1) return { ok: false, error: "O'tkazib bo'lmadi, qaytadan urinib ko'ring" };

    db.prepare('INSERT INTO service_transfers (service_id, service_name, from_client_id, to_client_id) VALUES (?, ?, ?, ?)')
      .run(chk.service.id, chk.service.name, fromClientId, to.id);
    return { ok: true, service: chk.service, to };
  });
  return run();
}

// Telefonning o'rtasini yashirish: +998 90 *** ** 67
function maskPhone(p) {
  const d = String(p || '').replace(/\D/g, '');
  const m = d.match(/^998(\d{2})\d{5}(\d{2})$/);
  return m ? `+998 ${m[1]} *** ** ${m[2]}` : '***';
}

// O'tkazishdan keyingi Telegram xabarlari: qabul qiluvchiga, o'tkazuvchiga va adminga.
// `tg` parametr sifatida — telegram.js ni bu yerda require qilmaslik uchun (testlar tarmoqsiz).
function notify(tg, r, from) {
  const s = r.service;
  const log = e => console.error(e);
  if (r.to.tg_chat_id) {
    Promise.resolve(tg.send(r.to.tg_chat_id, `🎁 <b>Sizga xizmat o'tkazildi</b>\n` +
      `${s.type === 'sayt' ? '🌐' : '🤖'} ${esc(s.name)}\n` +
      `👤 Kimdan: ${esc(from.name)} (${maskPhone(from.phone)})\n` +
      `📅 To'langan muddat: ${fmtDate(s.paid_until)} gacha\n` +
      "Endi u sizning kabinetingizda ko'rinadi, keyingi to'lovlar ham sizdan.")).catch(log);
  }
  if (from.tg_chat_id) {
    Promise.resolve(tg.send(from.tg_chat_id, `✅ <b>${esc(s.name)}</b> xizmati ${esc(r.to.name)} (${maskPhone(r.to.phone)}) ga o'tkazildi.`)).catch(log);
  }
  Promise.resolve(tg.sendAdmin(`🔁 <b>Xizmat o'tkazildi</b> (mijozlar o'zi)\n` +
    `🤖 ${esc(s.name)}\n` +
    `👤 ${esc(from.name)} · ${fmtPhone(from.phone)}\n` +
    `➡️ ${esc(r.to.name)} · ${fmtPhone(r.to.phone)}`)).catch(log);
}

module.exports = { ensureSchema, checkService, findRecipient, transfer, maskPhone, notify };
