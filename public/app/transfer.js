// Telegram Mini App: "Boshqa mijozga o'tkazish" ekrani (#/transfer/:id).
// Asosiy app.js ga tegmaslik uchun alohida fayl: app.js window.MiniApp orqali yordamchilarni beradi
// va #/transfer/:id yo'lida window.MiniTransfer(id) ni chaqiradi.
(function () {
  'use strict';

  window.MiniTransfer = function (idStr) {
    var A = window.MiniApp;
    var root = document.getElementById('root');
    var session = A.getSession();
    var id = Number(idStr);
    var service = (session.services || []).find(function (x) { return x.id === id; });
    if (!service) { location.hash = '#/'; return; }
    var pending = session.pendingByService && session.pendingByService[service.id];
    var esc = A.esc;

    function head(title, back) {
      return '<div class="flow-head"><a class="back" href="' + back + '" aria-label="Orqaga">' + A.icon('back') + '</a><h1>' + title + '</h1></div>' +
        '<div class="c-svc"><div class="hd">' +
          '<div class="ico ' + (service.type === 'sayt' ? 'ico-site' : 'ico-bot') + '">' + A.icon(service.type === 'sayt' ? 'globe' : 'bot') + '</div>' +
          '<div class="nm"><b>' + esc(service.name) + '</b><div class="sub">' + A.fmtDate(service.paid_until) + ' gacha to\'langan</div></div>' +
        '</div></div>';
    }

    function notice(tone, ic, title, body) {
      return '<div class="c-notice ' + tone + '" style="margin-top:16px"><span class="ic">' + ic + '</span>' +
        '<div class="bd"><b>' + title + '</b>' + body + '</div></div>';
    }

    function renderForm(phone, error) {
      var html = '<main class="c-wrap flow">' + head("Boshqa mijozga o'tkazish", '#/');
      if (pending) {
        html += notice('warn', A.icon('clock'), "Hozircha o'tkazib bo'lmaydi",
          "Bu xizmat bo'yicha chek tekshirilmoqda. Admin ko'rib chiqishini kuting, so'ng o'tkazing.");
        root.innerHTML = html + '</main>';
        return;
      }
      html += notice('info', A.icon('swap'), 'Qanday ishlaydi',
        "Xizmat to'langan muddati bilan birga boshqa mijozning kabinetiga o'tadi. Keyingi to'lovlar undan bo'ladi. " +
        'Qabul qiluvchi saytda hisobga ega bo\'lishi shart.');
      if (error) html += '<div class="alert error">' + esc(error) + '</div>';
      html += '<form class="card" id="tr-form">' +
          '<label for="tr-phone" style="margin-top:0">Qabul qiluvchining telefon raqami</label>' +
          '<input id="tr-phone" type="tel" name="phone" inputmode="tel" autocomplete="off" placeholder="+998 90 123 45 67" required value="' + esc(phone || '') + '">' +
          '<button class="btn full" type="submit">Davom etish</button>' +
        '</form></main>';
      root.innerHTML = html;

      var form = document.getElementById('tr-form');
      form.addEventListener('submit', async function (e) {
        e.preventDefault();
        var btn = form.querySelector('button');
        var value = form.phone.value;
        btn.disabled = true; btn.textContent = 'Tekshirilmoqda…';
        try {
          var r = await A.api('/tg/transfer/check', { service_id: service.id, phone: value });
          if (!r.ok) return renderForm(value, r.error);
          renderConfirm(value, r.to);
        } catch (err) {
          renderForm(value, (err.data && err.data.error) || "Xato yuz berdi, qaytadan urinib ko'ring");
        }
      });
    }

    function renderConfirm(phone, to) {
      var html = '<main class="c-wrap flow">' + head('Tasdiqlash', '#/transfer/' + service.id) +
        '<div class="c-section" style="margin-top:16px"><div class="cap">Kimga o\'tadi</div><div class="kv">' +
          '<div class="r"><span class="k">Mijoz</span><span class="v">' + esc(to.name) + '</span></div>' +
          '<div class="r"><span class="k">Telefon</span><span class="v">' + esc(to.phone) + '</span></div>' +
        '</div></div>' +
        notice('warn', A.icon('alert'), "Diqqat, buni ortga qaytarib bo'lmaydi",
          '"' + esc(service.name) + '" ' + esc(to.name) + " ga o'tadi. Qaytarib olish uchun u sizga o'zi qayta o'tkazishi kerak bo'ladi.") +
        '<button class="btn red full" id="tr-yes" type="button">Ha, o\'tkazaman</button>' +
        '<button class="btn ghost full" id="tr-no" type="button" style="margin-top:10px">Bekor qilish</button>' +
        '</main>';
      root.innerHTML = html;

      document.getElementById('tr-no').addEventListener('click', function () { location.hash = '#/'; });
      var yes = document.getElementById('tr-yes');
      yes.addEventListener('click', async function () {
        yes.disabled = true; yes.textContent = "O'tkazilmoqda…";
        try {
          var r = await A.api('/tg/transfer', { service_id: service.id, phone: phone });
          if (!r.ok) return renderForm(phone, r.error);
          await A.reload();
          A.toast('"' + service.name + '" ' + r.to.name + " ga o'tkazildi");
          location.hash = '#/';
        } catch (err) {
          renderForm(phone, (err.data && err.data.error) || "Xato yuz berdi, qaytadan urinib ko'ring");
        }
      });
    }

    renderForm('');
  };
})();
