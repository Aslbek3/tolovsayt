// To'lovlarni tasdiqlash, xizmatlarni to'xtatish/yoqish, eslatmalar
const { db, getSetting } = require('./db');
const tg = require('./telegram');
const svcCmd = require('./svcCmd');
const { today, addMonths, daysLeft, fmtDate, money, esc } = require('./utils');

// Buyruqlar faqat andoza bo'yicha (pm2 stop|start NOM) va shell'siz bajariladi — src/svcCmd.js
function runCmd(cmd) { return svcCmd.run(cmd); }

// Buyruq yozilmagan, lekin xizmat pm2 jarayoniga bog'langan bo'lsa — o'sha jarayon to'xtatiladi/yoqiladi.
// Shunda saytdagi holat serverdagi bilan bir xil bo'ladi.
function effectiveCmd(s, act) {
  const cmd = act === 'stop' ? s.stop_cmd : s.start_cmd;
  if (cmd && cmd.trim()) return cmd;
  return s.pm2_name ? `pm2 ${act} "${s.pm2_name}"` : null;
}

// ---------- Tariflar ----------
// Har bir xizmatda oylik narx (price) va ixtiyoriy yillik narx (price_year) bor.
// 12 oy tanlansa va yillik narx belgilangan bo'lsa — yillik narx olinadi (chegirma).
const PLAN_MONTHS = [1, 3, 6, 12];

function clampMonths(m) {
  return Math.min(12, Math.max(1, parseInt(m, 10) || 1));
}

function priceFor(service, months) {
  months = clampMonths(months);
  if (months === 12 && service.price_year > 0) return service.price_year;
  return service.price * months;
}

// To'lov sahifalari uchun variantlar: [{ months, label, amount, save }]
function planOptions(service) {
  return PLAN_MONTHS.map(m => {
    const amount = priceFor(service, m);
    return { months: m, label: m === 12 ? '1 yil' : `${m} oy`, amount, save: Math.max(0, service.price * m - amount) };
  });
}

function periodLabel(months) {
  return Number(months) === 12 ? '1 yil' : `${months} oy`;
}

// Kabinet uchun "Keyingi to'lov": eng yaqin muddat, summa va avto-uzaytirish yopadimi
function nextDue(clientId) {
  const client = db.prepare('SELECT balance FROM clients WHERE id = ?').get(clientId);
  const s = db.prepare('SELECT * FROM services WHERE client_id = ? ORDER BY paid_until LIMIT 1').get(clientId);
  if (!client || !s) return null;
  const months = s.renew_months === 12 && s.price_year > 0 ? 12 : 1;
  const amount = priceFor(s, months);
  return {
    service_id: s.id, name: s.name, paid_until: s.paid_until, days_left: daysLeft(s.paid_until),
    suspended: s.status === 'suspended', amount, period: periodLabel(months),
    auto_renew: !!s.auto_renew, covered: !!s.auto_renew && client.balance >= amount,
  };
}

function planName(service) {
  return service.renew_months === 12 ? 'Yillik' : 'Oylik';
}

function getService(id) {
  return db.prepare(`SELECT s.*, c.name AS client_name, c.tg_chat_id, c.phone
    FROM services s JOIN clients c ON c.id = s.client_id WHERE s.id = ?`).get(id);
}

async function suspendService(id, reason = 'auto') {
  const s = getService(id);
  if (!s) return { ok: false, error: 'Xizmat topilmadi' };
  const r = await runCmd(effectiveCmd(s, 'stop'));
  const log = `[STOP ${new Date().toLocaleString()}]\n${r.out}`;
  if (!r.ok) {
    // Buyruq ishlamadi — bot/sayt aslida hali ishlayapti. "To'xtatilgan" deb belgilamaymiz,
    // aks holda panel noto'g'ri holatni ko'rsatadi. Avto rejimda ertaga yana urinib ko'riladi.
    db.prepare('UPDATE services SET last_cmd_output = ? WHERE id = ?').run(log, id);
    tg.sendAdmin(`⚠️ <b>${esc(s.name)}</b> (${esc(s.client_name)}) ni to'xtatib bo'lmadi, xizmat hali ishlayapti:\n<code>${esc(r.out.slice(-500))}</code>`);
    return { ok: false, error: "Buyruq xato berdi — xizmat to'xtatilmadi, chiqishni tekshiring", cmd: r };
  }
  db.prepare("UPDATE services SET status = 'suspended', last_cmd_output = ? WHERE id = ?").run(log, id);
  if (reason === 'auto') {
    tg.send(s.tg_chat_id, `⛔ <b>${esc(s.name)}</b> to'lov qilinmagani sababli to'xtatildi.\nQayta yoqish uchun saytdan to'lov qiling: ${process.env.SITE_URL || ''}`);
    tg.sendAdmin(`⛔ Avto to'xtatildi: <b>${esc(s.name)}</b> (${esc(s.client_name)})`);
  }
  return { ok: true, cmd: r };
}

async function resumeService(id) {
  const s = getService(id);
  if (!s) return { ok: false, error: 'Xizmat topilmadi' };
  const r = await runCmd(effectiveCmd(s, 'start'));
  db.prepare("UPDATE services SET status = 'active', last_cmd_output = ? WHERE id = ?").run(`[START ${new Date().toLocaleString()}]\n${r.out}`, id);
  if (!r.ok) tg.sendAdmin(`⚠️ <b>${esc(s.name)}</b> ni yoqishda xato:\n<code>${esc(r.out.slice(-500))}</code>`);
  return { ok: true, cmd: r };
}

// Muddatni bazada uzaytirish (sinxron — tranzaksiya ichida chaqirish mumkin).
// Muddat o'tmagan bo'lsa — paid_until dan, o'tgan bo'lsa — bugundan.
function extendDateSync(id, months) {
  const s = db.prepare('SELECT paid_until, status FROM services WHERE id = ?').get(id);
  if (!s) throw new Error('Xizmat topilmadi');
  const base = s.paid_until >= today() ? s.paid_until : today();
  const newDate = addMonths(base, months);
  db.prepare('UPDATE services SET paid_until = ? WHERE id = ?').run(newDate, id);
  return { paid_until: newDate, wasSuspended: s.status === 'suspended' };
}

async function extendService(id, months) {
  if (!getService(id)) return { ok: false, error: 'Xizmat topilmadi' };
  const r = extendDateSync(id, months);
  if (r.wasSuspended) await resumeService(id);
  return { ok: true, paid_until: r.paid_until };
}

async function approvePayment(paymentId, note = null) {
  const p = db.prepare('SELECT * FROM payments WHERE id = ?').get(paymentId);
  if (!p) return { ok: false, error: "To'lov topilmadi" };
  if (p.status !== 'pending') return { ok: false, error: "Bu to'lov allaqachon ko'rib chiqilgan" };
  if (!getService(p.service_id)) return { ok: false, error: 'Xizmat topilmadi' };
  // To'lov holati va muddat birga o'zgaradi: biri bajarilib, ikkinchisi qolib ketmaydi
  const r = db.transaction(() => {
    const ext = extendDateSync(p.service_id, p.months);
    db.prepare("UPDATE payments SET status = 'approved', admin_note = ?, period_end = ?, reviewed_at = datetime('now','localtime') WHERE id = ?").run(note, ext.paid_until, paymentId);
    return ext;
  })();
  if (r.wasSuspended) await resumeService(p.service_id);
  const s = getService(p.service_id);
  if (s) {
    tg.send(s.tg_chat_id, `✅ Chekingiz tasdiqlandi!\n<b>${esc(s.name)}</b> — ${periodLabel(p.months)}, ${money(p.amount)}\n📅 Obuna <b>${fmtDate(r.paid_until)}</b> gacha uzaytirildi.` +
      (note ? `\n💬 Admin izohi: ${esc(note)}` : '') + '\nRahmat!');
  }
  return { ok: true, paid_until: fmtDate(r.paid_until) };
}

async function rejectPayment(paymentId, note) {
  const p = db.prepare('SELECT * FROM payments WHERE id = ?').get(paymentId);
  if (!p) return { ok: false, error: "To'lov topilmadi" };
  if (p.status !== 'pending') return { ok: false, error: "Bu to'lov allaqachon ko'rib chiqilgan" };
  db.prepare("UPDATE payments SET status = 'rejected', admin_note = ?, reviewed_at = datetime('now','localtime') WHERE id = ?").run(note || null, paymentId);
  const s = getService(p.service_id);
  if (s) {
    const contact = getSetting('admin_contact');
    tg.send(s.tg_chat_id, `❌ <b>${esc(s.name)}</b> uchun chekingiz (${money(p.amount)}) rad etildi.\n` +
      `📝 Sabab: <b>${esc(note || "ko'rsatilmagan")}</b>\n` +
      `Muddat o'zgarmadi: ${fmtDate(s.paid_until)} gacha.\nTo'g'ri chekni qayta yuborishingiz mumkin.` +
      (contact ? `\nSavol bo'lsa: ${esc(contact)}` : ''), payButton(process.env.SITE_URL || '', s.id));
  }
  return { ok: true };
}

function getClient(id) {
  return db.prepare('SELECT * FROM clients WHERE id = ?').get(id);
}

// Mijoz hisobni to'ldirish so'rovini yuboradi (chek admin tasdiqlashi kerak)
async function requestTopup(clientId, amount, receiptPath, comment) {
  const client = getClient(clientId);
  if (!client) return { ok: false, error: 'Mijoz topilmadi' };
  const r = db.prepare('INSERT INTO topups (client_id, amount, receipt_path, comment) VALUES (?, ?, ?, ?)').run(clientId, amount, receiptPath, comment || null);
  await tg.notifyAdminTopup({ id: r.lastInsertRowid, client_name: client.name, phone: client.phone, amount, comment, receipt_path: receiptPath });
  return { ok: true, id: r.lastInsertRowid };
}

async function approveTopup(topupId, note = null) {
  const t = db.prepare('SELECT * FROM topups WHERE id = ?').get(topupId);
  if (!t) return { ok: false, error: "Pul qo'shish so'rovi topilmadi" };
  if (t.status !== 'pending') return { ok: false, error: "Bu so'rov allaqachon ko'rib chiqilgan" };
  db.transaction(() => {
    db.prepare("UPDATE topups SET status = 'approved', admin_note = ?, reviewed_at = datetime('now','localtime') WHERE id = ?").run(note, topupId);
    db.prepare('UPDATE clients SET balance = balance + ? WHERE id = ?').run(t.amount, t.client_id);
  })();
  const client = getClient(t.client_id);
  if (client) {
    tg.send(client.tg_chat_id, `✅ Hisobingiz ${money(t.amount)} ga to'ldirildi!\n💰 Joriy balans: <b>${money(client.balance)}</b>`);
    // Muddati tugagan/to'xtatilgan xizmatlar bo'lsa — darhol balansdan uzaytiriladi va qayta yoqiladi
    await autoRenewClient(client.id).catch(console.error);
  }
  const fresh = client ? getClient(client.id) : null;
  return { ok: true, balance: fresh ? fresh.balance : null };
}

async function rejectTopup(topupId, note) {
  const t = db.prepare('SELECT * FROM topups WHERE id = ?').get(topupId);
  if (!t) return { ok: false, error: "Pul qo'shish so'rovi topilmadi" };
  if (t.status !== 'pending') return { ok: false, error: "Bu so'rov allaqachon ko'rib chiqilgan" };
  db.prepare("UPDATE topups SET status = 'rejected', admin_note = ?, reviewed_at = datetime('now','localtime') WHERE id = ?").run(note || null, topupId);
  const client = getClient(t.client_id);
  if (client) {
    const contact = getSetting('admin_contact');
    tg.send(client.tg_chat_id, `❌ Hisobingizga ${money(t.amount)} qo'shish so'rovi rad etildi.\n📝 Sabab: <b>${esc(note || "ko'rsatilmagan")}</b>` +
      `\nBalans o'zgarmadi: ${money(client.balance)}` + (contact ? `\nSavol bo'lsa: ${esc(contact)}` : ''));
  }
  return { ok: true };
}

// Balansdan to'lash — chek yuklash/admin tasdiqlovisiz, darhol xizmat muddatini uzaytiradi
async function payFromBalance(serviceId, months, { comment = "Balansdan to'landi", note = 'Balansdan avtomatik' } = {}) {
  const s = getService(serviceId);
  if (!s) return { ok: false, error: 'Xizmat topilmadi' };
  months = clampMonths(months);
  const amount = priceFor(s, months);
  // Balansdan yechish, to'lov yozuvi va muddat uzaytirish — bitta tranzaksiyada.
  // Balans tekshiruvi ham tranzaksiya ichida: ikki so'rov bir vaqtda kelsa minusga tushmaydi.
  const r = db.transaction(() => {
    const client = getClient(s.client_id);
    if (!client || client.balance < amount) return null;
    db.prepare('UPDATE clients SET balance = balance - ? WHERE id = ?').run(amount, client.id);
    db.prepare(`INSERT INTO payments (client_id, service_id, months, amount, comment, status, admin_note, reviewed_at)
      VALUES (?, ?, ?, ?, ?, 'approved', ?, datetime('now','localtime'))`).run(client.id, serviceId, months, amount, comment, note);
    const ext = extendDateSync(serviceId, months);
    db.prepare('UPDATE payments SET period_end = ? WHERE id = last_insert_rowid()').run(ext.paid_until);
    return { ...ext, balance: client.balance - amount };
  })();
  if (!r) return { ok: false, error: "Balansda yetarli mablag' yo'q" };
  if (r.wasSuspended) await resumeService(serviceId);
  return { ok: true, paid_until: fmtDate(r.paid_until), balance: r.balance, months, amount };
}

// ---------- Avto-uzaytirish ----------
// Muddati bugun tugaydigan yoki o'tib ketgan xizmatni balansdan uzaytiradi.
// Tanlangan tarif (oylik/yillik) uchun pul yetmasa, 1 oyga uzaytirishga urinadi.
async function autoRenewService(s) {
  if (!s.auto_renew || s.price <= 0 || daysLeft(s.paid_until) > 0) return null;
  const client = getClient(s.client_id);
  if (!client) return null;
  const wanted = s.renew_months === 12 ? 12 : 1;
  const months = [wanted, 1].find(m => client.balance >= priceFor(s, m));
  if (!months) return { ok: false, error: 'balans_yetmaydi' };
  const r = await payFromBalance(s.id, months, { comment: 'Avto-uzaytirish', note: 'Balansdan avtomatik (avto-uzaytirish)' });
  if (r.ok) {
    const period = periodLabel(months);
    tg.send(client.tg_chat_id, `🔄 <b>${esc(s.name)}</b> balansdan avtomatik uzaytirildi.\n` +
      `${period} — ${money(r.amount)}\n📅 Yangi muddat: <b>${r.paid_until}</b>\n💰 Qolgan balans: ${money(r.balance)}`);
    tg.sendAdmin(`🔄 Avto-uzaytirildi: <b>${esc(s.name)}</b> (${esc(client.name)}) — ${period}, ${money(r.amount)}`);
  }
  return r;
}

// Mijozning barcha muddati tugagan xizmatlari (masalan, balans to'ldirilgandan keyin)
async function autoRenewClient(clientId) {
  const list = db.prepare('SELECT * FROM services WHERE client_id = ? AND auto_renew = 1 ORDER BY paid_until').all(clientId);
  const out = [];
  for (const s of list) {
    const r = await autoRenewService(s);
    if (r && r.ok) out.push(r);
  }
  return out;
}

// Mijoz o'zi avto-uzaytirish va tarifni o'zgartiradi
function setRenewal(serviceId, clientId, { auto_renew, renew_months }) {
  const s = db.prepare('SELECT * FROM services WHERE id = ? AND client_id = ?').get(serviceId, clientId);
  if (!s) return { ok: false, error: 'Xizmat topilmadi' };
  const on = auto_renew === true || auto_renew === 1 || auto_renew === '1' || auto_renew === 'on';
  const months = Number(renew_months) === 12 && s.price_year > 0 ? 12 : 1;
  db.prepare('UPDATE services SET auto_renew = ?, renew_months = ? WHERE id = ?').run(on ? 1 : 0, months, s.id);
  return { ok: true, auto_renew: on, renew_months: months };
}

function logOnce(serviceId, kind, forDate) {
  const r = db.prepare('INSERT OR IGNORE INTO reminder_log (service_id, kind, for_date) VALUES (?, ?, ?)').run(serviceId, kind, forDate);
  return r.changes > 0;
}

// Eslatma xabari ostiga "To'lash" tugmasi — endi saytga emas, Telegram Mini App'ga olib boradi.
// `web_app` tugmasi FAQAT HTTPS URL bilan ishlaydi, shuning uchun lokal (http) muhitda
// zaxira sifatida eski saytning oddiy `url` tugmasi qoldiriladi.
function payButton(site, serviceId) {
  if (!site) return {};
  const isHttps = site.startsWith('https://');
  const button = isHttps
    ? { text: "💳 To'lash", web_app: { url: `${site}/app#/pay/${serviceId}` } }
    : { text: "💳 To'lash", url: `${site}/pay/${serviceId}` }; // lokal (http) — web_app ishlamaydi, eski saytga
  return { reply_markup: { inline_keyboard: [[button]] } };
}

// Eslatma matniga avto-uzaytirish holati: pul yetadimi, qancha yetmaydi
function renewHint(s, balance) {
  if (!s.auto_renew || s.price <= 0) return '';
  const cost = priceFor(s, s.renew_months === 12 ? 12 : 1);
  if (balance >= cost) return `\n🔄 Balansingizda yetarli mablag' bor — muddat tugaganda ${money(cost)} avtomatik yechiladi.`;
  return `\n🔄 Avto-uzaytirish uchun balansga yana <b>${money(cost - balance)}</b> qo'shing yoki to'lov qiling.`;
}

// Har kuni ishlaydi: avto-uzaytirish, eslatmalar va muddati o'tganlarni to'xtatish
async function dailyCheck() {
  const grace = Number(getSetting('grace_days') || 0);
  const remindDays = String(getSetting('remind_days') || '').split(',').map(x => x.trim()).filter(Boolean).map(Number).filter(x => !isNaN(x));
  const site = process.env.SITE_URL || '';
  const soonForAdmin = [];

  // 1) Avval balansdan avto-uzaytirish — uzaytirilganlarga eslatma ham, to'xtatish ham kerak bo'lmaydi
  for (const s of db.prepare('SELECT * FROM services WHERE auto_renew = 1').all()) {
    await autoRenewService(s).catch(console.error);
  }

  const services = db.prepare(`SELECT s.*, c.name AS client_name, c.tg_chat_id, c.balance FROM services s JOIN clients c ON c.id = s.client_id`).all();
  for (const s of services) {
    const left = daysLeft(s.paid_until);

    if (s.status === 'active') {
      if (remindDays.includes(left) && logOnce(s.id, 'remind_' + left, s.paid_until)) {
        const when = left === 0 ? '<b>bugun</b>' : `<b>${left} kundan keyin</b> (${fmtDate(s.paid_until)})`;
        const tariff = s.renew_months === 12 && s.price_year > 0 ? `💰 Yillik: ${money(s.price_year)}` : `💰 Oylik: ${money(s.price)}`;
        const text = `🔔 Eslatma: <b>${esc(s.name)}</b> server to'lovi muddati ${when} tugaydi.\n${tariff}` + renewHint(s, s.balance);
        tg.send(s.tg_chat_id, text, payButton(site, s.id));
        if (left <= 1) soonForAdmin.push(s);
      }
      if (left < 0 && -left <= grace && logOnce(s.id, 'overdue', today())) {
        const text = `⚠️ <b>${esc(s.name)}</b> to'lov muddati ${-left} kun o'tdi!\n${grace + left + 1} kundan so'ng xizmat avtomatik to'xtatiladi.`;
        tg.send(s.tg_chat_id, text, payButton(site, s.id));
      }
      if (left < -grace) {
        await suspendService(s.id, 'auto');
      }
    }
  }

  if (soonForAdmin.length) {
    tg.sendAdmin('📋 Muddati yaqin xizmatlar:\n' + soonForAdmin.map(s => `• ${esc(s.name)} — ${esc(s.client_name)} — ${fmtDate(s.paid_until)}`).join('\n'));
  }
}

// Mijozning o'z xizmatlari haqida hisobot (Telegram bot uchun)
function clientServicesReport(clientId) {
  const services = db.prepare('SELECT * FROM services WHERE client_id = ? ORDER BY paid_until').all(clientId);
  if (!services.length) return 'Sizga hali xizmat biriktirilmagan.';
  return '📋 <b>Xizmatlaringiz:</b>\n\n' + services.map(s => {
    const left = daysLeft(s.paid_until);
    const statusIcon = s.status === 'suspended' ? "⛔ to'xtatilgan" : (left < 0 ? "⚠️ muddati o'tgan" : '✅ faol');
    const leftText = left < 0 ? `${-left} kun o'tgan` : left === 0 ? 'bugun tugaydi' : `${left} kun qoldi`;
    const priceLine = `${money(s.price)}/oy` + (s.price_year > 0 ? ` · ${money(s.price_year)}/yil` : '');
    const renew = s.auto_renew ? `🔄 Avto-uzaytirish: ${planName(s).toLowerCase()}` : '🔄 Avto-uzaytirish o\'chiq';
    return `🤖 <b>${esc(s.name)}</b>\n💰 ${priceLine}\n${renew}\n📅 Muddat: ${fmtDate(s.paid_until)} (${leftText})\n${statusIcon}`;
  }).join('\n\n');
}

// Mijozning so'nggi to'lovlari (Telegram bot uchun)
function clientPaymentsReport(clientId, limit = 10) {
  const rows = db.prepare(`SELECT p.*, s.name AS service_name FROM payments p JOIN services s ON s.id = p.service_id
    WHERE p.client_id = ? ORDER BY p.id DESC LIMIT ?`).all(clientId, limit);
  if (!rows.length) return "Hali to'lov tarixi yo'q.";
  const statusText = { pending: '⏳ Tekshirilmoqda', approved: '✅ Tasdiqlangan', rejected: '❌ Rad etilgan' };
  return "💳 <b>So'nggi to'lovlar:</b>\n\n" + rows.map(p =>
    `🤖 ${esc(p.service_name)} — ${periodLabel(p.months)} — ${money(p.amount)}\n${statusText[p.status] || p.status} (${fmtDate(p.created_at)})` +
    (p.status === 'approved' && p.period_end ? `\n📅 ${fmtDate(p.period_end)} gacha uzaytirildi` : '') +
    (p.status === 'rejected' && p.admin_note ? `\n📝 Sabab: ${esc(p.admin_note)}` : '')
  ).join('\n\n');
}

// Mijozning umumiy hisob holati — "Hisobim" bo'limi (sayt VA bot ikkalasi shu funksiyadan foydalanadi)
function accountSummary(clientId) {
  const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(clientId);
  if (!client) return null;
  const services = db.prepare('SELECT * FROM services WHERE client_id = ?').all(clientId);
  const activeCount = services.filter(s => s.status === 'active').length;
  const suspendedCount = services.filter(s => s.status === 'suspended').length;
  const totalPaid = db.prepare("SELECT COALESCE(SUM(amount), 0) AS total FROM payments WHERE client_id = ? AND status = 'approved'").get(clientId).total;
  const lastPayment = db.prepare("SELECT created_at FROM payments WHERE client_id = ? AND status = 'approved' ORDER BY id DESC LIMIT 1").get(clientId);
  const nearest = services.filter(s => s.status === 'active').sort((a, b) => a.paid_until < b.paid_until ? -1 : 1)[0];
  const topups = db.prepare('SELECT * FROM topups WHERE client_id = ? ORDER BY id DESC LIMIT 10').all(clientId);
  return {
    client, services, topups,
    balance: client.balance,
    totalServices: services.length,
    activeCount, suspendedCount,
    totalPaid,
    lastPaymentDate: lastPayment ? lastPayment.created_at : null,
    nearestDue: nearest ? nearest.paid_until : null,
  };
}

// "Hisobim" ma'lumotining Telegram bot uchun matn ko'rinishi
function clientAccountReport(clientId) {
  const a = accountSummary(clientId);
  if (!a) return 'Hisobingiz topilmadi.';
  const { client, totalServices, activeCount, suspendedCount, totalPaid, lastPaymentDate, nearestDue } = a;
  return '👤 <b>Hisobim</b>\n\n' +
    `Ism: <b>${esc(client.name)}</b>\n` +
    `Telefon: <b>+${esc(client.phone)}</b>\n` +
    `A'zo bo'lgan sana: ${fmtDate(client.created_at)}\n` +
    `💰 Balans: <b>${money(client.balance)}</b>\n\n` +
    '📊 <b>Statistika</b>\n' +
    `Jami xizmatlar: <b>${totalServices}</b> (✅ ${activeCount} faol, ⛔ ${suspendedCount} to'xtatilgan)\n` +
    `Jami to'langan: <b>${money(totalPaid)}</b>\n` +
    (lastPaymentDate ? `Oxirgi to'lov: ${fmtDate(lastPaymentDate)}\n` : '') +
    (nearestDue ? `Eng yaqin to'lov muddati: ${fmtDate(nearestDue)}\n` : '');
}

function dueReport(kind) {
  const rows = db.prepare(`SELECT s.*, c.name AS client_name, c.phone FROM services s JOIN clients c ON c.id = s.client_id ORDER BY s.paid_until`).all();
  const list = rows.filter(s => {
    const l = daysLeft(s.paid_until);
    return kind === 'overdue' ? l < 0 : l >= 0 && l <= 7;
  });
  if (!list.length) return kind === 'overdue' ? "✅ Qarzdorlar yo'q" : "✅ 7 kun ichida to'lovi bor xizmat yo'q";
  return (kind === 'overdue' ? '⚠️ Muddati o\'tganlar:\n' : '📅 7 kun ichida:\n') +
    list.map(s => `• ${esc(s.name)} — ${esc(s.client_name)} (${s.phone}) — ${fmtDate(s.paid_until)}${s.status === 'suspended' ? ' ⛔' : ''}`).join('\n');
}

module.exports = {
  runCmd, effectiveCmd, suspendService, resumeService, extendService, approvePayment, rejectPayment, dailyCheck, dueReport, getService,
  clientServicesReport, clientPaymentsReport, accountSummary, clientAccountReport,
  getClient, requestTopup, approveTopup, rejectTopup, payFromBalance,
  PLAN_MONTHS, clampMonths, priceFor, planOptions, planName, periodLabel, nextDue,
  autoRenewService, autoRenewClient, setRenewal,
};
