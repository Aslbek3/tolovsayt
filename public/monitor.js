// /admin/monitor — jonli bo'lakni har 10 soniyada yangilaydi (sahifa ko'rinib turganda).
(function () {
  var box = document.getElementById('monLiveBox');
  var dot = document.getElementById('monLive');
  if (!box) return;
  var src = box.getAttribute('data-src');
  var busy = false;

  function refresh() {
    if (busy || document.hidden) return;
    busy = true;
    fetch(src, { credentials: 'same-origin', headers: { 'Accept': 'text/html' } })
      .then(function (r) {
        // Sessiya tugagan bo'lsa login sahifasiga yo'naltirilgan bo'ladi
        if (!r.ok || r.redirected) throw new Error('http');
        return r.text();
      })
      .then(function (html) { box.innerHTML = html; if (dot) dot.classList.remove('off'); })
      .catch(function () { if (dot) dot.classList.add('off'); })
      .then(function () { busy = false; });
  }

  setInterval(refresh, 10000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(); });
})();
