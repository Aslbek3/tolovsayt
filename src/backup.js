// Kunlik baza zaxirasi: data/backups/db-YYYY-MM-DD.sqlite, oxirgi KEEP tasi saqlanadi.
// DIQQAT: bu nusxa shu serverning o'zida turadi. Server butunlay yo'qolsa ham saqlanib
// qolishi uchun data/backups papkasini vaqti-vaqti bilan boshqa joyga ko'chirib turing.
const fs = require('fs');
const path = require('path');
const { db, dbPath } = require('./db');
const { today } = require('./utils');

const KEEP = 14;
const dir = path.join(path.dirname(dbPath), 'backups');

async function backupNow() {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `db-${today()}.sqlite`);
  await db.backup(file);
  const old = fs.readdirSync(dir).filter(f => /^db-\d{4}-\d{2}-\d{2}\.sqlite$/.test(f)).sort().reverse().slice(KEEP);
  for (const f of old) fs.unlinkSync(path.join(dir, f));
  return file;
}

module.exports = { backupNow, dir };
