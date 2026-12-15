// Mini App: o'z botini boshqarish ekrani (#/manage/:id) — holat, qayta ishga tushirish, oxirgi loglar.
// app.js tomonidan kerak bo'lganda yuklanadi; yordamchilar (api, esc, toast...) argument sifatida keladi.
(function () {
  'use strict';

  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    var u = ['KB', 'MB', 'GB'], i = -1;
    do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
    return (n >= 100 ? n.toFixed(0) : n.toFixed(1)) + ' ' + u[i];
  }
  function fmtDuration(ms) {
    var s = Math.floor((Number(ms) || 0) / 1000);
    if (s < 60) return s + ' s';
    var m = Math.floor(s / 60);
    if (m < 60) return m + ' daq';
    var h = Math.floor(m / 60);
    if (h < 24) return h + ' soat ' + (m % 60) + ' daq';
    return Math.floor(h / 24) + ' kun ' + (h % 24) + ' soat';
  }

  window.MiniManage = function (id, h) {
    var root = h.root, esc = h.esc;
    var A = { icon: h.icon || function () { return ''; } };
    var lines = 100;
    var timer = null;
    var current = location.hash;

    function view(d) {
      var p = d.proc, st = p && p.status;
      var alive = st === 'online' || st === 'waiting restart' || st === 'launching';
      var v = d.service.status !== 'active' ? ['bad', '⛔', "To'xtatilgan", "To'lov qilinmagani uchun to'xtatilgan. To'lovdan keyin avtomatik yoqiladi."]
        : !p ? ['warn', '❔', "Ma'lumot yo'q", "Serverdan holatni olib bo'lmadi. Muammo bo'lsa admin bilan bog'laning."]
        : st === 'online' ? ['ok', '🟢', 'Ishlayapti', fmtDuration(p.uptime) + ' dan beri uzluksiz']
        : alive ? ['warn', '🟡', 'Qayta yonmoqda', 'Bir necha soniyadan keyin yangilang.']
        : ['bad', '🔴', 'Ishlamayapti', "Qayta ishga tushirib ko'ring. Yordam bermasa, admin bilan bog'laning."];
      var s = d.service;
      var html = '<main class="c-wrap">' +
        '<div class="c-head"><div><div class="hi">' + A.icon(s.type === 'sayt' ? 'globe' : 'bot') + (s.type === 'sayt' ? 'Sayt' : 'Bot') + '</div><div class="who">' + esc(s.name) + '</div></div>' +
        '<a class="icon-btn" href="#/" aria-label="Orqaga">' + A.icon('back') + '</a></div>' +
        '<div class="c-section"><div class="card cm-status cm-' + v[0] + '" style="margin-bottom:0">' +
          '<div class="cm-state"><span class="cm-dot"></span><b>' + v[2] + '</b></div>' +
          '<div class="muted small" style="margin-top:3px">' + esc(v[3]) + '</div>';
      if (p && st === 'online') {
        html += '<div class="kv cm-kv">' +
          '<div class="r"><span class="k">Xotira</span><span class="v">' + fmtBytes(p.memory) + '</span></div>' +
          '<div class="r"><span class="k">CPU</span><span class="v">' + p.cpu + '%</span></div>' +
          '<div class="r"><span class="k">Qayta ishga tushgan</span><span class="v">' + p.restarts + ' marta</span></div></div>';
      }
      if (s.status === 'active' && p) {
        html += '<button class="btn full" id="cmRestart"' + (d.waitSec ? ' disabled' : '') + '>' + A.icon('refresh') + 'Qayta ishga tushirish' + (d.waitSec ? ' (' + d.waitSec + ' s)' : '') + '</button>' +
          '<p class="muted micro" style="margin:8px 0 0">Bot javob bermay qolsa ishlating. Admin xabardor qilinadi.</p>';
      } else if (s.status !== 'active') {
        html += '<a class="btn full" href="#/pay/' + s.id + '">To\'lash</a>';
      }
      html += '</div></div>';
      if (d.logs) {
        html += '<div class="c-section"><div class="row between"><div class="cap" style="margin:0">Oxirgi loglar</div>' +
          '<button class="btn sm ghost" id="cmReload" type="button">⟳ Yangilash</button></div>';
        if (d.logs.err) html += '<div class="muted micro" style="margin:10px 0 4px">' + A.icon('alert') + ' Xatolar</div><pre class="mon-log mon-log-err cm-log">' + esc(d.logs.err) + '</pre>';
        html += '<div class="muted micro" style="margin:10px 0 4px">Chiqish</div><pre class="mon-log cm-log">' + esc(d.logs.out || "Bo'sh") + '</pre>';
        if (lines < 500) html += '<button class="btn sm ghost" id="cmMore" type="button" style="margin-top:8px">Ko\'proq ko\'rsatish</button>';
        html += '</div>';
      }
      html += '</main>' + h.tabbar('home');
      root.innerHTML = html;
      root.querySelectorAll('.cm-log').forEach(function (el) { el.scrollTop = el.scrollHeight; });

      var rb = document.getElementById('cmRestart');
      if (rb) rb.addEventListener('click', function () {
        var go = function () {
          rb.disabled = true; rb.classList.add('is-busy'); rb.textContent = 'Bajarilmoqda…';
          h.api('/tg/svc-restart', { serviceId: id }).then(function (r) {
            h.toast(r.ok ? 'Qayta ishga tushirildi' : (r.error || 'Xato'));
            load();
          }).catch(function () { h.toast("Xato. Qayta urinib ko'ring."); load(); });
        };
        if (h.tg && h.tg.showConfirm) h.tg.showConfirm(s.name + ' qayta ishga tushirilsinmi?', function (yes) { if (yes) go(); });
        else go();
      });
      var rl = document.getElementById('cmReload');
      if (rl) rl.addEventListener('click', function () { load(); });
      var more = document.getElementById('cmMore');
      if (more) more.addEventListener('click', function () { lines = 500; load(); });

      // Qayta ishga tushirishdan keyingi kutish vaqti tugaganda tugmani yangilash
      clearTimeout(timer);
      if (d.waitSec) timer = setTimeout(function () { if (location.hash === current) load(); }, d.waitSec * 1000 + 300);
    }

    function load() {
      return h.api('/tg/svc-status', { serviceId: id, lines: lines }).then(function (d) {
        if (location.hash !== current) return;
        if (!d.ok) { h.toast(d.error || 'Xato'); location.hash = '#/'; return; }
        view(d);
      }).catch(function () {
        if (location.hash !== current) return;
        h.toast("Ma'lumot yuklanmadi");
        location.hash = '#/';
      });
    }

    load();
  };
})();
