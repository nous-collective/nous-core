// ====================================================================
// FACEBOOK GRUP - SON 1 GÜN İLAN SAYACI (KESİN SAYIM)
// ====================================================================
// NASIL KULLANILIR:
//   1) Chrome'da Facebook grubunu aç (oturum açık olmalı)
//   2) F12 -> Console sekmesi
//   3) Bu dosyanın TAMAMINI yapıştırıp Enter'a bas
//   4) Script otomatik kaydırır, Facebook'un GraphQL yanıtlarını yakalar
//      ve sayfada sağ üstte canlı sayaç gösterir. Bittiğinde "BİTTİ"
//      yazar. Sonucu da console'a basar.
// ====================================================================

(async () => {
  const ONE_DAY_SECONDS = 24 * 60 * 60;
  const nowSec = Math.floor(Date.now() / 1000);
  const cutoff = nowSec - ONE_DAY_SECONDS;

  // Sonuç deposu: id -> { ts, src }
  const posts = new Map();

  // ================= 1) GraphQL YAKALAMA =================
  // Facebook gönderileri kendi /api/graphql/ API'sinden yükler.
  // Yanıtlarda creation_time (kesin UNIX zamanı) ve post_id bulunur.
  const captureGraphql = (url, text) => {
    if (!url || !text || !url.includes('/api/graphql/')) return;
    if (text.length > 2000000) return;
    try {
      const walk = (node, depth) => {
        if (!node || typeof node !== 'object' || depth > 45) return;
        if (Array.isArray(node)) {
          for (const item of node) walk(item, depth + 1);
          return;
        }
        const rawId = node.top_level_post_id || node.ft_ent_identifier || node.post_id || node.story_fbid || node.subscription_target_id;
        if (rawId && String(rawId).length >= 8) {
          const ts = Number(node.creation_time || node.publish_time || 0);
          if (ts > 0) {
            const id = String(rawId);
            if (!posts.has(id)) posts.set(id, { ts, src: 'graphql' });
          }
        }
        for (const key of Object.keys(node)) {
          const val = node[key];
          if (val && typeof val === 'object') walk(val, depth + 1);
        }
      };
      const lines = text.replace(/^for\s*\(;;\)\s*/, '').split('\n');
      for (const line of lines) {
        const t = line.trim();
        if (!t) continue;
        try { walk(JSON.parse(t), 0); } catch (_) {}
      }
    } catch (_) {}
  };

  // XHR intercept (eski yöntem)
  try {
    const origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function() {
      this.__cntUrl = arguments[1] || '';
      const origSend = this.send;
      this.send = function() {
        try {
          this.addEventListener('readystatechange', () => {
            if (this.readyState === 4) captureGraphql(this.__cntUrl, this.responseText || '');
          });
        } catch (_) {}
        return origSend.apply(this, arguments);
      };
      return origOpen.apply(this, arguments);
    };
  } catch (_) {}

  // fetch intercept (yeni yöntem)
  try {
    const origFetch = window.fetch;
    window.fetch = function(...args) {
      const p = origFetch.apply(this, args);
      try {
        const u = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
        if (String(u).includes('/api/graphql/')) {
          p.then(r => r.clone().text()).then(t => captureGraphql(String(u), t)).catch(() => {});
        }
      } catch (_) {}
      return p;
    };
  } catch (_) {}

  // ================= 2) DOM TOPLAMA =================
  // data-ft kökleri: id + page_insights.publish_time KESİN eşleşme
  // abbr[data-store*="time"]: zaman damgası (container'dan id ile eşleştirilir)
  const collectDom = () => {
    let added = 0;
    try {
      document.querySelectorAll('[data-ft*="top_level_post_id"]').forEach(el => {
        try {
          const j = JSON.parse((el.getAttribute('data-ft') || '').replace(/&quot;/g, '"'));
          const id = String(j.top_level_post_id || j.ft_ent_identifier || '');
          if (id.length >= 8) {
            let ts = 0;
            const pi = j.page_insights;
            if (pi) {
              for (const key of Object.keys(pi)) {
                const pt = pi[key] && pi[key].post_context && pi[key].post_context.publish_time;
                if (pt) { ts = Number(pt); break; }
              }
            }
            if (ts > 0 && !posts.has(id)) { posts.set(id, { ts, src: 'dom' }); added++; }
          }
        } catch (_) {}
      });
    } catch (_) {}

    try {
      document.querySelectorAll('abbr[data-store*="time"]').forEach(el => {
        try {
          const j = JSON.parse(el.getAttribute('data-store'));
          if (!j || !j.time) return;
          const root = el.closest('[data-ft*="top_level_post_id"], [role="article"]');
          let id = null;
          if (root && root.getAttribute) {
            const dft = root.getAttribute('data-ft');
            if (dft) {
              try { id = String(JSON.parse(dft.replace(/&quot;/g, '"')).top_level_post_id || ''); } catch (_) {}
            }
          }
          if (!id || id.length < 8) return;
          const ts = Number(j.time);
          if (ts > 0 && !posts.has(id)) { posts.set(id, { ts, src: 'abbr' }); added++; }
        } catch (_) {}
      });
    } catch (_) {}

    return added;
  };

  // ================= 3) KAYDIRMA =================
  const scrollToBottom = () => {
    try {
      const feed = document.querySelector('div[role="feed"]');
      if (feed && feed.lastElementChild) {
        feed.lastElementChild.scrollIntoView({ behavior: 'instant', block: 'end' });
      }
    } catch (_) {}
    window.scrollTo(0, document.body.scrollHeight);
    const se = document.scrollingElement || document.documentElement;
    se.scrollTop = se.scrollHeight;
  };

  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // ================= 4) PANEL =================
  const panel = document.createElement('div');
  panel.style.cssText = 'position:fixed;top:12px;right:12px;z-index:999999;background:#fff;color:#1a1a1a;' +
    'border:2px solid #1877f2;border-radius:10px;padding:12px 16px;font:600 14px/1.5 Segoe UI,Arial;' +
    'box-shadow:0 4px 20px rgba(0,0,0,.25);max-width:320px;';
  panel.innerHTML = '<div style="font-size:13px;color:#65676b;margin-bottom:4px;">📊 1 Gün İlan Sayacı</div>' +
    '<div id="cntStatus">Başlatılıyor...</div>';
  document.body.appendChild(panel);
  const status = panel.querySelector('#cntStatus');
  const setStatus = (html) => { status.innerHTML = html; };

  // ================= 5) TARAMA DÖNGÜSÜ =================
  console.log('[SAYAC] Tarama başladı. Son 1 gün sınırı: ' + new Date(cutoff * 1000).toLocaleString('tr-TR'));
  console.log('[SAYAC] UYARI: Sıralama karışık olabilir; feed SONUNA kadar taranacak.');
  setStatus('Taranıyor... <span style="color:#65676b">(sayfa kaydırılıyor)</span>');

  let round = 0;
  let noNewRounds = 0;
  let noScrollGrowthRounds = 0;
  let prevScrollH = 0;
  const MAX_ROUNDS = 120;
  const STOP_ROUNDS = 6; // üst üste kaç tur hiç yeni veri gelirse dur

  for (round = 1; round <= MAX_ROUNDS; round++) {
    const before = posts.size;
    scrollToBottom();
    await sleep(2600);
    collectDom();
    const added = posts.size - before;

    if (added === 0) noNewRounds++; else noNewRounds = 0;

    // Sayfa artık uzamıyorsa feed sonuna ulaşılmış demektir (ek güvence)
    const scH = (document.scrollingElement || document.documentElement).scrollHeight;
    if (scH <= prevScrollH) noScrollGrowthRounds++; else { noScrollGrowthRounds = 0; prevScrollH = scH; }

    const recent = [...posts.values()].filter(p => p.ts >= cutoff).length;
    setStatus('Taranıyor (tur ' + round + '/' + MAX_ROUNDS + ')<br>' +
      'Son 1 gün: <b style="color:#1877f2;font-size:18px;">' + recent + '</b> ilan<br>' +
      '<span style="color:#65676b;font-size:12px;">toplam görünen: ' + posts.size + ' | bu tur: +' + added + '</span>');
    console.log('[SAYAC] Tur ' + round + ': +' + added + ' yeni (toplam ' + posts.size + ', 1 gün: ' + recent + ')');

    // Durdurma: feed gerçekten sona ulaştı (6 tur hiç yeni gönderi YOK)
    if (noNewRounds >= STOP_ROUNDS || (noScrollGrowthRounds >= 8 && noNewRounds >= 3)) break;
  }

  // ================= 6) SONUÇ =================
  const all = Array.from(posts.values());
  const recentPosts = all.filter(p => p.ts >= cutoff);
  const oldPosts = all.filter(p => p.ts < cutoff);

  const bySrc = {};
  all.forEach(p => { bySrc[p.src] = (bySrc[p.src] || 0) + 1; });

  console.log('%c=========================================', 'color:#1877f2;font-weight:bold');
  console.log('%c  SONUÇ: Son 1 gün içinde atılan ilan sayısı', 'color:#1877f2;font-size:14px;font-weight:bold');
  console.log('%c=========================================', 'color:#1877f2;font-weight:bold');
  console.log('  ✅ SON 1 GÜN (24 saat):', recentPosts.length, 'İLAN');
  console.log('  Toplam görünen gönderi:', all.length);
  console.log('  1 günden eski:', oldPosts.length);
  console.log('  Kaynaklar:', JSON.stringify(bySrc));
  console.log('  Zaman aralığı:', new Date(cutoff * 1000).toLocaleString('tr-TR'), '→', new Date(nowSec * 1000).toLocaleString('tr-TR'));

  if (recentPosts.length > 0) {
    console.log('%c  Son 1 gün ilanları (en yeni önce):', 'color:#65676b');
    recentPosts
      .sort((a, b) => b.ts - a.ts)
      .forEach((p, i) => {
        console.log('   ' + (i + 1) + '. [' + new Date(p.ts * 1000).toLocaleString('tr-TR') + '] ' + p.id + ' (' + p.src + ')');
      });
  }

  setStatus('✅ <b style="font-size:20px;color:#2ecc71;">BİTTİ: ' + recentPosts.length + ' ilan</b> ' +
    '(son 1 gün)<br><span style="color:#65676b;font-size:12px;">toplam görünen: ' + all.length +
    '<br>kaynaklar: ' + JSON.stringify(bySrc) + '<br>tur sayısı: ' + round + '</span>');
  panel.style.borderColor = '#2ecc71';
  console.log('[SAYAC] Bitti. Sonuçlar yukarıda.');

  // Kesinlik notu: Feed sonuna kadar tarandıysa sonuç kesindir
  if (noNewRounds >= STOP_ROUNDS) {
    console.log('[SAYAC] Feed sonuna ulaşıldı (üst üste ' + noNewRounds + ' tur yeni gönderi gelmedi). Sayım tam.');
  } else {
    console.warn('[SAYAC] UYARI: Feed sonuna ulaşılmadan duruldu (tur limiti). Sonuç eksik olabilir.' +
      ' Sayfayı ?sorting_setting=CHRONOLOGICAL ile yeniden yükleyip tekrar çalıştırın.');
  }
})();
