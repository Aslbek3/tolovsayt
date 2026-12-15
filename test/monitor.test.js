// Monitoring mantig'i testlari: node --test test/monitor.test.js (baza va pm2 kerak emas)
const test = require('node:test');
const assert = require('node:assert');
const core = require('../src/monitorCore');

const proc = (name, status, extra = {}) => ({ name, status, cpu: 0, memory: 50 * 1048576, restarts: 0, ...extra });

test('pm2 nomi buyruqdan olinadi', () => {
  assert.equal(core.pm2NameFromCmd('pm2 stop shop_bot'), 'shop_bot');
  assert.equal(core.pm2NameFromCmd('cd /srv && pm2 restart "my bot" && echo ok'), 'my bot');
  assert.equal(core.pm2NameFromCmd('pm2 start shop.js; pm2 save'), 'shop.js');
  assert.equal(core.pm2NameFromCmd('pm2 stop all'), null);
  assert.equal(core.pm2NameFromCmd('sudo systemctl stop shop'), null);
  assert.equal(core.pm2NameFromCmd(null), null);
});

test('jlist: maxfiy env chiqmaydi, cluster nusxalari yig\'iladi', () => {
  const now = 1_000_000;
  const list = [
    { name: 'a', pm_id: 0, pid: 10, monit: { cpu: 5, memory: 100 }, pm2_env: { status: 'online', pm_uptime: now - 5000, restart_time: 2, exec_mode: 'cluster_mode', BOT_TOKEN: 'secret', env: { X: 'y' } } },
    { name: 'a', pm_id: 1, pid: 11, monit: { cpu: 7, memory: 200 }, pm2_env: { status: 'errored', restart_time: 3, exec_mode: 'cluster_mode' } },
    { name: 'b', pm_id: 2, monit: {}, pm2_env: { status: 'stopped' } },
  ];
  const out = core.normalizeList(list, now);
  assert.equal(out.length, 2);
  const a = out[0];
  assert.deepEqual([a.cpu, a.memory, a.restarts, a.status, a.mode], [12, 300, 5, 'errored', 'cluster']);
  assert.ok(!JSON.stringify(out).includes('secret'));
  assert.equal(out[1].uptime, 0);
});

test('tushib qolsa bir marta, tiklansa bir marta xabar', () => {
  let st = {};
  let r = core.evaluate(st, [proc('bot', 'online')]);
  assert.equal(r.events.length, 0);
  r = core.evaluate(r.state, [proc('bot', 'errored')]);
  assert.deepEqual(r.events.map(e => e.type), ['down']);
  r = core.evaluate(r.state, [proc('bot', 'errored')]);
  assert.equal(r.events.length, 0, 'takrorlanmaydi');
  r = core.evaluate(r.state, [proc('bot', 'online')]);
  assert.deepEqual(r.events.map(e => e.type), ['up']);
});

test("to'lov uchun to'xtatilgan va qo'lda to'xtatilgan jarayonlar haqida xabar yo'q", () => {
  let r = core.evaluate({ bot: { status: 'online', restarts: 0 } }, [proc('bot', 'stopped')], { quiet: new Set(['bot']) });
  assert.equal(r.events.length, 0);
  r = core.evaluate({ bot: { status: 'online', restarts: 0, manual: true } }, [proc('bot', 'stopped')]);
  assert.equal(r.events.length, 0);
  // yoqilgach "manual" belgisi o'chadi — keyingi tushishda xabar keladi
  r = core.evaluate(r.state, [proc('bot', 'online')]);
  r = core.evaluate(r.state, [proc('bot', 'stopped')]);
  assert.deepEqual(r.events.map(e => e.type), ['down']);
});

test("pm2 o'zi qayta yoqsa (crash) xabar, panel restarti va cooldown hisobga olinadi", () => {
  let r = core.evaluate({ bot: { status: 'online', restarts: 1 } }, [proc('bot', 'online', { restarts: 4 })], { now: 100 * 60000 });
  assert.deepEqual(r.events.map(e => [e.type, e.count]), [['restart', 3]]);
  r = core.evaluate(r.state, [proc('bot', 'online', { restarts: 5 })], { now: 101 * 60000 });
  assert.equal(r.events.length, 0, '10 daqiqa ichida takrorlanmaydi');
  r = core.evaluate({ bot: { status: 'online', restarts: 1, skipRestart: true } }, [proc('bot', 'online', { restarts: 2 })]);
  assert.equal(r.events.length, 0, 'panel restarti');
  assert.equal(r.state.bot.skipRestart, false);
});

test("ro'yxatdan yo'qolgan jarayon", () => {
  const r = core.evaluate({ old: { status: 'online', restarts: 0 } }, []);
  assert.deepEqual(r.events, [{ type: 'down', name: 'old', status: 'missing' }]);
  const r2 = core.evaluate(r.state, [proc('old', 'online')]);
  assert.deepEqual(r2.events.map(e => e.type), ['up']);
});

test('xotira va CPU chegaralari', () => {
  let r = core.evaluate({}, [proc('a', 'online', { memory: 600 * 1048576 })], { memMb: 500 });
  assert.deepEqual(r.events.map(e => e.type), ['mem']);
  r = core.evaluate(r.state, [proc('a', 'online', { memory: 600 * 1048576 })], { memMb: 500 });
  assert.equal(r.events.length, 0);
  let st = {};
  const evs = [];
  for (let i = 0; i < 4; i++) { r = core.evaluate(st, [proc('c', 'online', { cpu: 99 })], { cpuPct: 90, cpuPolls: 3 }); st = r.state; evs.push(...r.events); }
  assert.deepEqual(evs.map(e => e.type), ['cpu']);
});

test('sayt manzili: 2 marta ketma-ket xato bo\'lsa xabar', () => {
  const res = ok => [{ key: 'svc:1', label: 'Shop', url: 'https://x.uz', ok, error: ok ? null : 'timeout' }];
  let r = core.evaluateHttp({}, res(false));
  assert.equal(r.events.length, 0);
  r = core.evaluateHttp(r.state, res(false));
  assert.deepEqual(r.events.map(e => e.type), ['http_down']);
  r = core.evaluateHttp(r.state, res(false));
  assert.equal(r.events.length, 0);
  r = core.evaluateHttp(r.state, res(true));
  assert.deepEqual(r.events.map(e => e.type), ['http_up']);
});

test('disk, formatlar, manzil', () => {
  let d = core.evaluateDisk({}, 92, 90);
  assert.equal(d.events.length, 1);
  d = core.evaluateDisk(d.state, 93, 90);
  assert.equal(d.events.length, 0);
  assert.equal(core.evaluateDisk(d.state, 80, 90).state.alerted, false);
  assert.equal(core.fmtBytes(1536 * 1024), '1.5 MB');
  assert.equal(core.fmtDuration(3 * 3600e3 + 5 * 60e3), '3 soat 5 daq');
  assert.equal(core.normUrl('shop.uz'), 'https://shop.uz/');
  assert.equal(core.normUrl('javascript:alert(1)'), null);
  assert.equal(core.stripAnsi('\x1b[31mred\x1b[0m'), 'red');
});

test('"waiting restart" holatida ham crash-loop aniqlanadi', () => {
  const r = core.evaluate({ bot: { status: 'online', restarts: 2 } }, [proc('bot', 'waiting restart', { restarts: 3 })]);
  assert.deepEqual(r.events.map(e => e.type), ['restart']);
});
