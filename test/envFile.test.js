// .env tahrirlash: node --test test/envFile.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const env = require('../src/envFile');

const SAMPLE = `# Bot sozlamalari
BOT_TOKEN=123:abc
export ADMIN_ID=42
NAME="Mening bot" # izoh
EMPTY=
URL=https://x.uz/a?b=1 # izoh

PORT=3000
`;

test('parse: izoh, export, qo\'shtirnoq', () => {
  const kv = Object.fromEntries(env.parse(SAMPLE).filter(e => e.type === 'kv').map(e => [e.key, e.value]));
  assert.deepEqual(kv, { BOT_TOKEN: '123:abc', ADMIN_ID: '42', NAME: 'Mening bot', EMPTY: '', URL: 'https://x.uz/a?b=1', PORT: '3000' });
});

test("apply: faqat o'zgargan qator yangilanadi, qolgani aynan saqlanadi", () => {
  const out = env.apply(env.parse(SAMPLE), { set: { BOT_TOKEN: '999:zzz', ADMIN_ID: '42', NEW_KEY: 'a b "c"' }, remove: ['PORT'] });
  assert.equal(out, `# Bot sozlamalari
BOT_TOKEN=999:zzz
export ADMIN_ID=42
NAME="Mening bot" # izoh
EMPTY=
URL=https://x.uz/a?b=1 # izoh

NEW_KEY="a b \\"c\\""
`);
  const back = Object.fromEntries(env.parse(out).filter(e => e.type === 'kv').map(e => [e.key, e.value]));
  assert.equal(back.NEW_KEY, 'a b "c"');
});

test('qiymatdagi yangi qator va # xavfsiz yoziladi', () => {
  const out = env.apply([], { set: { A: 'x\ny', B: 'p#q w' } });
  const back = Object.fromEntries(env.parse(out).filter(e => e.type === 'kv').map(e => [e.key, e.value]));
  assert.deepEqual(back, { A: 'x\ny', B: 'p#q w' });
  assert.equal(out.split('\n').length, 3, 'qiymat bir qatorda qoladi');
});

test('maxfiy kalitlar va niqob', () => {
  for (const k of ['BOT_TOKEN', 'API_KEY', 'DB_PASSWORD', 'JWT_SECRET', 'DATABASE_URL']) assert.ok(env.isSecret(k), k);
  for (const k of ['PORT', 'ADMIN_ID', 'NAME']) assert.ok(!env.isSecret(k), k);
  assert.ok(!env.mask('123456:ABCDEFsecret').includes('ABCDEF'));
  assert.ok(env.KEY_RE.test('MY_KEY1') && !env.KEY_RE.test('1BAD') && !env.KEY_RE.test('A B'));
});

test('write: atomar, .bak nusxa, ruxsatlar saqlanadi', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'envt-'));
  const f = path.join(dir, '.env');
  fs.writeFileSync(f, 'A=1\n', { mode: 0o640 });
  env.write(f, 'A=2\n');
  assert.equal(fs.readFileSync(f, 'utf8'), 'A=2\n');
  assert.equal(fs.readFileSync(f + '.bak', 'utf8'), 'A=1\n');
  assert.equal(fs.statSync(f).mode & 0o777, 0o640);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['.env', '.env.bak']);
  assert.equal(env.envPath('relative/dir'), null);
  fs.rmSync(dir, { recursive: true });
});
