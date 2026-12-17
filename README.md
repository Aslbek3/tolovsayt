# Server to'lovlari tizimi

Telegram bot va veb saytlaringizni sotib olgan mijozlar oylik server to'lovini shu sayt orqali qiladi.

## Qanday ishlaydi

1. **Siz (admin)** `/admin` panelda mijoz qo'shasiz (ism, telefon, parol) va unga xizmatlarini (bot yoki sayt, oylik narx, to'langan muddat) biriktirasiz.
2. **Mijoz** saytga telefon + parol bilan kiradi, o'z bot/saytlarini va qolgan kunlarni ko'radi.
3. Mijoz **"To'lash"** ni bosadi → necha oy tanlaydi → kartangizga pul o'tkazadi → **chek rasmini yuklaydi**.
4. Chek **Telegramingizga** keladi, ostida **✅ Tasdiqlash / ❌ Rad etish** tugmalari bor (yoki admin panelda).
5. Tasdiqlasangiz muddat **avtomatik uzayadi**, to'xtagan bo'lsa bot **avtomatik yoqiladi**, mijozga Telegramda xabar boradi.
6. Har kuni soat **10:00** da tizim:
   - muddati yaqinlashganlarga eslatma yuboradi (standart: 5, 3, 1 kun oldin va tugagan kuni),
   - muddati o'tganlarga ogohlantirish yuboradi,
   - muddat o'tib **N kun** (standart 3) to'lanmasa — botni **avtomatik to'xtatadi** (siz yozgan buyruq bilan, masalan `pm2 stop shop_bot`).

Bot buyruqlari (admin chatda): `/qarzdorlar`, `/yaqin`.

---

## VPS ga o'rnatish (Ubuntu)

### 1. Node.js va pm2
```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs build-essential nginx
sudo npm install -g pm2
```

### 2. Loyihani joylash
Papkani serverga yuklang (masalan `scp` yoki WinSCP bilan) `/home/USER/obuna-tolov` ga, keyin:
```bash
cd ~/obuna-tolov
npm install
cp .env.example .env
nano .env      # qiymatlarni to'ldiring
```

### 3. Telegram bot
1. [@BotFather](https://t.me/BotFather) da yangi bot yarating (masalan `@myserver_pay_bot`), tokenni `.env` dagi `BOT_TOKEN` ga yozing.
2. Saytni ishga tushiring (4-qadam), botga `/start` yozing — bot sizga **chat ID** ni aytadi.
3. Shu raqamni `.env` dagi `ADMIN_CHAT_ID` ga yozib, `pm2 restart obuna` qiling.

### 4. Ishga tushirish
```bash
pm2 start src/app.js --name obuna
pm2 save
pm2 startup     # chiqqan buyruqni nusxalab bajaring (server qayta yonganda avto ishga tushadi)
```

### 5. Domen + HTTPS (nginx)
`/etc/nginx/sites-available/obuna`:
```nginx
server {
    server_name pay.sizningdomen.uz;
    client_max_body_size 10M;
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```
```bash
sudo ln -s /etc/nginx/sites-available/obuna /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d pay.sizningdomen.uz
```
HTTPS ishlagach `.env` da `COOKIE_SECURE=true` qiling va `pm2 restart obuna`.

---

## Avto to'xtatish buyruqlari

Har bir xizmat sahifasida "To'xtatish" va "Yoqish" buyruqlarini yozasiz. Xavfsizlik uchun **faqat pm2 andozasi** qabul qilinadi va u shell'siz bajariladi:

| To'xtatish | Yoqish |
|---|---|
| `pm2 stop shop_bot` | `pm2 start shop_bot` |

`restart` va `reload` ham mumkin. Nom faqat pm2 ro'yxatida bor jarayon bo'lishi kerak.

Boshqa Linux userlardagi botlar uchun root yozgan tor yordamchi ham qabul qilinadi: `sudo /usr/local/bin/vps-suspend stop NOM` (sudoers'da faqat shu fayl ruxsat etilgan). Ruxsat etilgan dasturlar ro'yxati: `SVC_CMD_BINS` (vergul bilan, standart `/usr/local/bin/vps-suspend`). Argumentlar faqat oddiy so'zlar, `sudo -n` bilan shell'siz bajariladi. Buyruq bo'sh qolsa, monitoringdagi pm2 nomi bo'yicha to'xtatiladi/yoqiladi.

Nega cheklangan: ilgari bu maydon erkin bash buyrug'i edi. Admin paroli o'g'irlansa, panel orqali serverda istalgan buyruqni bajarish mumkin edi. Endi panel buzilsa ham faqat pm2 jarayonlarini to'xtatish/yoqish mumkin.

Eski erkin buyruqlar (systemctl, docker) kerak bo'lsa, faqat serverdagi panel `.env` fayliga `ALLOW_SHELL_CMDS=1` yozing (paneldan bu faylni o'zgartirib bo'lmaydi). Tavsiya: barcha botlarni panel foydalanuvchisining pm2'siga ko'chiring va panelga parolsiz `sudo` bermang. Monitoring sahifasidagi "Xavfsizlik" kartasi panel root'mi, parolsiz sudo bormi va andozaga mos kelmagan buyruqlarni ko'rsatadi.

Buyruq natijasi xizmat sahifasida "Oxirgi buyruq natijasi" bo'limida ko'rinadi. Xato bo'lsa Telegramga ham xabar keladi.

---

## Server monitoringi (`/admin/monitor`)

Panelning **Monitoring** bo'limida serverdagi barcha pm2 jarayonlari (sayt va botlar) ko'rinadi: ishlayaptimi, CPU, xotira, ishlash vaqti, restartlar soni, oxirgi loglar. Har bir jarayonni shu yerdan 🔄 qayta ishga tushirish, ⏹ to'xtatish, ▶ yoqish mumkin. Sahifa har 10 soniyada o'zi yangilanadi. Yuqorida server CPU, RAM va disk bandligi.

- **Xizmatni bog'lash:** xizmat sahifasidagi "Monitoring" bo'limida pm2 nomini yozing (bo'sh qolsa `pm2 stop shop_bot` kabi buyruqdan o'zi oladi). Sayt bo'lsa manzilini ham yozing — har 2 daqiqada ochib ko'riladi (`MONITOR_HTTP_INTERVAL`, soniya). pm2 holati har 30 soniyada (`MONITOR_INTERVAL`).
- **Sayt va server holati bir xil:** serverda ishlayotgan, lekin saytda "to'xtatilgan" turgan xizmat 2 ketma-ket tekshiruvdan keyin avtomatik "faol" qilinadi va adminga xabar keladi (muddati o'tgan bo'lsa, kunlik tekshiruvda yana to'xtatiladi). "Xizmatlar" ro'yxatida har birining serverdagi holati ham ko'rinadi.
- **Telegram ogohlantirishlari:** jarayon to'xtasa/yiqilsa, pm2 uni qayta-qayta yoqayotgan bo'lsa (crash), sayt 2 daqiqa ochilmasa, xotira/CPU/disk chegaradan oshsa — adminga xabar (xato logining oxiri va 🔄/📄 tugmalari bilan). Tuzalganda yana bir xabar. To'lov uchun to'xtatilgan xizmatlar haqida xabar kelmaydi.
- **Avto-restart:** tushib qolgan jarayon avtomatik qayta ishga tushiriladi (soatiga ko'pi bilan 3 marta).
- **Mijozga xabar:** avto-restart yordam bermasa, mijozga "texnik ishlar olib borilmoqda", tiklanganda "yana ishlayapti" xabari boradi.
- **Botdan:** admin chatda `/holat` — barcha jarayonlar holati, tanlab restart, to'xtatish, oxirgi loglarni ko'rish.
- **.env tahrirlash:** har bir jarayon yonidagi 🔑 tugmasi — bot papkasidagi `.env` (token, kalitlar) serverga kirmasdan o'zgartiriladi. Maxfiy qiymatlar (TOKEN, KEY, PASSWORD, SECRET...) brauzerga yuborilmaydi: bo'sh qoldirilsa eskisi saqlanadi. Saqlagach bot restart qilinadi, eski nusxa `.env.bak` da, o'zgargan kalit nomlari adminlarga Telegramda.
- **Mijoz kabineti:** mijoz xizmat kartasidagi "⚙️ Holat, restart va loglar" orqali faqat o'z botining holatini ko'radi, uni qayta ishga tushiradi (daqiqada 1 marta, faqat to'langan xizmat) va oxirgi loglarini o'qiydi. Admin xabardor qilinadi. Xizmat sahifasida har xizmat uchun o'chirib qo'yish mumkin.
- Sozlamalar (yoqish/o'chirish, chegaralar, e'tiborsiz jarayonlar) Monitoring sahifasining pastida.

`.env` (ixtiyoriy): `PM2_BIN` — pm2 to'liq yo'li (PATH da bo'lmasa), `MONITOR_INTERVAL=60` — tekshiruv oralig'i (soniya), `MONITOR_DISABLED=1` — o'chirish. Panel pm2 jarayonlarni ishga tushirgan foydalanuvchi nomidan ishlashi kerak (bir xil `pm2 list`).

---

## Foydali
- Ma'lumotlar bazasi: `data/db.sqlite`. Har kuni 03:00 da avtomatik nusxa `data/backups/` ga olinadi (oxirgi 14 kun). Bu nusxalar shu serverda turadi — vaqti-vaqti bilan boshqa joyga ham ko'chirib qo'ying.
- Testlar: `npm test` (vaqtinchalik bazada ishlaydi, haqiqiy bazaga tegmaydi).
- Admin sessiyasi 12 soat amal qiladi va serverda saqlanadi: "Chiqish" bosilganda eski cookie ham ishlamay qoladi.
- Mijoz parolini o'zgartirsangiz, mijoz barcha qurilmalardan chiqariladi.
- Cheklar: `uploads/` papkasida (ochiq emas, faqat admin ko'ra oladi).
- Loglar: `pm2 logs obuna`
- Admin panel: `https://pay.sizningdomen.uz/admin`

### Keyinchalik Payme / Click qo'shish
Merchant hisob ochganingizdan so'ng `billing.approvePayment()` funksiyasini Payme/Click callback'idan chaqirish kifoya — qolgan hammasi (muddat uzaytirish, botni yoqish, xabar) tayyor.
