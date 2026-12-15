process.env.TZ = process.env.TZ || 'Asia/Tashkent';
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const path = require('path');
const express = require('express');
const cookieSession = require('cookie-session');
const cron = require('node-cron');
const helmet = require('helmet');
const { getSettings } = require('./db');
const utils = require('./utils');
const tg = require('./telegram');
const billing = require('./billing');
const backup = require('./backup');

if (!process.env.SESSION_SECRET || !process.env.ADMIN_PASSWORD) {
  console.error('❗ .env faylida SESSION_SECRET va ADMIN_PASSWORD ni to\'ldiring');
  process.exit(1);
}

const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));
app.set('trust proxy', 1);
app.disable('x-powered-by');

// Xavfsizlik sarlavhalari. CSP faqat frame-ancestors uchun: sahifani boshqa saytlar iframe
// ichiga joylab tugmalarni bosdira olmasin (clickjacking), lekin Telegram Mini App
// (web.telegram.org ichida ochiladi) ishlayversin. Inline skriptlar shablonlarda bor,
// shuning uchun script-src cheklanmagan.
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: helmet.contentSecurityPolicy.dangerouslyDisableDefaultSrc, // resurslar cheklanmaydi, faqat iframe
      frameAncestors: ["'self'", 'https://web.telegram.org', 'https://*.telegram.org'],
    },
  },
  frameguard: false, // X-Frame-Options Telegram Web'ni ham bloklaydi; frame-ancestors yetarli
  crossOriginEmbedderPolicy: false,
  referrerPolicy: { policy: 'same-origin' }, // admin "orqaga qaytish" Referer'ga tayanadi
  hsts: process.env.COOKIE_SECURE === 'true' ? { maxAge: 15552000 } : false,
}));

app.use(express.urlencoded({ extended: false, limit: '100kb' }));
app.use('/static', express.static(path.join(__dirname, '..', 'public')));
app.use(cookieSession({
  name: 'sid',
  keys: [process.env.SESSION_SECRET],
  maxAge: 30 * 24 * 3600 * 1000,
  sameSite: 'lax',
  httpOnly: true,
  secure: process.env.COOKIE_SECURE === 'true',
}));

// Har bir sahifa uchun umumiy o'zgaruvchilar
app.use((req, res, next) => {
  res.locals.settings = getSettings();
  res.locals.u = utils;
  res.locals.flash = req.session.flash || null;
  req.session.flash = null;
  res.locals.path = req.path;
  req.flash = (type, msg) => { req.session.flash = { type, msg }; };
  next();
});

app.use('/tg', require('./routes/tg').router);
app.get('/app', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'app', 'index.html')));
app.get('/admin-app', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'admin-app', 'index.html')));

// Sidebar'dagi monitoring belgisi uchun (oxirgi fon tekshiruvidagi muammolar soni)
app.use('/admin', (req, res, next) => { res.locals.monitorDown = require('./monitor').downCount(); next(); });
app.use('/admin', require('./routes/admin'));
app.use('/', require('./routes/client'));

app.use((req, res) => res.status(404).render('error', { title: 'Topilmadi', message: 'Sahifa topilmadi' }));
app.use((err, req, res, next) => {
  console.error(err);
  // Ichki xato matni foydalanuvchiga ko'rsatilmaydi — faqat logga yoziladi (pm2 logs)
  res.status(500).render('error', { title: 'Xato', message: "Server xatosi. Birozdan so'ng qayta urinib ko'ring." });
});

const PORT = Number(process.env.PORT || 3000);
app.listen(PORT, () => console.log(`✅ Sayt ishga tushdi: http://localhost:${PORT}`));

// Har kuni soat 10:00 da eslatmalar va avto to'xtatish
cron.schedule('0 10 * * *', () => billing.dailyCheck().catch(console.error), { timezone: 'Asia/Tashkent' });
// Har kuni 03:00 da bazaning zaxira nusxasi (data/backups, oxirgi 14 kun)
cron.schedule('0 3 * * *', () => backup.backupNow().then(f => console.log('💾 Zaxira:', f)).catch(e => {
  console.error('Zaxira xatosi:', e);
  tg.sendAdmin('⚠️ Bazani zaxiralashda xato: ' + utils.esc(e.message));
}), { timezone: 'Asia/Tashkent' });
// Ishga tushganda ham bir marta tekshirish
setTimeout(() => billing.dailyCheck().catch(console.error), 10000);

tg.startPolling();
// Server monitoringi: pm2 jarayonlari va sayt manzillarini fonda tekshirish
require('./monitor').start();
