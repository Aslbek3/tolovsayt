const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { token } = require('../utils');

const dir = path.join(__dirname, '..', '..', 'uploads');
fs.mkdirSync(dir, { recursive: true });

const allowed = ['.jpg', '.jpeg', '.png', '.webp', '.pdf'];

const upload = multer({
  storage: multer.diskStorage({
    destination: dir,
    filename: (req, file, cb) => cb(null, Date.now() + '_' + token(6) + path.extname(file.originalname).toLowerCase()),
  }),
  limits: { fileSize: 8 * 1024 * 1024, files: 1, fields: 10 },
  fileFilter: (req, file, cb) => {
    const ok = allowed.includes(path.extname(file.originalname).toLowerCase());
    cb(ok ? null : new Error('Faqat rasm (jpg, png, webp) yoki PDF yuklash mumkin'), ok);
  },
});

// Fayl haqiqatan rasm yoki PDF ekanini boshidagi baytlar (magic bytes) bo'yicha tekshiradi.
// Kengaytmani o'zgartirib boshqa turdagi faylni yuklashning oldini oladi.
function looksValid(filePath) {
  let buf;
  try {
    const fd = fs.openSync(filePath, 'r');
    buf = Buffer.alloc(12);
    fs.readSync(fd, buf, 0, 12, 0);
    fs.closeSync(fd);
  } catch { return false; }
  const ext = path.extname(filePath).toLowerCase();
  const hex = buf.toString('hex');
  if (ext === '.jpg' || ext === '.jpeg') return hex.startsWith('ffd8ff');
  if (ext === '.png') return hex.startsWith('89504e470d0a1a0a');
  if (ext === '.webp') return buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
  if (ext === '.pdf') return buf.toString('ascii', 0, 5) === '%PDF-';
  return false;
}

function removeFile(file) {
  if (file && file.path) { try { fs.unlinkSync(file.path); } catch { /* yo'q bo'lsa jim */ } }
}

module.exports = upload;
module.exports.looksValid = looksValid;
module.exports.removeFile = removeFile;
module.exports.dir = dir;
