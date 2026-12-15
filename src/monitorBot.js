// Admin Telegram botidan server monitoringi: /holat — jarayonlar ro'yxati, har biri uchun
// 🔄 qayta ishga tushirish, 📄 oxirgi loglar, ⏹ to'xtatish / ▶ yoqish tugmalari.
// telegram.js handleUpdate() boshida chaqiriladi; o'zinikini qayta ishlasa true qaytaradi.
const { esc } = require('./utils');
const core = require('./monitorCore');

const ICON = { online: '🟢', stopped: '⚪️', errored: '🔴', launching: '🟡', stopping: '🟡', 'waiting restart': '🟠' };

// callback_data 64 baytdan oshmasligi uchun nom emas, pm2 id ishlatiladi
const cb = (act, p) => `mon:${act}:${p.ids[0]}`;

function procKeyboard(p, selfName) {
  const row = [{ text: '🔄 Restart', callback_data: cb('r', p) }, { text: '📄 Loglar', callback_data: cb('l', p) }];
  if (core.isAlive(p.status)) { if (p.name !== selfName) row.push({ text: "⏹ To'xtatish", callback_data: cb('s', p) }); }
  else row.push({ text: '▶ Yoqish', callback_data: cb('u', p) });
  return { inline_keyboard: [row, [{ text: '⬅ Ro\'yxat', callback_data: 'mon:list:0' }]] };
}

// Ogohlantirish xabari ostidagi tugmalar (monitor.js dan)
function alertKeyboard(procs) {
  const rows = procs.slice(0, 5).map(p => [
    { text: `🔄 ${p.name}`.slice(0, 40), callback_data: cb('r', p) },
    { text: '📄 Loglar', callback_data: cb('l', p) },
  ]);
  return rows.length ? { inline_keyboard: rows } : undefined;
}

async function statusText() {
  const monitor = require('./monitor');
  const m = await monitor.snapshot();
  if (m.error) return { text: `⚠️ pm2 ma'lumotini olib bo'lmadi: ${esc(m.error)}` };
  const s = m.sys;
  const lines = [`🖥 <b>Server</b>: CPU ${s.cpuPct == null ? '—' : s.cpuPct + '%'} · RAM ${s.mem.pct}% (${core.fmtBytes(s.mem.used)}/${core.fmtBytes(s.mem.total)})` + (s.disk ? ` · Disk ${s.disk.pct}%` : ''), ''];
  for (const p of m.procs) {
    const svc = p.services[0];
    lines.push(`${ICON[p.status] || '⚫️'} <b>${esc(p.name)}</b>` + (p.status === 'online'
      ? ` — ${Math.round(p.cpu)}% · ${core.fmtBytes(p.memory)} · ${core.fmtDuration(p.uptime)}`
      : ` — ${esc(p.status)}`) + (p.restarts ? ` · ↻${p.restarts}` : '') + (svc ? `\n    👤 ${esc(svc.client_name)}` : ''));
  }
  for (const site of m.sites) {
    const l = site.last;
    lines.push(`${!l ? '⚪️' : l.ok ? '🌐' : '🔴'} ${esc(site.name)} — ${l ? (l.ok ? `${l.code}, ${l.ms} ms` : esc(l.error || 'xato')) : 'tekshirilmagan'}`);
  }
  if (!m.procs.length) lines.push("pm2 da jarayonlar yo'q.");
  lines.push('', 'Boshqarish uchun jarayonni tanlang:');
  const kb = [];
  for (let i = 0; i < m.procs.length; i += 2) {
    kb.push(m.procs.slice(i, i + 2).map(p => ({ text: `${ICON[p.status] || '⚫️'} ${p.name}`.slice(0, 40), callback_data: cb('p', p) })));
  }
  kb.push([{ text: '⟳ Yangilash', callback_data: 'mon:list:0' }]);
  return { text: lines.join('\n').slice(0, 4000), reply_markup: { inline_keyboard: kb } };
}

function procText(p) {
  return `${ICON[p.status] || '⚫️'} <b>${esc(p.name)}</b> — ${esc(p.status)}\n` +
    (p.status === 'online' ? `CPU ${Math.round(p.cpu)}% · xotira ${core.fmtBytes(p.memory)} · ${core.fmtDuration(p.uptime)}\n` : '') +
    `Restartlar: ${p.restarts}` + (p.unstable ? ` (beqaror: ${p.unstable})` : '') +
    (p.cwd ? `\n📁 <code>${esc(p.cwd)}</code>` : '');
}

async function logsText(name) {
  const monitor = require('./monitor');
  const l = await monitor.logs(name, 25);
  if (!l) return "Jarayon topilmadi";
  const part = (title, t) => t.error ? `${title}: ${esc(t.error)}` : `${title}:\n<pre>${esc((t.text || "bo'sh").slice(-1700))}</pre>`;
  return `📄 <b>${esc(name)}</b> — oxirgi loglar\n\n${part('⚠️ Xatolar', l.err)}\n\n${part('Chiqish', l.out)}`;
}

async function handle(u, { send, call, isAdmin }) {
  if (u.message && typeof u.message.text === 'string') {
    const text = u.message.text.trim().split('@')[0];
    if (text !== '/holat' && text !== '/server') return false;
    const chatId = String(u.message.chat.id);
    if (!isAdmin(chatId)) return false;
    const r = await statusText();
    await send(chatId, r.text, r.reply_markup ? { reply_markup: r.reply_markup } : {});
    return true;
  }

  const q = u.callback_query;
  if (!q || !String(q.data || '').startsWith('mon:')) return false;
  const chatId = String(q.message?.chat?.id || q.from.id);
  if (!isAdmin(chatId)) { await call('answerCallbackQuery', { callback_query_id: q.id, text: "Ruxsat yo'q" }); return true; }
  const monitor = require('./monitor');
  const [, act, idStr] = q.data.split(':');
  const msgId = q.message?.message_id;
  const edit = (text, reply_markup) => call('editMessageText', { chat_id: chatId, message_id: msgId, text, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup });

  if (act === 'list') {
    const r = await statusText();
    await call('answerCallbackQuery', { callback_query_id: q.id });
    await edit(r.text, r.reply_markup);
    return true;
  }

  const { procs } = await monitor.listProcs(0);
  const p = procs.find(x => x.ids.includes(Number(idStr)));
  if (!p) { await call('answerCallbackQuery', { callback_query_id: q.id, text: 'Jarayon topilmadi (pm2 dan o\'chirilgan bo\'lishi mumkin)', show_alert: true }); return true; }

  if (act === 'p') {
    await call('answerCallbackQuery', { callback_query_id: q.id });
    await edit(procText(p), procKeyboard(p, monitor.SELF_NAME));
  } else if (act === 'l') {
    await call('answerCallbackQuery', { callback_query_id: q.id });
    await send(chatId, await logsText(p.name));
  } else if (act === 's') {
    // To'xtatish — tasdiq so'raladi
    await call('answerCallbackQuery', { callback_query_id: q.id });
    await edit(`${procText(p)}\n\n❓ <b>${esc(p.name)}</b> to'xtatilsinmi? To'xtatilgan jarayon haqida ogohlantirish kelmaydi.`,
      { inline_keyboard: [[{ text: "⏹ Ha, to'xtatish", callback_data: cb('S', p) }, { text: '⬅ Bekor', callback_data: cb('p', p) }]] });
  } else if (act === 'r' || act === 'S' || act === 'u') {
    const what = { r: 'restart', S: 'stop', u: 'start' }[act];
    await call('answerCallbackQuery', { callback_query_id: q.id, text: 'Bajarilmoqda…' });
    const r = await monitor.action(p.name, what);
    const label = { restart: 'qayta ishga tushirildi', stop: "to'xtatildi", start: 'yoqildi' }[what];
    if (!r.ok) { await send(chatId, `⚠️ ${esc(p.name)}: ${esc(r.error || 'xato')}`); return true; }
    // Holatni yangilab ko'rsatamiz (restart bo'lsa pm2 ga 2 soniya beramiz)
    await new Promise(res => setTimeout(res, what === 'stop' ? 500 : 2000));
    const fresh = (await monitor.listProcs(0)).procs.find(x => x.name === p.name) || p;
    const text = `✅ <b>${esc(p.name)}</b> ${label}\n\n${procText(fresh)}`;
    // /holat menyusida xabarning o'zi yangilanadi; ogohlantirish xabari esa o'zgarmaydi — yangi xabar
    const fromMenu = JSON.stringify(q.message?.reply_markup || {}).includes('mon:list:0');
    if (fromMenu) await edit(text, procKeyboard(fresh, monitor.SELF_NAME));
    else await send(chatId, text, { reply_markup: procKeyboard(fresh, monitor.SELF_NAME) });
  } else {
    await call('answerCallbackQuery', { callback_query_id: q.id });
  }
  return true;
}

// Admin chatlarida buyruqlar menyusi ("/" bosilganda ko'rinadi)
async function registerCommands(adminIds) {
  if (!process.env.BOT_TOKEN || !adminIds.length) return;
  const call = (method, body) => fetch(`https://api.telegram.org/bot${process.env.BOT_TOKEN}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }).catch(() => null);
  const commands = [
    { command: 'holat', description: 'Server va saytlar/botlar holati' },
    { command: 'qarzdorlar', description: "Muddati o'tganlar" },
    { command: 'yaqin', description: "7 kun ichida to'lashi keraklar" },
    { command: 'xabar', description: 'Mijozlarga xabar yuborish' },
  ];
  for (const id of adminIds) await call('setMyCommands', { commands, scope: { type: 'chat', chat_id: id } });
}

module.exports = { handle, alertKeyboard, registerCommands };
