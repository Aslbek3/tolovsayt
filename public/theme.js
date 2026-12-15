/* Yorug' / qorong'i mavzu. Boshlang'ich holatni sahifa boshidagi inline skript
   qo'yadi (partials/theme.ejs); bu fayl tugmalar va tizim o'zgarishini boshqaradi.
   - [data-theme-toggle]          — yorug' <-> qorong'i almashtiradi
   - [data-theme-set="system|light|dark"] — aniq tanlov (profil sahifasi)
   Telegram Mini App ichida "tizim" = Telegram'ning o'z mavzusi. */
(function () {
  'use strict';
  var root = document.documentElement;
  var KEY = 'theme';
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  var tg = window.Telegram && window.Telegram.WebApp;
  var inTg = !!(tg && tg.initData);

  function stored() {
    try { var v = localStorage.getItem(KEY); return v === 'dark' || v === 'light' ? v : null; } catch (e) { return null; }
  }
  function systemTheme() {
    if (inTg && tg.colorScheme) return tg.colorScheme === 'dark' ? 'dark' : 'light';
    return mq && mq.matches ? 'dark' : 'light';
  }
  function current() { return root.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'; }

  function syncUi() {
    var choice = stored() || 'system';
    var segs = document.querySelectorAll('[data-theme-set]');
    for (var i = 0; i < segs.length; i++) {
      var on = segs[i].getAttribute('data-theme-set') === choice;
      segs[i].classList.toggle('on', on);
      segs[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    var bg = getComputedStyle(root).getPropertyValue('--bg').trim() || (current() === 'dark' ? '#0a0c16' : '#f5f6fc');
    var metas = document.querySelectorAll('meta[data-theme-meta]');
    for (var j = 0; j < metas.length; j++) metas[j].setAttribute('content', bg);
    if (inTg) {
      try { tg.setHeaderColor && tg.setHeaderColor(bg); tg.setBackgroundColor && tg.setBackgroundColor(bg); } catch (e) {}
    }
  }

  function apply(animate) {
    var t = stored() || systemTheme();
    if (animate && t !== current()) {
      root.classList.add('theme-anim');
      setTimeout(function () { root.classList.remove('theme-anim'); }, 450);
    }
    root.setAttribute('data-theme', t);
    syncUi();
  }

  function set(v) {
    try {
      if (v === 'light' || v === 'dark') localStorage.setItem(KEY, v); else localStorage.removeItem(KEY);
    } catch (e) {}
    apply(true);
    try { tg && tg.HapticFeedback && tg.HapticFeedback.selectionChanged(); } catch (e) {}
  }

  document.addEventListener('click', function (e) {
    var t = e.target.closest && e.target.closest('[data-theme-toggle], [data-theme-set]');
    if (!t) return;
    e.preventDefault();
    if (t.hasAttribute('data-theme-toggle')) set(current() === 'dark' ? 'light' : 'dark');
    else set(t.getAttribute('data-theme-set'));
  });

  if (mq) {
    var onSys = function () { if (!stored()) apply(true); };
    if (mq.addEventListener) mq.addEventListener('change', onSys); else if (mq.addListener) mq.addListener(onSys);
  }
  if (inTg && tg.onEvent) tg.onEvent('themeChanged', function () { if (!stored()) apply(true); });

  window.Theme = { set: set, apply: apply, sync: syncUi };
  apply(false);
})();
