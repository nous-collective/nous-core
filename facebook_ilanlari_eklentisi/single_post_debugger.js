// ====================================================================
// FACEBOOK TEK İLAN SAĞLAM ÇEKİCİ (TEŞHİS ARACI)
// ====================================================================
// NASIL KULLANILIR:
//   1) Facebook'ta bir ilanı aç (tek ilan sayfası) VEYA grup feed'inde dur
//   2) F12 -> Console -> bu scripti yapıştır -> Enter
//   3) Sonuç: kullanıcı adı, açıklama, fotoğraf linkleri, zaman ekrana yazılır
//   4) Ayrıca "📋 KOPYALA" butonuna basarsan veriyi panoya kopyalarsın
// ====================================================================

(async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // ---- Panel ----
  const panel = document.createElement('div');
  panel.style.cssText = 'position:fixed;top:12px;right:12px;z-index:999999;background:#fff;color:#1a1a1a;' +
    'border:2px solid #1877f2;border-radius:10px;padding:14px 16px;font:600 13px/1.5 Segoe UI,Arial;' +
    'box-shadow:0 4px 20px rgba(0,0,0,.25);max-width:340px;max-height:80vh;overflow:auto;';
  panel.innerHTML = '<div style="font-size:13px;color:#65676b;margin-bottom:4px;">🔍 Tek İlan Çekici</div>' +
    '<div id="st">Çalışıyor...</div>';
  document.body.appendChild(panel);
  const setSt = (h) => { panel.querySelector('#st').innerHTML = h; };

  // ============ 1) İLAN KÖKÜNÜ BUL ============
  const isSinglePostPage = /\/posts\/|\/permalink\/|\/share\/p\/|story_fbid=/.test(location.href);

  // data-ft kökleri (kesin ilan kartı, yorumlar data-ft taşımaz) -> ÖNCELİK
  const dataFtRoots = [];
  document.querySelectorAll('[data-ft*="top_level_post_id"]').forEach(el => {
    if (el.closest('[data-ft*="top_level_post_id"]') !== el) return; // yalnızca en dıştakiler
    if (dataFtRoots.includes(el)) return;
    dataFtRoots.push(el);
  });

  // Yedek adaylar: role=article (yorum kutusunu içeren/altında olanları ele) ve FeedUnit
  const candidates = [];

  const addCandidate = (el) => {
    if (!el || !el.querySelectorAll) return;
    try {
      if (el.closest('[data-ft*="top_level_post_id"]')) return; // data-ft kapsadıysa tekrar alma
      if (el.matches('[role="comment"], [aria-label*="yorum"], [aria-label*="comment"]')) return;
      if (el.closest('[role="comment"], [aria-label*="yorum"], [aria-label*="comment"]')) return;
      if (candidates.includes(el)) return;
      candidates.push(el);
    } catch (_) { candidates.push(el); }
  };

  document.querySelectorAll('[role="article"]').forEach(addCandidate);
  if (candidates.length === 0) {
    document.querySelectorAll('[data-pagelet*="FeedUnit"]').forEach(addCandidate);
  }

  // --- Kök seçimi ---
  let root = null;

  const scoreEl = (el) => {
    let s = 0;
    try {
      const text = (el.textContent || '').length;
      const dirs = el.querySelectorAll('[dir="auto"]').length;
      const imgs = el.querySelectorAll('img').length;
      const profileLinks = el.querySelectorAll('a[href*="/user/"], a[href*="profile.php"], a[href*="/people/"]').length;
      const hasPostLink = !!el.querySelector('a[href*="/posts/"], a[href*="story_fbid="], a[href*="permalink"]');
      s = (hasPostLink ? 30 : 0) + profileLinks * 10 + dirs * 5 + imgs * 2 + (text > 50 ? 2 : 0);
    } catch (_) {}
    return s;
  };

  // Önce data-ft köklerinden en iyisini seç (kesin ilan, yorum karışmaz)
  if (dataFtRoots.length) {
    let bestScore = -1;
    for (const c of dataFtRoots) {
      const s = scoreEl(c);
      if (s > bestScore) { bestScore = s; root = c; }
    }
  }

  // Data- yoksa article adaylarının en iyisini seç
  if (!root) {
    let bestScore = -1;
    for (const c of candidates) {
      const s = scoreEl(c);
      if (s > bestScore) { bestScore = s; root = c; }
    }
  }

  if (!root) {
    setSt('❌ İlan kartı bulunamadı. data-ft kökü: ' + dataFtRoots.length +
      ', article adayı: ' + candidates.length +
      '<br>Tek bir ilana <b>TIKLAYIP</b> açtıktan sonra scripti tekrar çalıştır.');
    console.warn('[TEŞHİS] İlan kartı bulunamadı. dataFt:', dataFtRoots.length, 'article:', candidates.length);
    return;
  }

  console.log('[TEŞHİS] İlan kartı seçildi. dataFt kökü:', dataFtRoots.length,
    '| article adayı:', candidates.length,
    '| Seçilen kart data-ft mi:', !!(root.matches && root.matches('[data-ft*="top_level_post_id"]')),
    '| role=article mi:', !!(root.matches && root.matches('[role="article"]')));

  // ============ 2) YAZAR ADI ============
  const extractAuthor = () => {
    // Profil linki olan başlıklar (h2/h3/strong)
    const isProfile = (a) => {
      const href = (a && a.getAttribute && a.getAttribute('href')) || '';
      if (!href || href === '#' || href.startsWith('javascript:')) return false;
      if (href.includes('/user/') || href.includes('profile.php') || href.includes('/people/')) return true;
      const bad = ['/groups/', '/posts/', '/permalink/', '/photo', '/videos/', '/watch/', '/reel/', '/share/',
        '/events/', '/media/', '/search/', '/hashtag/', '/stories/', '/login/', '/checkpoint/', '/settings/',
        '/notifications/', '/buy_sell_discussion/', '/about/', '/members/'];
      for (const b of bad) if (href.includes(b)) return false;
      try {
        const parts = new URL(href, location.href).pathname.split('/').filter(Boolean);
        if (parts.length === 1) return true;
      } catch (_) {}
      return false;
    };

    const candidates = [];
    root.querySelectorAll('h2, h3, h4, h5, strong, [role="heading"]').forEach(h => {
      if (h.closest('[role="comment"]')) return;
      const link = Array.from(h.querySelectorAll('a')).find(isProfile);
      if (link) {
        const name = (link.textContent || '').split('\n')[0].replace(/·.*/, '').replace(/\(.*?\)/g, '').trim();
        if (name && name.length >= 2 && name.length <= 50) candidates.push(name);
      }
    });
    if (candidates.length) return candidates[0];

    // Yedek: root'taki tüm profil linkleri
    root.querySelectorAll('a[href]').forEach(a => {
      if (a.closest('[role="comment"]')) return;
      if (isProfile(a)) {
        const name = (a.textContent || '').split('\n')[0].replace(/·.*/, '').replace(/\(.*?\)/g, '').trim();
        if (name && name.length >= 2 && name.length <= 50) candidates.push(name);
      }
    });
    // Son çare: heading'lerin link'siz düz metni (yeni FB yapısı)
    if (!candidates.length) {
      root.querySelectorAll('[role="heading"], h2, h3').forEach(h => {
        if (h.closest('[role="comment"]')) return;
        const t = (h.textContent || '').trim();
        if (t && t.length >= 2 && t.length <= 50 && !/^(beğen|yorum|paylaş|daha fazla|see more|like|comment)/i.test(t)) {
          candidates.push(t);
        }
      });
    }
    return candidates[0] || '';
  };

  // ============ 3) AÇIKLAMA ============
  const extractDescription = async (author) => {
    // "Daha fazlasını gör" genişlet
    try {
      root.querySelectorAll('div[role="button"], span[role="button"]').forEach(b => {
        const t = (b.textContent || '').toLowerCase();
        if (t.includes('daha fazlasını gör') || t.includes('see more') || t.includes('devamını oku')) b.click();
      });
    } catch (_) {}
    await sleep(800);

    const pieces = [];
    const seen = new Set();
    const blocks = root.querySelectorAll('[data-ad-preview="message"], [data-ad-comet-preview="message"], [data-testid="post_message"], [dir="auto"]');
    blocks.forEach(b => {
      if (b.closest('[role="comment"]')) return;
      if (b.closest('div[aria-label*="Yorum"], div[aria-label*="Comment"]')) return;
      if (b.closest('div[aria-label*="Beğen"], div[aria-label*="Like"]')) return;
      // Buton içi metinleri at (Takip Et, Paylaş, Ekle...)
      if (b.closest('[role="button"]')) return;
      const t = (b.textContent || '').trim();
      if (!t || t.length < 2) return;
      if (/^(https?:\/\/|www\.)/i.test(t)) return;
      // Süre rozetleri (22s, 1dk, 3d...)
      if (/^\d+(\.\d+)?\s*(s|sn|dk|d|sa|mon|ys)?\s*$/i.test(t)) return;
      // Yazar adı satırını açıklamaya karıştırma
      if (author && t === author) return;
      if (!seen.has(t)) { seen.add(t); pieces.push(t); }
    });

    let full = pieces.join('\n').trim();
    if (!full) full = (root.textContent || '').trim();

    // Gürültü satırları temizle
    const noise = ['Daha fazlasını gör', 'See more', 'Beğen', 'Like', 'Yorum', 'Comment', 'Paylaş', 'Share',
      'Tüm yorumları gör', 'View all comments', 'Daha fazla yorum', 'Takip Et', 'Follow', 'Takip', 'Follow',
      'Arkadaş Ekle', 'Add Friend', 'Mesaj Gönder', 'Send', 'Hakkında', 'About', 'Gruba Katıl', 'Join Group'];
    full = full.split('\n').map(l => l.trim()).filter(l => l && !noise.includes(l)).join('\n').trim();

    // İlk satır başlık, kalanı açıklama — ama ilk satır yazarlara/kısa rozet camek açmadıysa
    const lines = full.split('\n').filter(Boolean).filter(l => l.length >= 3).filter(l => l !== author);
    const title = lines[0] || '';
    const desc = lines.slice(1).join('\n').trim();
    return { title, desc };
  };

  // ============ 4) FOTOĞRAF ============
  const extractPhotos = () => {
    const photos = [];
    const seenUrls = new Set();

    const addUrl = (url) => {
      if (!url) return;
      if (!url.startsWith('http')) return;
      // Facebook yer tutucu/ikonlarını ele
      if (url.includes('static.xx.fbcdn.net') && !url.includes('scontent')) return;
      if (url.includes('emoji') || url.includes('/rsrc.php/')) return;
      if (url.includes('safe_image.php')) return;
      if (seenUrls.has(url)) return;
      seenUrls.add(url);
      photos.push(url);
    };

    const bestFromSrcset = (img) => {
      let best = img.currentSrc || img.src;
      if (img.srcset) {
        let maxW = 0;
        for (const part of img.srcset.split(',')) {
          const [u, w] = part.trim().split(/\s+/);
          const width = parseInt(w || '0', 10);
          if (width > maxW) { maxW = width; best = u; }
        }
      }
      return best || img.src;
    };

    // 1) Fotoğraf linklerinin içindeki img'ler (kesin ilan fotoğrafları)
    root.querySelectorAll('a[href*="/photo/"], a[href*="fbid="], a[href*="/media/set/"] img, a[href*="/photo/"] img').forEach(img => {
      addUrl(bestFromSrcset(img));
    });

    // 2) role="img" olanlar (fotoğraf kabı)
    root.querySelectorAll('[role="img"]').forEach(el => {
      const img = el.tagName === 'IMG' ? el : el.querySelector('img');
      if (img) addUrl(bestFromSrcset(img));
    });

    // 3) Genel img taraması (profil resmini ele: küçük, alt'ı profil olan)
    root.querySelectorAll('img').forEach(img => {
      const alt = (img.getAttribute('alt') || '').toLowerCase();
      const w = img.naturalWidth || 0;
      if (alt.includes('profil') || alt.includes('profile') || alt.includes('avatar')) return;
      if (w > 0 && w < 80) return;
      addUrl(bestFromSrcset(img));
    });

    // 4) background-image (duvar kağıdı/büyük görsel)
    root.querySelectorAll('*').forEach(el => {
      try {
        const bg = getComputedStyle(el).backgroundImage;
        if (bg && bg.includes('url(') && !el.querySelector('img')) {
          const m = bg.match(/url\(['"]?(.+?)['"]?\)/);
          if (m) addUrl(m[1]);
        }
      } catch (_) {}
    });

    return photos;
  };

  // ============ 5) ZAMAN ============
  const extractTime = () => {
    // data-ft publish_time (kesin) - kökte veya üst kabında olabilir
    try {
      let dftEl = root.matches && root.matches('[data-ft]') ? root : root.querySelector('[data-ft]');
      if (!dftEl) dftEl = root.closest('[data-ft]');
      const dft = dftEl && dftEl.getAttribute('data-ft');
      if (dft) {
        const j = JSON.parse(dft.replace(/&quot;/g, '"'));
        const pi = j.page_insights;
        if (pi) for (const k of Object.keys(pi)) {
          const pt = pi[k] && pi[k].post_context && pi[k].post_context.publish_time;
          if (pt) return { ts: Number(pt), label: new Date(Number(pt) * 1000).toLocaleString('tr-TR') };
        }
      }
    } catch (_) {}
    // abbr[data-store*="time"]
    try {
      const abbr = root.querySelector('abbr[data-store*="time"]');
      if (abbr) {
        const j = JSON.parse(abbr.getAttribute('data-store'));
        if (j && j.time) return { ts: Number(j.time), label: new Date(Number(j.time) * 1000).toLocaleString('tr-TR') };
      }
    } catch (_) {}
    // abbr[data-utime]
    try {
      const abbr = root.querySelector('abbr[data-utime]');
      if (abbr) {
        const t = Number(abbr.getAttribute('data-utime'));
        if (t > 0) return { ts: t, label: new Date(t * 1000).toLocaleString('tr-TR') };
      }
    } catch (_) {}
    // Metin zaman (ör. "2 sa önce")
    try {
      const t = (root.textContent || '').match(/(\d+\s*(?:sn|dk|sa|gün|hafta|ay|yıl|min|hr|day|week|month|year)\s*önce|az önce)/i);
      if (t) return { ts: 0, label: t[1] };
    } catch (_) {}
    return { ts: 0, label: '' };
  };

  // ============ 6) BEĞENİ / YORUM ============
  const extractStats = () => {
    let likes = 0, comments = 0;
    try {
      const likeEl = root.querySelector('[aria-label*="Beğen:"], [aria-label*="Like:"]');
      if (likeEl) {
        const m = (likeEl.getAttribute('aria-label') || '').match(/([\d.,]+)/);
        if (m) likes = Number(m[1].replace(/\./g, '').replace(',', '.'));
      }
    } catch (_) {}
    try {
      const m = (root.textContent || '').match(/([\d.,KMB]+)\s+(?:yorum|comments?)/i);
      if (m) {
        const s = m[1].replace(/\s/g, '');
        const num = parseFloat(s.replace(',', '.').replace(/[KMB]/i, ''));
        if (/K/i.test(s)) comments = num * 1000;
        else if (/M/i.test(s)) comments = num * 1000000;
        else comments = num;
      }
    } catch (_) {}
    return { likes, comments };
  };

  // ============ 7) ÇALIŞTIR ============
  setSt('Veri çıkarılıyor...');
  const author = extractAuthor();
  const { title, desc } = await extractDescription();
  const photos = extractPhotos();
  const time = extractTime();
  const stats = extractStats();

  // Gönderi URL'si
  let postUrl = location.href.split('?')[0];
  const link = root.querySelector('a[href*="/posts/"], a[href*="/permalink/"], a[href*="story_fbid="]');
  if (link) {
    try { postUrl = new URL(link.getAttribute('href'), location.href).href; } catch (_) {}
  }

  const result = {
    url: postUrl,
    author: author || 'BULUNAMADI',
    title: title || '',
    description: desc || '',
    timestamp: time.ts,
    time: time.label || '',
    likes: stats.likes,
    comments: stats.comments,
    photos: photos
  };

  // ---- Konsol çıktısı ----
  console.log('%c=============================================', 'color:#1877f2;font-weight:bold');
  console.log('%c  TEK İLAN ÇIKTISI', 'color:#1877f2;font-size:14px;font-weight:bold');
  console.log('%c=============================================', 'color:#1877f2;font-weight:bold');
  console.log('📎 URL        :', result.url);
  console.log('👤 KULLANICI  :', result.author);
  console.log('📅 ZAMAN      :', result.time, result.timestamp ? '(' + result.timestamp + ')' : '');
  console.log('👍 Beğeni     :', result.likes, '| 💬 Yorum:', result.comments);
  console.log('📌 BAŞLIK     :', result.title || '(yok)');
  console.log('📝 AÇIKLAMA   :');
  console.log('-------------------------------');
  console.log(result.description || '(boş)');
  console.log('-------------------------------');
  console.log('📷 FOTOĞRAFLAR (' + photos.length + '):');
  photos.forEach((p, i) => console.log('   ' + (i + 1) + '. ' + p));

  // ---- Panel ----
  const photoHtml = photos.slice(0, 6).map(u => '<a href="' + u + '" target="_blank"><img src="' + u + '" style="width:48px;height:48px;object-fit:cover;border-radius:6px;margin:2px;"></a>').join('') || '(yok)';
  setSt(
    '👤 <b>' + result.author + '</b><br>' +
    '📅 ' + result.time + '<br>' +
    '📌 <b>' + (result.title || '(başlık yok)') + '</b><br>' +
    '📝 <div style="max-height:120px;overflow:auto;white-space:pre-wrap;color:#333;font-weight:400;">' +
    (result.description || '(açıklama yok)') + '</div>' +
    '<div style="margin-top:6px;">' + photoHtml + '</div>' +
    '<button id="cpBtn" style="margin-top:8px;background:#1877f2;color:#fff;border:0;border-radius:6px;padding:6px 12px;cursor:pointer;font-weight:600;">📋 KOPYALA</button>' +
    '<div id="cpMsg" style="font-size:12px;color:#2ecc71;margin-top:4px;"></div>'
  );

  // Kopyalama
  const copyBtn = panel.querySelector('#cpBtn');
  const cpMsg = panel.querySelector('#cpMsg');
  copyBtn.addEventListener('click', async () => {
    const text =
      'URL: ' + result.url + '\n' +
      'Kullanıcı: ' + result.author + '\n' +
      'Zaman: ' + result.time + (result.timestamp ? ' (' + result.timestamp + ')' : '') + '\n' +
      'Başlık: ' + result.title + '\n' +
      'Açıklama:\n' + result.description + '\n' +
      'Fotoğraflar:\n' + photos.map((p, i) => (i + 1) + '. ' + p).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      cpMsg.textContent = '✅ Kopyalandı!';
    } catch (_) {
      prompt('Panoya kopyalayamadım, şu metni kopyalayın:', text);
    }
  });

  console.log('[TEŞHİS] Bitti. Panel sağ üstte. "KOPYALA" ile panoya alabilirsin.');
})();

