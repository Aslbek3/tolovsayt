// Testlarda haqiqiy pm2 o'rniga soxta pm2 (test/fixtures/fake-pm2) ishlatish.
const fs = require('fs');
const os = require('os');
const path = require('path');

function setup(procs = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-pm2-'));
  const state = path.join(dir, 'state.json');
  const log = path.join(dir, 'calls.log');
  fs.writeFileSync(state, JSON.stringify(procs));
  process.env.PM2_BIN = path.join(__dirname, 'fake-pm2');
  process.env.FAKE_PM2_STATE = state;
  process.env.FAKE_PM2_LOG = log;
  process.env.MONITOR_DISABLED = '1';
  return {
    get: () => JSON.parse(fs.readFileSync(state, 'utf8')),
    set: p => fs.writeFileSync(state, JSON.stringify(p)),
    calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []),
  };
}
module.exports = { setup };
