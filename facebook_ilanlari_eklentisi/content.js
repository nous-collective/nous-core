// content.js - Facebook grup sayfalarında arka plan taraması
// Çift strateji:
//   1) Sayfayı kaydırıp gerçek DOM'dan gönderileri çıkarır
//   2) DOM boş gelirse aynı oturumla fetch edip HTML'i ayrıştırır (kod blokları dahil)

// Eklentinin yeni sürümünün çalışıp çalışmadığını teşhis için
if (location.href.includes('/groups/')) {
  log('[content] script yüklendi: ' + location.href);
}

let isExtracting = false;

// BİRLEŞİK GRUP AKIŞI (https://www.facebook.com/groups/feed/)
// Bu sayfa kullanıcının ÜYE OLDUĞU TÜM grupların gönderilerini tek akışta
// gösterir. Dolayısıyla grup kimliği artık taranan URL'den değil, HER KARTIN
// KENDİSİNDEN çıkarılmalıdır.
//
// DİKKAT: /groups/feed/ adresinde eski `url.match(/\/groups\/([^\/?]+)/)`
// mantığı grup id'si olarak "feed" döndürür ve
// facebook.com/groups/feed/posts/<id> gibi ÇALIŞMAYAN linkler üretir.
// Aşağıdaki ayrılmış yollar bu yüzden grup id'si sayılmaz.
const RESERVED_GROUP_PATHS = new Set([
  'feed', 'discover', 'joins', 'create', 'search', 'your_groups',
  'invites', 'notifications', 'category', 'browse'
]);

const UNIFIED_FEED_RE = /\/groups\/feed\/?/i;

/** URL'den gerçek grup id'si; ayrılmış yol (feed vb.) ise '' döner. */
function groupIdFromUrl(url) {
  const m = String(url || '').match(/\/groups\/([^\/\?#]+)/);
  if (!m) return '';
  return RESERVED_GROUP_PATHS.has(m[1].toLowerCase()) ? '' : m[1];
}

/**
 * Bir gönderi kartının ait olduğu grubu bulur (birleşik akış için şart).
 * Kart başlığındaki grup linki: /groups/<id>/ veya /groups/<id>/posts/<pid>
 * @returns {{id: string, name: string}}
 */
function findGroupInfo(root) {
  const empty = { id: '', name: '' };
  try {
    if (!root || !root.querySelectorAll) return empty;
    const links = root.querySelectorAll('a[href*="/groups/"]');

    // 1) Grup KÖK linki (adı da buradan gelir)
    for (const a of links) {
      const href = a.getAttribute('href') || '';
      const m = href.match(/\/groups\/([^\/\?#]+)\/?(\?|#|$)/);
      if (!m) continue;
      const gid = m[1];
      if (RESERVED_GROUP_PATHS.has(gid.toLowerCase())) continue;
      const name = cleanTextLine(readText(a), '');
      return { id: gid, name: (name.length >= 2 && name.length <= 80) ? name : '' };
    }

    // 2) Kök link yoksa gönderi linkinden yalnızca id
    for (const a of links) {
      const href = a.getAttribute('href') || '';
      const m = href.match(/\/groups\/([^\/\?#]+)\/(?:posts|permalink|p|multi_permalinks|buy_sell_discussion)\//);
      if (m && !RESERVED_GROUP_PATHS.has(m[1].toLowerCase())) return { id: m[1], name: '' };
    }
  } catch (_) {}
  return empty;
}

/**
 * Kullanıcının ÜYE OLDUĞU grupları sayfadan toplar ("Gruplarım" sayfası).
 *
 * Markup'a değil LİNK DESENİNE dayanır: Facebook'un sınıf adları sürekli
 * değişiyor, ama grup kökü linki hep /groups/<id>/ biçiminde.
 * @returns {Array<{id: string, name: string, url: string}>}
 */
function collectGroupLinks() {
  const byId = new Map();

  const harvest = (scope) => {
    if (!scope || !scope.querySelectorAll) return;
    scope.querySelectorAll('a[href*="/groups/"]').forEach(a => {
      const href = a.getAttribute('href') || '';
      // YALNIZCA grup kökü: /groups/<id>/ — /user/, /members/, /posts/ değil
      const m = href.match(/\/groups\/([^\/\?#]+)\/?(\?|#|$)/);
      if (!m) return;
      const id = m[1];
      if (RESERVED_GROUP_PATHS.has(id.toLowerCase())) return;
      if (byId.has(id)) return;

      const name = cleanTextLine(readText(a), '');
      if (!name || name.length < 2 || name.length > 80) return;

      byId.set(id, {
        id: id,
        name: name,
        url: 'https://www.facebook.com/groups/' + id
      });
    });
  };

  // Gürültüyü azaltmak için önce ana içerik ve gezinme bölgeleri
  harvest(document.querySelector('[role="main"]'));
  harvest(document.querySelector('[role="navigation"]'));
  harvest(document.querySelector('[role="complementary"]'));
  // Hiçbiri tutmadıysa tüm sayfa
  if (byId.size === 0) harvest(document.body);

  return Array.from(byId.values());
}

/** "Gruplarım" sayfasını kaydırarak tüm grupları toplar. */
async function discoverGroups() {
  const scrollEl = getScrollElement();
  let result = collectGroupLinks();

  // Liste tembel yükleniyor: büyüme durana kadar kaydır (en fazla 12 tur)
  let noGrowth = 0;
  for (let i = 0; i < 12 && noGrowth < 3; i++) {
    const before = result.length;
    try {
      scrollEl.scrollTop = scrollEl.scrollHeight;
      window.scrollTo(0, document.body.scrollHeight);
    } catch (_) {}
    await sleep(1200);
    result = collectGroupLinks();
    if (result.length <= before) noGrowth++; else noGrowth = 0;
  }

  log('[discover] ' + result.length + ' grup bulundu');
  return result;
}

// AKIŞ SONU TESPİTİ
// Facebook akışın sonuna gelindiğinde "Hepsini Gördün / Daha Fazla Grup Keşfet"
// bloğunu gösterir. Kod bunu tanımadığı için kaydırma döngüsü boşuna dönmeye
// devam ediyor (addedInRound=0 -> her turda 2.5 sn bekleyip 4 tur daha).
const FEED_END_RE = new RegExp(
  '(hepsini gördün|hepsini gordun|daha fazla grup keşfet|' +
  "you're all caught up|you.re all caught up|caught up|" +
  'yeni gönderi yok|başka gönderi yok|no more posts|no new posts|' +
  'daha fazla güncelleme için)', 'i'
);

/**
 * Akışın sonuna gelinip gelinmediğini söyler.
 * Yalnızca KISA metin bloklarına bakar; uzun ilan metninde geçen benzer bir
 * ifade yanlışlıkla taramayı bitirmesin.
 */
function isFeedExhausted() {
  try {
    const feed = document.querySelector('div[role="feed"]');
    const scopes = [];
    if (feed && feed.parentElement) scopes.push(feed.parentElement);
    scopes.push(document.querySelector('[role="main"]') || document.body);

    for (const scope of scopes) {
      if (!scope || !scope.querySelectorAll) continue;
      const blocks = scope.querySelectorAll('span, div[dir="auto"], h2, h3');
      for (const b of blocks) {
        const t = (readText(b) || '').trim();
        if (!t || t.length > 80) continue;   // uzun metin = ilan, kısa metin = arayüz
        if (FEED_END_RE.test(t)) return true;
      }
    }
  } catch (_) {}
  return false;
}

// REELS FİLTRESİ (kullanıcı tercihi): kısa videolar panoya hiç alınmaz.
// Hem DOM'daki kart kökleri hem üretilen URL'ler üzerinden elenir; ayrıca
// graphql_capture.js kendi tarafında da eler.
const REEL_URL_RE = /(\/reel\/|\/reels\/|[?&]reel_id=|\/videos\/reel\/)/i;

// Bir taramada elenen reel sayısı (teşhis için extractAllPosts sıfırlar).
let reelSkipCount = 0;

/** Kart kökü bir Reels gönderisi mi? */
function isReelRoot(root) {
  try {
    if (!root || !root.querySelector) return false;
    return !!root.querySelector('a[href*="/reel/"], a[href*="/reels/"], a[href*="reel_id="]');
  } catch (_) {
    return false;
  }
}
// extractAuthor, yazar adını grup adıyla karşılaştırıp eliyor; bu ad
// background'dan gelir. Eskiden hiç iletilmediği için o süzgeç etkisizdi.
let currentGroupName = '';

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // "Gruplarım" sayfasından grup listesini topla
  if (message.action === 'discoverGroups') {
    const scanKey = message.scanKey || null;
    discoverGroups()
      .then(groups => {
        // Sonucu storage'a da yaz: mesaj kanalı koparsa bile background alır
        if (scanKey) {
          chrome.storage.local.set({ [scanKey]: { done: true, groups: groups } }).catch(() => {});
        }
        sendResponse({ groups: groups });
      })
      .catch(err => {
        log('[discover] HATA: ' + err.message);
        if (scanKey) {
          chrome.storage.local.set({ [scanKey]: { done: true, groups: [], error: err.message } })
            .catch(() => {});
        }
        sendResponse({ error: err.message, groups: [] });
      });
    return true; // async yanıt
  }

  if (message.action === 'extractPosts') {
    const scanKey = message.scanKey || null;
    currentGroupName = message.groupName || '';

    if (isExtracting) {
      log('[extract] Zaten bir tarama devam ediyor, yeni istek yoksayıldı.');
      sendResponse({ busy: true });
      return true;
    }

    isExtracting = true;

    extractAllPosts(message.groupUrl)
      .then(result => {
        isExtracting = false;
        // Sonucu storage'a da yaz: mesaj kanalı kopsa bile background'a ulaşır
        if (scanKey) {
          chrome.storage.local.set({ [scanKey]: { done: true, posts: result.posts, diag: result.diag } })
            .catch(() => {});
        }
        log('[extract] Tamamlandı: ' + (result.posts ? result.posts.length : 0) + ' gönderi');
        sendResponse({ posts: result.posts, diag: result.diag });
      })
      .catch(err => {
        isExtracting = false;
        log('[extract] HATA: ' + err.message);
        if (scanKey) {
          chrome.storage.local.set({ [scanKey]: { done: true, posts: [], diag: null, error: err.message } })
            .catch(() => {});
        }
        sendResponse({ error: err.message, posts: [], diag: null });
      });
    return true; // async yanıt
  }
});

// Kusursuz Content Script Loglama Sistemi
async function writeLog(level, tag, msg, data = null) {
  try {
    console.log(`[content][${level.toUpperCase()}] ${tag} ${msg}`, data || '');
    const { logs } = await chrome.storage.local.get('logs');
    const logList = logs || [];
    const entry = {
      t: Date.now(),
      level: level,
      tag: tag,
      msg: String(msg),
      data: data ? JSON.parse(JSON.stringify(data)) : null
    };
    logList.push(entry);
    if (logList.length > 500) logList.shift();
    await chrome.storage.local.set({ logs: logList });
  } catch (_) {}
}

const logger = {
  info: (tag, msg, data) => writeLog('info', tag, msg, data),
  warn: (tag, msg, data) => writeLog('warn', tag, msg, data),
  error: (tag, msg, data) => writeLog('error', tag, msg, data),
  success: (tag, msg, data) => writeLog('success', tag, msg, data),
  debug: (tag, msg, data) => writeLog('debug', tag, msg, data)
};

async function log(msg) {
  await writeLog('info', '[content]', msg);
}

async function extractAllPosts(groupUrl) {
  const diag = {
    finalUrl: location.href,
    pageTitle: document.title,
    strategy: 'none',
    htmlLength: 0,
    fetchStatus: '',
    articleCount: 0,
    linkCount: 0,
    bodyLength: 0,
    loginWall: false
  };

  // MV3: tarama uzun sürdüğü için service worker kapatılabilir.
  // Açık port kanalı SW'yi canlı tutar (otomatik taramalar dahil).
  const stopKeepAlive = startKeepAlive();

  // GraphQL yakalama başlat: Facebook'un kendi /api/graphql/ yanıtlarını dinle
  const stopGraphqlCapture = startGraphqlCapture();

  // LOGIN DUVARI TESPİTİ: Facebook bizi giriş sayfasına yönlendirmiş olabilir
  const bodyText = (document.body ? document.body.textContent : '').substring(0, 3000);
  diag.bodyLength = bodyText.length;
  const loginMarkers = /giriş yap|log in|log into facebook|you must log in|oturum aç|temporarily blocked|you can't use this feature|you're temporarily blocked/i;
  diag.loginWall = /login|checkpoint/i.test(location.href) || loginMarkers.test(bodyText) || /temporarily blocked|you can't use this feature/i.test(document.title);
  if (diag.loginWall) {
    log('UYARI: Login duvarı veya geçici engelleme tespit edildi! Tarama yapılamıyor. URL: ' + location.href);
  }

  // STRATEJİ 1: Sayfayı kaydır, DOM'dan topla (kümülatif birleştirme ile)
  reelSkipCount = 0;
  let posts = collectPosts(groupUrl);
  const seenIds = new Set(posts.map(p => p.id));

  const scrollEl = getScrollElement();
  diag.scrollElTag = scrollEl.tagName;
  diag.scrollElH = scrollEl.scrollHeight;
  diag.scrollElC = scrollEl.clientHeight;
  diag.feedRoleExists = !!document.querySelector('div[role="feed"]');

  // ÖN BEKLEME: Feed'in gerçekten render olmasını bekle (en fazla 15 sn).
  const preWaitStart = Date.now();
  while (Date.now() - preWaitStart < 15000) {
    const probe = collectPosts(groupUrl);
    if (probe.length >= 2 && Date.now() - preWaitStart > 2000) {
      for (const p of probe) {
        if (!seenIds.has(p.id)) { seenIds.add(p.id); posts.push(p); }
      }
      break;
    }
    await sleep(1000);
  }
  diag.preWaitMs = Date.now() - preWaitStart;

  let noGrowthRounds = 0;
  // SÜRE BÜTÇESİ: 25 tur × 4 kaydırma × ~1.75 sn ≈ 175 sn sürebiliyordu;
  // background'ın sekme zaman aşımını aşınca sonuç yazılmadan sekme
  // kapanıyordu. Tur sayısının yanında sabit bir süre tavanı da uygulanır.
  const SCROLL_BUDGET_MS = 150000;
  const scrollStart = Date.now();

  // Baştan aşağı en az 60 ilan (veya en fazla 25 tur / bütçe dolana kadar) topla
  for (let round = 0; round < 25 && posts.length < 60; round++) {
    if (Date.now() - scrollStart > SCROLL_BUDGET_MS) {
      log('[scroll] Süre bütçesi doldu, kaydırma durduruldu (tur ' + (round + 1) + ')');
      break;
    }

    // Akışın sonuna gelindiyse beklemeye gerek yok
    if (isFeedExhausted()) {
      diag.feedExhausted = true;
      log('[scroll] Akış sonu ("Hepsini Gördün") — tur ' + (round + 1) + ' içinde durduruldu');
      break;
    }

    // "Daha fazlasını gör" / "See more" butonlarını otomatik genişlet
    try {
      document.querySelectorAll('div[role="button"], span[role="button"]').forEach(btn => {
        const txt = (btn.textContent || '').toLowerCase();
        if (SEE_MORE_RE.test(txt)) {
          btn.click();
        }
      });
    } catch (_) {}

    // Aşağı kaydır
    for (let i = 0; i < 4; i++) {
      try {
        const feed = document.querySelector('div[role="feed"]');
        const lastItem = feed && feed.lastElementChild ? feed.lastElementChild : null;
        if (lastItem && lastItem.scrollIntoView) {
          lastItem.scrollIntoView({ behavior: 'instant', block: 'end' });
        }
      } catch (_) {}
      scrollEl.scrollTop = scrollEl.scrollHeight;
      window.scrollTo(0, document.body.scrollHeight);
      await sleep(1500 + Math.random() * 500);
      try { window.scrollBy(0, -300); } catch (_) {}
    }

    // Yeni DOM durumundaki tüm gönderileri topla ve KÜMÜLATİF olarak birleştir
    // (Facebook üstteki DOM elemanlarını silse bile önceden toplanan ilanlar korunur)
    const currentDOMPosts = collectPosts(groupUrl);
    let addedInRound = 0;
    for (const p of currentDOMPosts) {
      if (!seenIds.has(p.id)) {
        seenIds.add(p.id);
        posts.push(p);
        addedInRound++;
      }
    }

    log(`[scroll] Tur ${round + 1}: +${addedInRound} yeni (Toplam: ${posts.length})`);

    // Eğer bu turda hiç yeni gönderi eklenmediyse:
    if (addedInRound === 0) {
      // Akış sonu bloğu görünmüşse hiç bekleme
      if (isFeedExhausted()) {
        diag.feedExhausted = true;
        log('[scroll] Akış sonu — tur ' + (round + 1) + ' sonrası durduruldu');
        break;
      }
      noGrowthRounds++;
      // Akış sonu tespiti devrede olduğu için boşa bekleme kısaltıldı (4 -> 2)
      const maxNoGrowth = posts.length >= 50 ? 2 : 3;
      if (noGrowthRounds >= maxNoGrowth) break;
      await sleep(2000);
    } else {
      noGrowthRounds = 0;
    }
  }

  diag.scrollElH2 = scrollEl.scrollHeight;

  // 2. GEÇİŞ: Tepeye dön ve yeniden topla.
  try {
    scrollEl.scrollTop = 0;
    window.scrollTo(0, 0);
    await sleep(2000);
    const topPosts = collectPosts(groupUrl);
    for (const p of topPosts) {
      if (!seenIds.has(p.id)) {
        seenIds.add(p.id);
        posts.push(p);
      }
    }
    diag.topRevisit = topPosts.length;
  } catch (_) {}

  diag.strategy = 'dom';
  diag.articleCount = document.querySelectorAll('[role="article"]').length;
  diag.linkCount = document.querySelectorAll(
    'a[href*="/posts/"], a[href*="/share/p/"], a[href*="/permalink/"], a[href*="/videos/"], a[href*="/photo"], a[href*="/reel/"], a[href*="story_fbid="], a[href*="video_id="], a[href*="/watch/"], a[href*="?fbid="]'
  ).length;
  diag.shareCount = document.querySelectorAll('a[href*="/share/p/"]').length;

  // Teşhis: DOM'da hangi link formatları var? (gerçek URL formatını görelim)
  const hrefSamples = [];
  const hrefSeen = new Set();
  document.querySelectorAll('a[href]').forEach(a => {
    const h = a.getAttribute('href') || '';
    if ((h.includes('/groups/') || h.includes('/share/') || h.includes('story_fbid') ||
         h.includes('fbid=') || h.includes('/posts/') || h.includes('/permalink/')) && !hrefSeen.has(h)) {
      hrefSeen.add(h);
      if (hrefSamples.length < 5) hrefSamples.push(h.substring(0, 130));
    }
  });
  diag.totalGroupHrefs = hrefSeen.size;
  diag.sampleHrefs = hrefSamples;

  // Link format dağılımı: hangi URL tiplerinden kaç tane var?
  const fmtCount = {};
  document.querySelectorAll('a[href]').forEach(a => {
    const h = a.getAttribute('href') || '';
    let fmt = 'other';
    if (h.includes('/groups/') && h.includes('/posts/')) fmt = 'group_post';
    else if (h.includes('/share/p/')) fmt = 'share_p';
    else if (h.includes('story_fbid=')) fmt = 'story_fbid';
    else if (h.includes('/photo/') || h.includes('?fbid=')) fmt = 'photo';
    else if (h.includes('/videos/') || h.includes('/watch/')) fmt = 'video';
    else if (h.includes('/permalink/')) fmt = 'permalink';
    else if (h.includes('/members/')) fmt = 'members';
    else if (h.includes('/user/')) fmt = 'user';
    else if (h.includes('/groups/')) fmt = 'group_other';
    fmtCount[fmt] = (fmtCount[fmt] || 0) + 1;
  });
  diag.linkFormats = fmtCount;
  console.log('[extract] DOM stratejisi:', posts.length, 'gönderi, article:', diag.articleCount, 'link:', diag.linkCount);
  log('DOM: ' + posts.length + ' gönderi, article=' + diag.articleCount + ', link=' + diag.linkCount + ', loginWall=' + diag.loginWall);

  // STRATEJİ 2: fetch + ham HTML analizi — HER ZAMAN çalıştır, sonuçları birleştir
  // Facebook'un sayfa HTML'inde tüm gönderi URL'leri gömülü; regex ile hepsini toplarız.
  try {
    const fetched = await fetchAndParse(groupUrl, diag);
    console.log('[extract] Fetch stratejisi:', fetched.length, 'gönderi');
    log('Fetch: ' + fetched.length + ' gönderi');

    // DOM sonuçlarıyla birleştir (mükerrerleri ayıkla, eksik bilgileri doldur)
    const byId = new Map(posts.map(p => [p.id, p]));
    for (const fp of fetched) {
      const existing = byId.get(fp.id);
      if (existing) {
        if (!existing.description && fp.description) {
          existing.description = fp.description;
          existing.title = fp.title || existing.title;
        }
        if (!existing.author && fp.author) existing.author = fp.author;
        if (!existing.time && fp.time) existing.time = fp.time;
        if (!existing.timestamp && fp.timestamp) existing.timestamp = fp.timestamp;
        if (!existing.likes && fp.likes) existing.likes = fp.likes;
        if (!existing.comments && fp.comments) existing.comments = fp.comments;
      } else {
        posts.push(fp);
        byId.set(fp.id, fp);
      }
    }
    if (fetched.length > 0 && diag.strategy === 'dom') diag.strategy = 'fetch+dom';
  } catch (err) {
    diag.fetchStatus = 'HATA: ' + err.message;
    console.warn('[extract] Fetch stratejisi hata:', err.message);
    log('Fetch HATA: ' + err.message);
  }

  // STRATEJİ 3: Kaydırma sırasında yakalanan GraphQL yanıtlarını ayrıştır
  // Facebook, gönderileri kendi /api/graphql/ API'si üzerinden yükler;
  // bu yanıtlar en güvenilir veri kaynağıdır (post_id + tam metin + zaman).
  try {
    // Kaydırma boyunca akan yayınlara ek olarak, son bir kez tam anlık görüntü
    // + sayaçları iste ve mesajın işlenmesi için bir tur bekle.
    requestGqlSnapshot();
    await sleep(300);
    diag.gql = gqlStats || 'YAKALAYICI YÜKLENMEDİ';

    const gqlPosts = parseCapturedGraphql(groupUrl);
    console.log('[extract] GraphQL stratejisi:', gqlPosts.length, 'gönderi');
    log('GraphQL: ' + gqlPosts.length + ' gönderi');
    diag.graphqlCount = gqlPosts.length;

    // Sonuçları birleştir (mükerrerleri ayıkla, eksik bilgileri doldur)
    const byId = new Map(posts.map(p => [p.id, p]));
    let gqlNew = 0;
    for (const gp of gqlPosts) {
      const existing = byId.get(gp.id);
      if (existing) {
        if (!existing.description && gp.description) {
          existing.description = gp.description;
          existing.title = gp.title || existing.title;
        }
        if (!existing.timestamp && gp.timestamp) existing.timestamp = gp.timestamp;
        if (!existing.comments && gp.comments) existing.comments = gp.comments;
        if (!existing.likes && gp.likes) existing.likes = gp.likes;
        if (!existing.author && gp.author) existing.author = gp.author;
        // Birleşik akışta grup adı DOM'dan çıkmayabilir; GraphQL'den doldur
        if (!existing.groupName && gp.groupName) existing.groupName = gp.groupName;
        if (!existing.groupId && gp.groupId) existing.groupId = gp.groupId;
        if (gp.url && gp.url.includes('/groups/') && (!existing.url || !existing.url.includes('/groups/'))) {
          existing.url = gp.url;
        }
      } else {
        posts.push(gp);
        byId.set(gp.id, gp);
        gqlNew++;
      }
    }
    log('GraphQL birleştirme: +' + gqlNew + ' yeni gönderi (Toplam: ' + posts.length + ')');
    if (gqlPosts.length > 0) diag.strategy = diag.strategy === 'none' ? 'graphql' : diag.strategy + '+graphql';
  } catch (err) {
    console.warn('[extract] GraphQL stratejisi hata:', err.message);
    log('GraphQL HATA: ' + err.message);
  }

  // Kalite teşhisi: kaç gönderide metin var?
  diag.withText = posts.filter(p => p.description !== '' || p.title !== 'Gönderi').length;
  diag.syntheticIdCount = posts.filter(p => p.noDirectLink).length;
  diag.articleRootsFound = document.querySelectorAll('[role="article"], [data-testid="post_search_item"]').length;
  try {
    const fEl = document.querySelector('div[role="feed"]');
    diag.feedChildCount = fEl ? fEl.children.length : 0;
  } catch (_) { diag.feedChildCount = -1; }
  // Metinsiz kart oranı: kök seçiminin doğru çalışıp çalışmadığının ölçüsü
  diag.emptyCards = posts.filter(p => !p.description && (!p.title || p.title === 'Gönderi')).length;
  diag.reelsSkipped = reelSkipCount;
  // Güvenlik ağı: hiçbir reel sızmamalı
  diag.reelsLeaked = posts.filter(p => REEL_URL_RE.test(p.url || '')).length;

  try { stopKeepAlive(); } catch (_) {}
  try { stopGraphqlCapture(); } catch (_) {}

  return { posts, diag };
}

/**
 * MV3 service worker'ı canlı tutan port kanalı.
 * Uzun taramalarda (scroll + fetch ~60-90 sn) SW 30 sn'lik idle sonrası
 * kapatılabilir; açık port bağlantısı Chrome'un SW'yi ayakta tutmasını sağlar.
 * @returns {Function} kapatma fonksiyonu
 */
function startKeepAlive() {
  let port = null;
  try { port = chrome.runtime.connect({ name: 'scanKeepAlive' }); } catch (_) {}
  if (!port) return () => {};

  const timer = setInterval(() => {
    try { port.postMessage({ ping: Date.now() }); } catch (_) { clearInterval(timer); }
  }, 15000);

  port.onDisconnect.addListener(() => clearInterval(timer));

  return () => {
    clearInterval(timer);
    try { port.disconnect(); } catch (_) {}
  };
}

// ===== GraphQL YAKALAMA SİSTEMİ =====
// Facebook, gönderi verilerini kendi iç API'si üzerinden (api/graphql) yükler.
// Bu yanıtlar en güvenilir kaynaktır (kesin post_id + tam metin + unix zaman).
//
// ÖNEMLİ: Yakalama BURADA yapılamaz. Content script izole bir JS dünyasında
// çalışır; buradaki fetch/XMLHttpRequest yamaları sayfanın kendi isteklerini
// görmez. Bu yüzden yakalayıcı graphql_capture.js dosyasında MAIN world'e
// enjekte edilir ve sonuçları window.postMessage ile buraya gönderir.

const GQL_CHANNEL = 'FBT_GQL_POSTS';
const GQL_REQUEST_CHANNEL = 'FBT_GQL_REQUEST';
const gqlCapturedPosts = new Map();
// MAIN world yakalayıcısının teşhis sayaçları. null kalırsa yakalayıcı hiç
// yüklenmemiş demektir (graphqlCount=0'ın en olası nedeni buradan anlaşılır).
let gqlStats = null;

// Dinleyici script yüklenir yüklenmez kurulur (extract çağrısını beklemeden),
// böylece sayfa açılışındaki ilk GraphQL yanıtları da yakalanır.
window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  const data = event.data;
  if (!data || data.source !== GQL_CHANNEL) return;
  if (data.stats) gqlStats = data.stats;
  if (!Array.isArray(data.posts)) return;
  for (const p of data.posts) {
    if (p && p.id && !gqlCapturedPosts.has(p.id)) gqlCapturedPosts.set(p.id, p);
  }
});

function requestGqlSnapshot() {
  // MAIN world yakalayıcısı document_start'tan beri biriktiriyor; hepsini iste.
  try {
    window.postMessage({ source: GQL_REQUEST_CHANNEL }, location.origin);
  } catch (_) {}
}

function startGraphqlCapture() {
  requestGqlSnapshot();
  return () => {};
}

/**
 * MAIN world yakalayıcısından gelen gönderileri döndürür.
 * Grup içi olmayan/eksik URL'ler grup id'siyle tamamlanır.
 */
function parseCapturedGraphql(groupUrl) {
  // groupIdFromUrl: /groups/feed/ gibi ayrılmış yollarda '' döner
  const groupId = groupIdFromUrl(groupUrl);

  return Array.from(gqlCapturedPosts.values()).map(p => {
    const post = Object.assign({
      id: '', url: '', title: '', description: '', author: '',
      groupId: '', groupName: '',
      time: '', timestamp: 0, likes: 0, comments: 0
    }, p);
    // Birleşik akışta gönderinin KENDİ grubu önceliklidir
    const gid = post.groupId || groupId;
    if (!post.url && gid) {
      post.url = `https://www.facebook.com/groups/${gid}/posts/${post.id}`;
    }
    if (!post.groupName) post.groupName = currentGroupName;
    return post;
  });
}


/**
 * Kaydırılabilir elementi bulur (Facebook body değil iç div kullanıyor olabilir).
 * 1) İyi bilinen adaylar 2) computed style'a göre overflow'u kaydırılabilir olan div'ler.
 */
let cachedScrollEl = null;
function getScrollElement() {
  if (cachedScrollEl && document.contains(cachedScrollEl)) return cachedScrollEl;

  const isScrollable = (el) => {
    if (!el) return false;
    try {
      const st = window.getComputedStyle(el);
      const ov = st.overflowY || '';
      if (ov === 'auto' || ov === 'scroll' || ov === 'overlay') return true;
    } catch (_) {}
    return false;
  };

  let best = null;

  // 1) Bilinen adaylar
  const candidates = [
    document.scrollingElement,
    document.documentElement,
    document.body,
    document.querySelector('div[role="feed"]'),
    document.querySelector('[data-pagelet="GroupsApp"]'),
    document.querySelector('[role="main"]')
  ];
  for (const el of candidates) {
    if (el && el.scrollHeight > el.clientHeight + 200) {
      if (!best || el.scrollHeight > best.scrollHeight) best = el;
    }
  }

  // 2) Tüm div'ler içinde en büyük, gerçekten kaydırılabilir olan element
  if (!best) {
    const divs = document.querySelectorAll('div');
    for (const d of divs) {
      try {
        if (d.scrollHeight > d.clientHeight + 500 && isScrollable(d)) {
          if (!best || d.scrollHeight > best.scrollHeight) best = d;
        }
      } catch (_) {}
    }
  }

  cachedScrollEl = best || document.scrollingElement || document.documentElement;
  return cachedScrollEl;
}

/**
 * Aynı oturumla sayfayı fetch eder.
 * 1) Ham HTML'den TÜM gönderi id'lerini regex ile toplar (JSON + code blokları + render edilmiş HTML).
 * 2) Her gönderi için canlı DOM'da veya unescape edilen kod bloklarında başlık/zaman arar.
 */
async function fetchAndParse(groupUrl, diag) {
  let url = groupUrl;
  try {
    const u = new URL(groupUrl);
    u.searchParams.set('sorting_setting', 'CHRONOLOGICAL');
    url = u.toString();
  } catch (_) {
    const sep = groupUrl.includes('?') ? '&' : '?';
    url = groupUrl + sep + 'sorting_setting=CHRONOLOGICAL';
  }

  const res = await fetch(url, { credentials: 'include' });
  diag.fetchStatus = 'HTTP ' + res.status;
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const html = await res.text();
  diag.htmlLength = html.length;

  // Teşhis: ham HTML'de kaç gönderi izi var?
  diag.rawPosts = (html.match(/\/groups\/[^\/"?\\]+\/posts\//g) || []).length;
  diag.rawShare = (html.match(/\/share\/p\//g) || []).length;
  diag.rawPostId = (html.match(/post_id/g) || []).length;
  diag.rawFbid = (html.match(/story_fbid/g) || []).length;
  diag.rawPermalink = (html.match(/\/groups\/[^\/"?\\]+\/permalink\//g) || []).length;

  // groupIdFromUrl: /groups/feed/ gibi ayrılmış yollarda '' döner
  const groupId = groupIdFromUrl(groupUrl);
  const seen = new Set();
  const postsById = new Map();

  const ID_STR = '(?:pfbid[a-zA-Z0-9]+|\\d{8,})';

  // --- 1) Ham HTML'den gönderi id'lerini topla ---
  const urlPatterns = [
    new RegExp(`/groups/[^/"?\\\\]+/posts/(${ID_STR})`, 'g'),
    new RegExp(`/groups/[^/"?\\\\]+/permalink/(${ID_STR})`, 'g'),
    new RegExp(`/share/p/(${ID_STR})`, 'g'),
    new RegExp(`/share/v/(${ID_STR})`, 'g'),
    new RegExp(`story_fbid\\\\?"?\\s*[:=]\\s*\\\\?"?(${ID_STR})`, 'g'),
    new RegExp(`[?&\\\\"]fbid\\\\?"?\\s*[:=]\\s*\\\\?"?(${ID_STR})`, 'g'),
    new RegExp(`(?:post_id|top_level_post_id|ft_ent_identifier)\\\\?"?\\s*:\\s*\\\\?"?(${ID_STR})`, 'g'),
    new RegExp(`"(?:post_id|top_level_post_id|ft_ent_identifier)"\\s*:\\s*"(${ID_STR})"`, 'g'),
    new RegExp(`media/set/\\\\?[?&]set=oa\\.(${ID_STR})`, 'g'),
    new RegExp(`set=oa\\.(${ID_STR})`, 'g')
  ];

  for (const rx of urlPatterns) {
    if (/fbid|media\/set|set=oa/.test(rx.source) && !/story_fbid/.test(rx.source)) continue;
    let m;
    while ((m = rx.exec(html)) !== null) {
      const id = m[1];
      if (id && id.length >= 8 && !seen.has(id)) {
        seen.add(id);
        postsById.set(id, {
          id: id,
          url: groupId
            ? `https://www.facebook.com/groups/${groupId}/posts/${id}`
            : `https://www.facebook.com/story.php?story_fbid=${id}`,
          title: '',
          description: '',
          time: '',
          timestamp: 0,
          likes: 0,
          comments: 0
        });
      }
    }
  }

  // --- 1b) data-ft JSON taraması: top_level_post_id + publish_time ---
  // facebook-scraper tekniği: her gönderi container'ının data-ft attribute'ünde
  // {"top_level_post_id":"...","page_insights":{"p_<id>":{"post_context":{"publish_time":<unix>}}}}
  let doc = null;
  try {
    doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('[data-ft]').forEach(el => {
      let j = null;
      try { j = JSON.parse((el.getAttribute('data-ft') || '').replace(/&quot;/g, '"')); } catch (_) {}
      if (!j || typeof j !== 'object') return;

      const ftId = String(j.top_level_post_id || j.ft_ent_identifier || '');
      if (ftId.length >= 8) {
        const ts = (() => {
          const pi = j.page_insights;
          if (!pi) return 0;
          for (const key of Object.keys(pi)) {
            const pt = pi[key] && pi[key].post_context && pi[key].post_context.publish_time;
            if (pt) return Number(pt);
          }
          return 0;
        })();

        // YENİ id EKLEME (mükerrer riski): data-ft yalnızca bilinen
        // gönderileri zenginleştirir; id çakışmalarını önlemek için.
        if (seen.has(ftId) && ts) {
          const existing = postsById.get(ftId);
          if (existing && !existing.timestamp) existing.timestamp = ts;
        }
      }
    });
  } catch (_) {}

  // --- 1c) Script JSON payload taraması (schema-agnostic yürüyüş) ---
  // Modern Facebook, gönderi verilerini <script type="application/json"> bloklarına
  // (ve for(;;); prefix'li GraphQL yanıtlarına) gömüyor; regex'lerin kaçırdığı
  // gönderiler burada. JSON ağacında top_level_post_id / creation_time / message
  // anahtarlarını recursive olarak arar (uth-notifier collectGraphqlSignals tekniği).
  const jsonPostCountBefore = postsById.size;
  try {
    const jsonRoots = [];
    doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('script').forEach(s => {
      const t = (s.textContent || '').trim();
      if (t.length < 100) return;
      if (t.indexOf('top_level_post_id') === -1 && t.indexOf('creation_time') === -1 &&
          t.indexOf('publish_time') === -1 && t.indexOf('post_id') === -1 &&
          t.indexOf('story_fbid') === -1) return;
      // XSSI ön eki "for (;;);" — kapanış parantezinden sonraki noktalı
      // virgül de silinmeli, yoksa clean ";{...}" olur ve JSON.parse hiç
      // denenmez (bu blok sessizce her zaman boş dönüyordu).
      const clean = t.replace(/^\s*for\s*\(\s*;\s*;\s*\)\s*;?\s*/, '');
      if (clean.startsWith('{') || clean.startsWith('[')) {
        try { jsonRoots.push(JSON.parse(clean)); } catch (_) {}
      }
    });

    const collectPost = (node, id) => {
      if (seen.has(id)) {
        const existing = postsById.get(id);
        if (existing) {
          const ts = node.creation_time || node.publish_time;
          if (existing.timestamp === 0 && ts && Number(ts) > 0) existing.timestamp = Number(ts);
          const rawMsg = node.message || node.message_context || (node.text && node.text.text);
          const msg = typeof rawMsg === 'string' ? rawMsg : (rawMsg && typeof rawMsg.text === 'string' ? rawMsg.text : null);
          if (!existing.description && msg && msg.trim().length > 2) {
            existing.description = msg.trim().substring(0, 1500);
            existing.title = existing.description.split('\n')[0].substring(0, 150);
          }
        }
        return;
      }
      seen.add(id);
      const post = {
        id: id,
        url: groupId
          ? `https://www.facebook.com/groups/${groupId}/posts/${id}`
          : `https://www.facebook.com/story.php?story_fbid=${id}`,
        title: '',
        description: '',
        time: '',
        timestamp: 0,
        likes: 0,
        comments: 0
      };
      const ts = node.creation_time || node.publish_time;
      if (ts && Number(ts) > 0) post.timestamp = Number(ts);
      const rawMsg = node.message || node.message_context || (node.text && node.text.text);
      const msg = typeof rawMsg === 'string' ? rawMsg : (rawMsg && typeof rawMsg.text === 'string' ? rawMsg.text : null);
      if (msg && msg.trim().length > 2) {
        post.description = msg.trim().substring(0, 1500);
        post.title = post.description.split('\n')[0].substring(0, 150);
      }
      postsById.set(id, post);
    };

    const walk = (node, depth) => {
      if (!node || typeof node !== 'object' || depth > 45) return;
      if (Array.isArray(node)) {
        for (const item of node) walk(item, depth + 1);
        return;
      }
      const rawId = node.top_level_post_id || node.ft_ent_identifier || node.post_id || node.story_fbid || node.subscription_target_id;
      if (rawId && typeof rawId === 'string' && rawId.length >= 8) {
        collectPost(node, rawId);
      }
      for (const key of Object.keys(node)) {
        const val = node[key];
        if (val && typeof val === 'object') walk(val, depth + 1);
      }
    };

    for (const root of jsonRoots) walk(root, 0);
  } catch (_) {}
  diag.jsonPosts = postsById.size - jsonPostCountBefore;
  // --- 2) Kod bloklarını unescape et (gönderi işaretlemeleri burada) ---
  const codeRoots = [];
  try {
    doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('code').forEach(code => {
      try {
        const div = document.createElement('div');
        div.innerHTML = code.textContent || '';
        codeRoots.push(div);
      } catch (_) {}
    });
  } catch (_) {}

  // --- 3) Her gönderi için bilgi doldur ---
  for (const post of postsById.values()) {
    // a) Canlı DOM'da ara (başlık/zaman gerçek metinlerle burada)
    try {
      const liveLink = document.querySelector(
        `a[href*="/posts/${post.id}"]` +
        `, a[href*="story_fbid=${post.id}"]` +
        `, a[href*="?fbid=${post.id}"]`
      );
      if (liveLink) {
        const c = findContainer(liveLink);
        if (c && c !== liveLink) {
          extractText(post, c);
          extractTime(post, c);
        }
        // Gerçek URL: canlı DOM linkinin href'i (uydurma URL üretme)
        try {
          const realHref = liveLink.getAttribute('href');
          if (realHref) post.url = new URL(realHref, location.href).href;
        } catch (_) {}
      }
    } catch (_) {}

    if (post.description) continue;

    // b) Unescape edilmiş kod bloklarında ara
    for (const croot of codeRoots) {
      try {
        const l = croot.querySelector(
          `a[href*="/posts/${post.id}"]` +
          `, a[href*="story_fbid=${post.id}"]` +
          `, a[href*="?fbid=${post.id}"]`
        );
        if (!l) continue;
        const c = findContainer(l);
        if (c && c !== l) {
          extractText(post, c);
          extractTime(post, c);
          break;
        }
      } catch (_) {}
    }
  }

  const posts = Array.from(postsById.values());

  posts.sort((a, b) => b.id.localeCompare(a.id));
  return posts;
}

/**
 * Gerçek DOM'dan tüm gönderi linklerini ve bilgilerini toplar.
 *
 * Yöntem (facebook-scraper + apify-actor teknikleri):
 * 1) Gönderi kökleri: [data-ft*="top_level_post_id"] blokları -> kesin gönderi id'si
 *    (fbid DEĞİL; fbid fotoğraf id'sidir, bozuk link üretir)
 * 2) Gerçek URL: kök içindeki en iyi linkin GERÇEK href'i kullanılır
 *    (groups/.../posts/.. | share/p/.. | photo/?fbid=.. | videos/..)
 * 3) Yedek: kök bulunamazsa link taraması (aynı gönderinin tüm linkleri
 *    tek kökte birleşir -> mükerrer yok)
 */
function collectPosts(groupUrl) {
  // groupIdFromUrl: /groups/feed/ gibi ayrılmış yollarda '' döner
  const groupId = groupIdFromUrl(groupUrl);

  const posts = [];
  const seen = new Set();

  // --- ID çıkarıcılar ---
  const pickIdFromFt = (el) => {
    const dft = el.getAttribute('data-ft');
    if (!dft) return null;
    try {
      const j = JSON.parse(dft.replace(/&quot;/g, '"'));
      return String(j.top_level_post_id || j.ft_ent_identifier || '');
    } catch (_) { return null; }
  };

  const ID_PATTERN = '((?:pfbid[a-zA-Z0-9]+)|\\d{8,})';

  const idPatterns = [
    new RegExp(`/groups/[^/]+/posts/${ID_PATTERN}`),
    new RegExp(`/groups/[^/]+/permalink/${ID_PATTERN}`),
    new RegExp(`/groups/[^/]+/p/${ID_PATTERN}`),
    new RegExp(`/groups/[^/]+/buy_sell_discussion/${ID_PATTERN}`),
    new RegExp(`/groups/[^/]+/multi_permalinks/${ID_PATTERN}`),
    new RegExp(`/posts/${ID_PATTERN}`),
    new RegExp(`/permalink/${ID_PATTERN}`),
    new RegExp(`/p/${ID_PATTERN}`),
    new RegExp(`\\bstory_fbid=${ID_PATTERN}`),
    new RegExp(`\\bpost_id=${ID_PATTERN}`),
    new RegExp(`/share/p/${ID_PATTERN}`),
    new RegExp(`/share/v/${ID_PATTERN}`),
    new RegExp(`\\bvideo_id=${ID_PATTERN}`),
    new RegExp(`/videos/${ID_PATTERN}`),
    new RegExp(`/reel/${ID_PATTERN}`),
    new RegExp(`[?&]fbid=${ID_PATTERN}`),
    new RegExp(`[?&]set=gm\\.${ID_PATTERN}`),
    new RegExp(`[?&]set=oa\\.${ID_PATTERN}`),
    new RegExp(`/photo\\?fbid=${ID_PATTERN}`),
    new RegExp(`/photo/\\?fbid=${ID_PATTERN}`),
    new RegExp(`/photo\\.php\\?fbid=${ID_PATTERN}`),
    new RegExp(`/media/set/\\?set=oa\\.${ID_PATTERN}`)
  ];
  const pickIdFromHref = (href) => {
    for (const p of idPatterns) {
      const m = href.match(p);
      if (m) return m[1];
    }
    return null;
  };

  // FOTOĞRAF LİNKİNDEN GERÇEK GÖNDERİ ID'Sİ
  // TEŞHİS (09.08.2026): pano linki tıklanınca açıklama görünmüyordu.
  // Sebep: link fotoğraf kalıcı bağlantısına gidiyor (photo?fbid=...), o sayfa
  // yalnızca fotoğrafı ve yorumları gösterir — gönderi metnini göstermez.
  // Oysa aynı URL'deki set=pcb.<id> / set=gm.<id> parametresi GÖNDERİNİN
  // kendi id'sidir (ör. photo?fbid=122131302795224919&set=pcb.1485574623591316
  // -> gönderi 1485574623591316). Bu id ile kanonik /groups/<g>/posts/<id>
  // linki üretilir; hem açıklama görünür hem de GraphQL'den gelen aynı
  // gönderiyle id eşleşip mükerrer kayıt oluşmaz.
  const postIdFromSetParam = (href) => {
    const m = String(href || '').match(/[?&]set=(?:pcb|gm)\.(\d{8,})/);
    return m ? m[1] : null;
  };

  /**
   * Bir linkten gönderi id'si ve kullanılacak href'i birlikte çözer.
   * set=pcb./set=gm. bulunursa href boş döner; makePost o zaman kanonik
   * grup gönderi linkini üretir (fotoğraf linkini değil).
   */
  const resolveIdAndHref = (href) => {
    const setId = postIdFromSetParam(href);
    if (setId) return { id: setId, href: '' };
    return { id: href ? pickIdFromHref(href) : null, href: href };
  };

  // --- En iyi linki seç: gönderi linki > share > story_fbid > foto/video ---
  const rankHref = (href) => {
    if (/\/groups\/[^\/]+\/posts\//.test(href) || /\/posts\//.test(href)) return 0;
    if (/\/groups\/[^\/]+\/permalink\//.test(href) || /\/permalink\//.test(href)) return 1;
    if (/\/buy_sell_discussion\//.test(href) || /\/multi_permalinks\//.test(href)) return 1;
    if (/\bstory_fbid=/.test(href) || /\bpost_id=/.test(href)) return 2;
    if (/\/share\/p\//.test(href)) return 3;
    if (/\/share\/v\//.test(href)) return 4;
    if (/\/videos\/|\/watch\/|\/reel\/|video_id=/.test(href)) return 5;
    if (/\bfbid=/.test(href) || /\/photo/.test(href)) return 6;
    if (/\/media\/set\//.test(href)) return 6;
    return 7;
  };

  const pickBestLink = (root) => {
    let best = null, bestRank = 99;
    root.querySelectorAll('a[href]').forEach(a => {
      const href = a.getAttribute('href') || '';
      if (!href || href === '#') return;
      const rank = rankHref(href);
      if (rank < bestRank) { bestRank = rank; best = a; }
    });
    return best;
  };

  const toAbsolute = (href) => {
    try { return new URL(href, location.href).href; } catch (_) { return href; }
  };

  const makePost = (id, href, root) => {
    // Birleşik akışta (/groups/feed/) her kart farklı bir gruba ait olabilir;
    // grup önce KARTTAN, bulunamazsa taranan URL'den alınır.
    const cardGroup = root ? findGroupInfo(root) : { id: '', name: '' };
    const effectiveGroupId = cardGroup.id || groupId;

    let url = href ? toAbsolute(href) : '';
    if (!url) {
      if (id.startsWith('synth')) {
        // Gerçek gönderi linki yok (id içerik hash'i): uydurma /posts/{id} linki
        // ÜRETME (404 verir) — grubun sayfasına yönlendir, panoda işaretle.
        url = effectiveGroupId
          ? `https://www.facebook.com/groups/${effectiveGroupId}/`
          : groupUrl;
      } else {
        url = effectiveGroupId
          ? `https://www.facebook.com/groups/${effectiveGroupId}/posts/${id}`
          : `https://www.facebook.com/story.php?story_fbid=${id}`;
      }
    }

    const post = {
      id: id,
      url: url,
      title: '',
      description: '',
      author: '',
      groupName: cardGroup.name || currentGroupName,
      groupId: effectiveGroupId,
      time: '',
      timestamp: 0,
      likes: 0,
      comments: 0,
      noDirectLink: id.startsWith('synth')
    };

    // data-ft JSON'undan kesin zaman damgası (facebook-scraper tekniği):
    // page_insights[].post_context.publish_time -> unix saniye
    if (root && root.getAttribute) {
      const dft = root.getAttribute('data-ft');
      if (dft) {
        try {
          const j = JSON.parse(dft.replace(/&quot;/g, '"'));
          const pi = j && j.page_insights;
          if (pi) {
            for (const key of Object.keys(pi)) {
              const pt = pi[key] && pi[key].post_context && pi[key].post_context.publish_time;
              if (pt) { post.timestamp = Number(pt); break; }
            }
          }
        } catch (_) {}
      }
    }

    if (root && root !== document.body) {
      extractAuthor(post, root);
      extractText(post, root);
      extractTime(post, root);
      extractStats(post, root);
    }

    return post;
  };

  // --- 0) [role="article"] TABANLI DOĞRUDAN KART TARAMASI (ÖNCELİKLİ) ---
  // TEŞHİS SONUCU (02.08.2026): Güncel Facebook grup akışında kanonik
  // /groups/X/posts/ID linki neredeyse hiç yok (rawPosts=0, group_post linki
  // 97 linkten sadece 2-4 tanesi). Bu yüzden eskiden yalnızca "önce link bul,
  // sonra karta tırman" mantığı çalışıyordu; link yoksa (çoğu gönderide durum bu)
  // gönderi ya tamamen atlanıyor ya da fotoğraf küçük-resmi linkinden yanlış/dar
  // bir container'a tırmanıp yazarsız-metinsiz boş kart üretiyordu (withText 38/62
  // gibi — %39 boş kart). Çözüm: sayfadaki HER role="article" elemanını doğrudan
  // gerçek bir ilan kartı kabul et; id'yi varsa linkten, yoksa gönderi içeriğinin
  // sabit hash'inden üret. Böylece linksiz gönderiler artık kaybolmuyor/bozulmuyor.
  const articleRoots = [];
  try {
    document.querySelectorAll('[role="article"], [data-testid="post_search_item"]').forEach(el => {
      // İç içe article'ları ele: yalnızca en dıştaki kökü kart say
      if (el.closest('[role="article"], [data-testid="post_search_item"]') !== el) return;
      // Yorum kutusu yanlışlıkla article işaretlenmiş olabilir, ele
      if (el.closest('[role="comment"], div[aria-label*="Yorum"], div[aria-label*="Comment"]')) return;
      articleRoots.push(el);
    });
  } catch (_) {}

  const hashText = (str) => {
    let h = 0;
    for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
    return Math.abs(h).toString(36);
  };

  for (const aRoot of articleRoots) {
    // role="article" gönderi GARANTİSİ değil: bu grupta akışta 62 gönderi
    // varken yalnızca 2 article vardı ve ikisi de grup arayüzü kartıydı.
    let aText = '';
    try { aText = (aRoot.textContent || '').trim().replace(/\s+/g, ' '); } catch (_) {}
    if (isGroupChromeRoot(aRoot, aText)) continue;
    if (isReelRoot(aRoot)) { reelSkipCount++; continue; }

    let id = pickIdFromFt(aRoot);
    let href = '';
    if (!id) {
      const bestLink = pickBestLink(aRoot);
      const rawHref = bestLink ? (bestLink.getAttribute('href') || '') : '';
      const resolved = resolveIdAndHref(rawHref);
      id = resolved.id;
      href = resolved.href;
    }
    if (!id || id.length < 8) {
      // Gerçek id yok: gönderi içeriğinin İLK ~80 karakterinden sabit hash üret
      // ("Daha fazlasını gör" genişlemesi sondan eklendiği için baştaki karakterler
      // turlar arasında stabil kalır -> aynı gönderi tekrar taransa da aynı id çıkar).
      let snippet = '';
      try { snippet = (aRoot.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 80); } catch (_) {}
      if (!snippet || snippet.length < 10) continue; // neredeyse boş kart, atla
      id = 'synth' + hashText(snippet);
    }
    if (seen.has(id)) continue;
    seen.add(id);
    posts.push(makePost(id, href, aRoot));
  }

  // --- 0b) div[role="feed"] DOĞRUDAN ÇOCUKLARI (KART KÖKÜ OLARAK) ---
  // TEŞHİS SONUCU (08.08.2026, KKTC ARABA PAZARI grubu): articleCount=2 iken
  // sayfada 65 gönderi vardı; yani bu grup akışında Facebook role="article"
  // KULLANMIYOR (feedRoleExists=true, ama article yok). Kartlar bu yüzden
  // fotoğraf linkinden findContainer() ile yukarı tırmanarak bulunuyordu ve
  // çoğu zaman gönderi metnini içermeyen dar bir div'e denk geliyordu
  // -> 65 gönderinin yalnızca 33'ünde metin vardı (withText=33).
  //
  // Comet akışında her gönderi div[role="feed"] elemanının DOĞRUDAN çocuğudur.
  // Kökü oradan almak tırmanmaya göre çok daha güvenilir ve kartın tamamını
  // (yazar + metin + zaman) kapsar. Link taramasından ÖNCE çalışır ki aynı
  // gönderi için bu iyi kök, tırmanmayla bulunan kötü köke üstün gelsin.
  const feedChildRoots = [];
  try {
    const feedEl = document.querySelector('div[role="feed"]');
    if (feedEl) {
      for (const child of Array.from(feedEl.children)) {
        if (!child || child.nodeType !== 1) continue;
        // role="article" kökleri yukarıda zaten işlendi
        if (child.matches('[role="article"], [data-testid="post_search_item"]')) continue;
        if (child.querySelector('[role="article"], [data-testid="post_search_item"]')) continue;
        feedChildRoots.push(child);
      }
    }
  } catch (_) {}

  for (const root of feedChildRoots) {
    let snippet = '';
    try { snippet = (root.textContent || '').trim().replace(/\s+/g, ' '); } catch (_) {}
    // Gönderi kutusu / kenar çubuğu / akış etiketi gibi kartları ele
    if (snippet.length < 20) continue;
    if (isGroupChromeRoot(root, snippet)) continue;
    if (isReelRoot(root)) { reelSkipCount++; continue; }

    let id = pickIdFromFt(root);
    let href = '';
    if (!id) {
      const bestLink = pickBestLink(root);
      const rawHref = bestLink ? (bestLink.getAttribute('href') || '') : '';
      const resolved = resolveIdAndHref(rawHref);
      id = resolved.id;
      href = resolved.href;
    }
    if (!id || id.length < 8) {
      id = 'synth' + hashText(snippet.slice(0, 80));
      href = '';
    }
    if (seen.has(id)) continue;
    seen.add(id);
    posts.push(makePost(id, href, root));
  }

  // --- 1) data-ft kökleri (facebook-scraper'ın kesin yöntemi) ---
  let roots = [];
  try {
    roots = Array.from(document.querySelectorAll('[data-ft*="top_level_post_id"]'));
  } catch (_) {}

  if (roots.length > 0) {
    // İç içe kökleri ele: yalnızca en dıştakileri işle
    roots = roots.filter(r => {
      try { return r.closest('[data-ft*="top_level_post_id"]') === r; } catch (_) { return true; }
    });

    for (const root of roots) {
      let id = pickIdFromFt(root);
      const bestLink = pickBestLink(root);
      const href = bestLink ? (bestLink.getAttribute('href') || '') : '';
      if (!id) id = pickIdFromHref(href);
      if (!id || id.length < 8 || seen.has(id)) continue;
      seen.add(id);
      posts.push(makePost(id, href, root));
    }
  }

  // --- 2) Link taraması: her zaman çalıştır, sonuçları birleştir ---
  // ÖNEMLİ: Linkler container'a değil KENDİ id'lerine göre gruplanır.
  // Eski yöntem container'a göre grupluyordu; ortak ata bulunursa (ör. tüm
  // feed'i saran div[data-pagelet]) TÜM linkler tek kökte toplanıyor ve
  // yalnızca 1 gönderi kaydediliyordu -> sayfadaki ilanların çoğu kaybolur.
  {
    const selectors = [
      'a[href*="/posts/"]',
      'a[href*="/permalink/"]',
      'a[href*="/p/"]',
      'a[href*="/multi_permalinks/"]',
      'a[href*="/buy_sell_discussion/"]',
      'a[href*="story_fbid="]',
      'a[href*="post_id="]',
      'a[href*="fbid="]',
      'a[href*="set=gm."]',
      'a[href*="set=oa."]',
      'a[href*="/share/p/"]',
      'a[href*="/share/v/"]',
      'a[href*="/photo.php"]',
      'a[href*="/photo/"]',
      'a[href*="/story.php"]',
      'a[href*="/videos/"]',
      'a[href*="/watch/"]',
      'a[href*="/reel/"]',
      'a[href*="video_id="]'
    ];

    const byCanonical = new Map();
    const photoByContainer = new Map();
    document.querySelectorAll(selectors.join(',')).forEach(link => {
      const rawHref = link.getAttribute('href');
      if (!rawHref || rawHref === '#') return;
      if (REEL_URL_RE.test(rawHref)) { reelSkipCount++; return; }  // Reels alınmıyor
      // set=pcb./set=gm. varsa bu bir fotoğraf linki DEĞİL, gönderi linkidir
      const resolved = resolveIdAndHref(rawHref);
      const id = resolved.id;
      if (!id || id.length < 8) return;
      const href = resolved.href;
      // href boşaldıysa (kanonik gönderi id'si bulundu) en yüksek öncelik
      const rank = href ? rankHref(href) : 0;
      const container = findContainer(link);

      if (rank >= 6) {
        if (container && container.querySelectorAll) {
          const current = photoByContainer.get(container);
          if (!current || rank < current.rank) photoByContainer.set(container, { link, rank });
        }
        return;
      }

      const cur = byCanonical.get(id);
      if (!cur || rank < cur.rank) byCanonical.set(id, { link, rank, container, href });
    });

    for (const [id, { container, href }] of byCanonical) {
      if (seen.has(id)) continue;
      seen.add(id);
      posts.push(makePost(id, href, container));
    }

    for (const [container, { link }] of photoByContainer) {
      if (!container || !container.querySelectorAll) continue;
      const hasCanonical = container.querySelector(
        'a[href*="/posts/"], a[href*="/permalink/"], a[href*="story_fbid="], a[href*="/share/p/"], a[href*="/share/v/"]'
      );
      if (hasCanonical) continue;
      const resolved = resolveIdAndHref(link.getAttribute('href') || '');
      const id = resolved.id;
      if (!id || seen.has(id)) continue;
      seen.add(id);
      posts.push(makePost(id, resolved.href, container));
    }
  }

  // --- 3) Script payload'lardan gönderi id'leri (apify searchFbPayloads tekniği) ---
  // Facebook, sayfa verisini <script> içindeki JSON payload'lara gömer; DOM'da
  // linki görünmeyen gönderiler bile burada bulunur. story_fbid/top_level_post_id
  // gönderi id'sidir (fbid fotoğraf id'sidir, karıştırma). Her zaman çalışır;
  // id çakışması seen seti ile önlenir.
  {
    const extra = [];
    const extraSeen = new Set();
    const ID_STR = '(?:pfbid[a-zA-Z0-9]+|\\d{8,})';
    const idRegexes = [
      new RegExp(`(?:top_level_post_id|post_id|story_fbid|ft_ent_identifier)\\s*[:=]\\s*["'\\\\]?(${ID_STR})`, 'g'),
      new RegExp(`"(?:top_level_post_id|post_id|story_fbid|ft_ent_identifier)"\\s*:\\s*"(${ID_STR})"`, 'g')
    ];
    document.querySelectorAll('script').forEach(s => {
      const t = s.textContent || '';
      if (t.length < 300) return;
      if (!/result|story_fbid|post_id|top_level_post_id/.test(t)) return;
      for (const rx of idRegexes) {
        let m;
        while ((m = rx.exec(t)) !== null) {
          const id = m[1];
          if (!id || id.length < 8) continue;
          if (seen.has(id) || extraSeen.has(id)) continue;
          extraSeen.add(id);
          extra.push({
            id: id,
            url: `https://www.facebook.com/story.php?story_fbid=${id}`,
            title: '',
            description: '',
            time: '',
            timestamp: 0,
            likes: 0,
            comments: 0
          });
        }
      }
    });
    posts.push(...extra);
  }

  // --- 4) SON SÜZGEÇ: çıkarılan metne göre grup arayüzü kartlarını ele ---
  // Link taraması (bölüm 2) kök seçemediğinde kenar çubuğundaki fotoğraf
  // linklerinden de kart üretebiliyor; hangi yoldan gelirse gelsin metni
  // grup arayüzüne benzeyen kartlar burada elenir.
  const cleaned = posts.filter(p => {
    // Reels: URL'den kaçan olursa burada da elenir
    if (REEL_URL_RE.test(p.url || '')) { reelSkipCount++; return false; }
    const text = ((p.title || '') + ' ' + (p.description || '')).trim();
    if (!text) return true; // metinsiz kartın kararını background'daki süzgeç verir
    return !GROUP_CHROME_START_RE.test(text) && !GROUP_CHROME_ANY_RE.test(text.slice(0, 200));
  });

  cleaned.sort((a, b) => b.id.localeCompare(a.id));
  return cleaned;
}

/**
 * Linkin ait olduğu gönderi container'ını bulur.
 * Markup'tan bağımsız: "içinde tam olarak 1 gönderi linki barındıran en yakın
 * ata" ilkesiyle çalışır; böylece Facebook markup'ı değişse bile kart bulunur.
 * Bilinen işaretler (role="article" vb.) yoksa dahi geri dönüş olarak çalışır.
 */
function findContainer(link) {
  if (!link) return null;

  // 1) role="article" her zaman tam gönderi kartıdır
  let c = link.closest('[role="article"], [data-testid="post_search_item"]');
  if (c) return c;

  // 2) Yeni FB: FeedUnit pagelet'i
  c = link.closest('[data-pagelet*="FeedUnit"], [data-ad-rendering-role]');
  if (c) return c;

  // 3) Tırmanma yöntemi: Küçük zaman damgası span'lerini atlayarak
  // içinde en az 50 karakter metin ve en az 1 [dir="auto"] mesaj bloğu barındıran
  // tam gönderi kartını bul
  let el = link.parentElement;
  for (let i = 0; i < 20 && el && el !== document.body && el !== document.documentElement; i++) {
    try {
      const textLen = (el.textContent || '').trim().length;
      const dirAutoCount = el.querySelectorAll ? el.querySelectorAll('[dir="auto"]').length : 0;

      if (textLen > 50 && dirAutoCount >= 1) {
        const role = el.getAttribute ? el.getAttribute('role') : null;
        if (role !== 'feed') {
          return el;
        }
      }
    } catch (_) {}
    el = el.parentElement;
  }

  return link.parentElement || link;
}

const GROUP_SECTION_WORDS = [
  'hakkında', 'about', 'grup hakkında', 'about this group', 'özel grup',
  'açık grup', 'public group', 'private group', 'üye', 'üye sayısı', 'üyeler',
  'members', 'kurallar', 'grup kuralları', 'rules', 'group rules',
  'öne çıkanlar', 'featured', 'tartışma', 'discussion', 'konular',
  'etkinlikler', 'events', 'medya', 'media', 'dosyalar', 'files',
  'satış konuları', 'buy and sell', 'yazı yaz', 'yazı yazın', 'ne düşünüyorsun',
  'create post', 'write something', 'duyurular', 'announcements', 'reklam',
  'satılık ilanlar', 'öne çıkan', 'grup türü'
];

// Grup arayüzü (kenar çubuğu / başlık / akış etiketi) metinleri.
// TEŞHİS (09.08.2026): panoya "Hakkında", "Grubu kuran: ...",
// "Yeni gönderiler", "Herkes grupta kimlerin olduğunu ve neler
// paylaştıklarını görebilir." kartları düşüyordu. Bunlar gönderi değil;
// bu sayfadaki 2 role="article" elemanı da gerçek gönderi değil (articleCount=2
// iken akışta 62 gönderi vardı) — bu yüzden içerikten de elenmeleri gerekiyor.
// DİKKAT — BİRLEŞİK AKIŞ UYUMU:
// /groups/feed/ sayfasında her GERÇEK ilan kartının başlığında grup adı ve
// çoğu zaman "Herkese açık grup" gibi ifadeler geçer. Bu ifadeler serbestçe
// aranırsa gerçek ilanlar arayüz kartı sanılıp elenir. Bu yüzden desenler
// ikiye ayrıldı:
//   1) START: yalnızca metnin BAŞINDA geçerse arayüz kartıdır
//      ("Hakkında ...", "Grubu kuran: ...", "Yeni gönderiler")
//   2) ANY: nerede geçerse geçsin arayüz metnidir (ilan metninde bulunmaz)
const GROUP_CHROME_START_RE = new RegExp(
  '^(hakkında|about|grubu kuran|grup kuran|yeni gönderiler|new posts|' +
  'öne çıkanlar|featured|son etkinlik|recent activity|grup kuralları|' +
  'group rules|grup türü|önerilen gruplar|suggested groups|' +
  'keşfet|discover|senin için|for you)\\b', 'i'
);

const GROUP_CHROME_ANY_RE = new RegExp(
  '(herkes grupta kimlerin olduğunu|bu grubu herkes bulabilir|' +
  'anyone can see who.s in the group|visible to anyone|' +
  'yakınlardaki medya|nearby media)', 'i'
);

const GROUP_CHROME_RE = new RegExp(
  GROUP_CHROME_START_RE.source + '|' + GROUP_CHROME_ANY_RE.source, 'i'
);

const CHROME_ROOT_SELECTOR =
  '[role="complementary"], aside, nav, [role="navigation"], [role="banner"], ' +
  '[data-pagelet*="GroupAbout"], [data-pagelet*="LeftRail"], [data-pagelet*="RightRail"], ' +
  '[data-pagelet*="ProfileTilesFeed"], [aria-label*="Hakkında"], [aria-label*="About"]';

/**
 * Bir kart kökünün gerçek bir ilan mı yoksa grup arayüzü mü olduğuna karar
 * verir. Hem yapısal (kenar çubuğu/gezinme içinde mi) hem içerik bazlı bakar.
 */
function isGroupChromeRoot(root, text) {
  try {
    if (root && root.closest && root.closest(CHROME_ROOT_SELECTOR)) return true;
  } catch (_) {}
  const t = (text || '').trim();
  if (t.length < 12) return true;
  if (isGroupSectionText(t)) return true;
  if (GROUP_CHROME_START_RE.test(t)) return true;
  if (GROUP_CHROME_ANY_RE.test(t.slice(0, 200))) return true;
  return false;
}

function isGroupSectionText(text) {
  if (!text) return true;
  const lower = text.toLowerCase().trim();

  if (GROUP_SECTION_WORDS.includes(lower)) return true;
  if (/^[\d.,KMB\s]+(bin|milyon)?\s*(üye|member|üyeler|members)/i.test(lower)) return true;

  return false;
}

function isUserProfileLink(el) {
  if (!el || !el.getAttribute) return false;
  const href = el.getAttribute('href') || '';
  if (!href || href === '#' || href.startsWith('javascript:')) return false;

  if (href.includes('/user/') || href.includes('profile.php') || href.includes('/people/')) {
    return true;
  }

  const NON_USER_PATHS = [
    '/groups/', '/posts/', '/permalink/', '/p/', '/photo', '/videos/',
    '/watch/', '/reel/', '/share/', '/events/', '/media/', '/search/',
    '/hashtag/', '/stories/', '/login/', '/checkpoint/', '/help/',
    '/settings/', '/notifications/', '/buy_sell_discussion/', '/about/'
  ];

  for (const path of NON_USER_PATHS) {
    if (href.includes(path)) return false;
  }

  try {
    const path = new URL(href, location.href).pathname;
    const parts = path.split('/').filter(Boolean);
    if (parts.length === 1 && !NON_USER_PATHS.some(p => path.includes(p))) {
      return true;
    }
  } catch (_) {}

  return false;
}

/**
 * Yazar adındaki gürültüleri temizler ve geçerliliğini kontrol eder.
 */
function cleanAuthorName(str, groupName) {
  if (!str) return '';
  let name = str
    .split('\n')[0]
    .replace(/·.*/, '')
    .replace(/\(.*?\)/g, '')
    .replace(/\b(Takip Et|Follow|Katıldı|Grup Üyesi|Yönetici|Moderatör|Kurucu|Topluluk Lideri)\b.*/i, '')
    .trim();

  if (groupName && name.toLowerCase() === groupName.toLowerCase()) return '';
  if (isGroupSectionText(name)) return '';
  if (NOISE_WORDS.includes(name)) return '';
  if (/^(Beğen|Like|Yorum|Comment|Paylaş|Share|Daha fazla|Gönderi|Grup|Üye|Admin|Facebook)$/i.test(name)) return '';
  if (/^\d+\s*(sa|dk|gün|gün önce|saat|dakika|min|hour|hr|d|m|y)$/i.test(name)) return '';
  if (name.length < 2 || name.length > 50) return '';

  return name;
}

/**
 * İlanı veren kullanıcının/yazarın adını yalnızca gerçek profil linklerinden ve
 * grup bölüm başlıklarını eleyerek çıkarır.
 */
function extractAuthor(post, root) {
  try {
    if (!root || root === document || root === window.document) return;

    if (root.closest && root.closest('[aria-label*="Hakkında"], [data-pagelet*="GroupAbout"], [role="complementary"], aside')) {
      return;
    }

    const groupName = post.groupName || '';

    const headings = root.querySelectorAll('h2, h3, h4, h5, strong, [role="heading"]');
    for (const heading of headings) {
      if (heading.closest('[role="comment"]')) continue;
      if (heading.closest('div[aria-label*="Yorum"], div[aria-label*="Comment"]')) continue;

      const profileLink = Array.from(heading.querySelectorAll('a')).find(isUserProfileLink);
      if (profileLink) {
        const name = cleanAuthorName(profileLink.textContent || '', groupName);
        if (name) {
          post.author = name;
          return;
        }
      }

      if (heading.tagName === 'A' && isUserProfileLink(heading)) {
        const name = cleanAuthorName(heading.textContent || '', groupName);
        if (name) {
          post.author = name;
          return;
        }
      }
    }

    const links = root.querySelectorAll('a[href], a[role="link"]');
    for (const el of links) {
      if (el.closest('[role="comment"]')) continue;
      if (el.closest('div[aria-label*="Yorum"], div[aria-label*="Comment"]')) continue;

      if (isUserProfileLink(el)) {
        const name = cleanAuthorName(el.textContent || '', groupName);
        if (name) {
          post.author = name;
          return;
        }
      }
    }
  } catch (_) {}
}

/**
 * Başlık ve açıklamayı çıkarır.
 * Facebook'ta gönderi metni genelde div[dir="auto"] bloklarında yer alır.
 */
const NOISE_WORDS = [
  'Daha fazlasını gör', 'See more', 'Beğen', 'Like', 'Yorum', 'Comment',
  'Paylaş', 'Share', 'Tüm yorumları gör', 'View all comments',
  'İletişime geç', 'Şimdi satın al', 'Buy now', 'Daha fazla yorum'
];

// "Daha fazlasını gör" düğmesinin Türkçe karşılığı Facebook'ta çoğunlukla
// "Devamını Gör". Kod yalnızca "devamını oku" arıyordu; bu yüzden uzun ilanlar
// ne genişletiliyor ne de etiket metinden eleniyordu.
const SEE_MORE_RE = /(daha fazlasını gör|devamını gör|devamını oku|see more|see original|show more)/i;

// Gönderi BAŞLIĞINDA (yazar satırında) ve alt aksiyon çubuğunda geçen etiketler.
// TEŞHİS (08.08.2026): metinsiz fotoğraf ilanlarında tek [dir="auto"] bloğu
// yazarın "Yönetici" rozeti oluyordu; panoda başlık ve açıklama olarak
// "Yönetici / Yönetici" yazan kartlar üretiliyordu.
const BADGE_RE = new RegExp(
  '^(yönetici|yönetici tarafından|admin|administrator|moderatör|moderator|' +
  'grup üyesi|group member|yeni üye|new member|en çok katkıda bulunan|' +
  'top contributor|takip et|following|follow|takip ediliyor|' +
  'sponsorlu|sponsored|şimdi ara|call now|mesaj gönder|send message|' +
  'daha fazla bilgi|learn more|ilgileniyorum|henüz yorum yok|' +
  'ilk yorum yapan sen ol|be the first to comment|en alakalı|most relevant|' +
  // Paylaşılan video gönderilerinde görünen etiketler
  'orijinal ses|original audio|reels|makara|sesi aç|sesi kapat|videoyu oynat|' +
  // Sayfa/uygulama başlığı: kart köküne <h1>Facebook</h1> karışıp başlık
  // olarak "Facebook" yazılıyordu.
  'facebook|meta|gönderiyi gör|see post|fotoğrafı gör)$', 'i'
);

// "5 sa", "2 gün önce", "12 dk" ve Facebook'un kısa biçimi "11s" / "6s"
// (s = saat). Tek harfli 's' eksikti; "11s" ilan metnine başlık olarak
// giriyor, zaman alanı da boş kalıyordu.
const TIME_ONLY_RE = /^\d+\s*(sn|dk|sa|s|g|h|w|y|d|m|saat|dakika|saniye|gün|hafta|ay|yıl|min|hour|day|week)(\s*önce|\s*ago)?$/i;

// Paylaşılan gönderinin başlığındaki tarih satırı: "1 Ağustos, 15:37",
// "27 Tem" (kısaltmalı), "12 Temmuz 2025", "August 1 at 3:37 PM"
const MONTHS_RE =
  'ocak|oca|şubat|şub|mart|mar|nisan|nis|mayıs|may|haziran|haz|temmuz|tem|' +
  'ağustos|ağu|eylül|eyl|ekim|eki|kasım|kas|aralık|ara|' +
  'january|jan|february|feb|march|april|apr|june|jun|july|jul|august|aug|' +
  'september|sep|sept|october|oct|november|nov|december|dec';
const DATE_LINE_RE = new RegExp(
  '^(\\d{1,2}\\s+(' + MONTHS_RE + ')|(' + MONTHS_RE + ')\\s+\\d{1,2})\\.?' +
  '(\\s+\\d{4})?([,\\s]+(saat\\s*|at\\s*)?\\d{1,2}[:.]\\d{2}(\\s*[AP]M)?)?$', 'i'
);

/** Gönderi metnine karışmaması gereken başlık/rozet/zaman satırlarını eler. */
function isChromeLine(line, authorName) {
  if (!line) return true;
  const t = line.trim();
  if (NOISE_WORDS.includes(t)) return true;
  if (BADGE_RE.test(t)) return true;
  if (TIME_ONLY_RE.test(t)) return true;
  if (DATE_LINE_RE.test(t)) return true;
  if (authorName && t.toLocaleLowerCase('tr-TR') === authorName.toLocaleLowerCase('tr-TR')) return true;
  return false;
}

// Gönderi BAŞLIK satırının işaretleri: "Bahri, Dikmen Girne'de. <zaman>
// · Herkese Açık ile paylaşılıyor" — bu satır ilan metni değildir.
const HEADER_CONTAINS_RE =
  /(ile paylaşılıyor|shared with|herkese açık|herkese aÇik|· public|· friends|arkadaşlar)/i;

// Satır sonuna yapışan aksiyon etiketleri: "... satılık (0542...) Yorum Yap"
const TRAILING_ACTION_RE =
  /(?:[\s·•|]*(?:beğen|like|yorum yap|yorumla|comment|paylaş|share|gönder|send|tümünü gör|devamını gör|daha fazlasını gör|see more|buna ifade bırakanları gör))+$/i;

/**
 * Facebook, kazımayı engellemek için gönderi başlığındaki zaman damgasının
 * arasına CSS ile GİZLENMİŞ sahte karakterler serpiştirir. textContent gizli
 * olanları da okuduğu için ortaya "nSpodteors7alc1,f01e9 70:Tg7200011659m873"
 * gibi tokenlar çıkar.
 *
 * Bu tokenların ayırt edici özelliği: uzun olmaları ve harf<->rakam geçişinin
 * çok olması. Gerçek metinde (telefon "05428892823" -> 0 geçiş, plaka
 * "NE 578" -> kısa, "163 bin km" -> ayrı tokenlar) böyle bir yapı olmaz.
 */
function stripObfuscatedTokens(line) {
  return line
    .split(/(\s+)/)
    .map(tok => {
      const t = tok.trim();
      if (t.length < 10) return tok;
      if (!/[a-zA-ZçğıöşüÇĞİÖŞÜ]/.test(t) || !/\d/.test(t)) return tok;
      let transitions = 0;
      for (let i = 1; i < t.length; i++) {
        if (/\d/.test(t[i - 1]) !== /\d/.test(t[i])) transitions++;
      }
      return transitions >= 4 ? '' : tok;
    })
    .join('')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Bir elemanın GÖRÜNEN metnini okur.
 *
 * innerText, textContent'ten iki kritik farkla ayrılır:
 *  1) Satır sonlarını korur. textContent hiç '\n' üretmez; bu yüzden
 *     "ACİL SATILIK FİYAT PİYASA ALTINDA / Nisan note / 2016 / 110.000Km"
 *     şeklindeki çok satırlı ilan metni
 *     "...ALTINDANisan note 2016110.000Km" olarak yapışık çıkıyordu.
 *  2) CSS ile gizlenmiş elemanları OKUMAZ. Facebook kazımayı engellemek için
 *     zaman damgasına gizli sahte karakterler serpiştirir; textContent onları
 *     da alıyordu.
 *
 * jsdom'da innerText yoktur; testlerin çalışması için textContent'e düşer.
 */
function readText(el) {
  if (!el) return '';
  const t = (typeof el.innerText === 'string') ? el.innerText : el.textContent;
  return t || '';
}

/**
 * Bir metin satırını temizler; ilan metni değilse '' döner.
 */
function cleanTextLine(line, authorName) {
  let t = stripObfuscatedTokens(String(line || '').trim());
  t = t.replace(TRAILING_ACTION_RE, '').trim();
  t = t.replace(/^[·•|\s]+|[·•|\s]+$/g, '').trim();
  if (!t) return '';
  if (HEADER_CONTAINS_RE.test(t)) return '';
  // "Bahri, Dikmen Girne'de. ..." -> yazar adıyla başlayan başlık satırı
  if (authorName) {
    const a = authorName.toLocaleLowerCase('tr-TR');
    const low = t.toLocaleLowerCase('tr-TR');
    if (low === a || low.startsWith(a + ',') || low.startsWith(a + ' · ')) return '';
  }
  if (isChromeLine(t, authorName)) return '';
  return t;
}

function extractText(post, root) {
  try {
    if (!root || root === document || root === window.document) {
      post.title = post.title || 'Gönderi';
      return;
    }

    // "Daha fazlasını gör" / "See more" butonlarını genişlet
    try {
      const seeMoreBtns = root.querySelectorAll('div[role="button"], span[role="button"]');
      seeMoreBtns.forEach(btn => {
        const txt = (btn.textContent || '').toLowerCase();
        if (SEE_MORE_RE.test(txt)) {
          btn.click();
        }
      });
    } catch (_) {}

    // Tüm anlamlı metin bloklarını topla
    const textPieces = [];
    const seenTexts = new Set();

    const blocks = root.querySelectorAll('[dir="auto"], [data-ad-preview="message"], [data-testid="post_message"], h1, h2, h3, h4, span[style*="user-select"]');
    blocks.forEach(b => {
      if (b.closest('[role="comment"]')) return;
      if (b.closest('div[aria-label*="Yorum"], div[aria-label*="Comment"]')) return;
      if (b.closest('div[aria-label*="Beğen"], div[aria-label*="Like"]')) return;
      if (b.closest('a[href]')) return;
      // Başlık etiketi (h1-h4) yazarın profil linkini içeriyorsa bu, gönderi
      // metni değil YAZAR ADI başlığıdır — title/description'a karışmasın.
      if (/^H[1-4]$/.test(b.tagName || '')) {
        const hasProfileLink = Array.from(b.querySelectorAll('a[href]')).some(isUserProfileLink);
        if (hasProfileLink) return;
      }

      const raw = readText(b).trim();
      if (!raw || raw.length < 2) return;
      if (/^(?:https?:\/\/|www\.)/i.test(raw)) return;
      if (/^[\w.-]+\.(?:com|net|org|biz|info|xyz|co|me)(?:\/\S*)?$/i.test(raw)) return;

      // Blok içi satırlar ayrı ayrı temizlenir (innerText '\n' üretebilir)
      for (const rawLine of raw.split('\n')) {
        const t = cleanTextLine(rawLine, post.author);
        if (!t) continue;
        if (!seenTexts.has(t)) {
          seenTexts.add(t);
          textPieces.push(t);
        }
      }
    });

    let fullText = textPieces.join('\n').trim();
    if (!fullText) {
      fullText = readText(root).trim();
    }

    // Gürültü satırlarını temizle
    let cleanedLines = fullText
      .split('\n')
      .map(l => cleanTextLine(l, post.author))
      .filter(l => l.length > 0)
      .filter(l => !/^(?:https?:\/\/|www\.)/i.test(l))
      .filter(l => !/^[\w.-]+\.(?:com|net|org|biz|info|xyz|co|me)(?:\/\S*)?$/i.test(l))
      .filter(l => !/gönderisinden fotoğraflar|photos from/i.test(l));

    // Aynı metin hem başlık bloğunda hem gövde bloğunda geçebiliyor
    // ("ACİL SATILIK FİYAT PİYASA ALTINDA" iki kez çıkıyordu). Başka bir
    // satırın İÇİNDE geçen satırları ele; kısa satırlar (ör. "2016") yanlışlıkla
    // silinmesin diye yalnızca 15+ karakterliklere uygulanır.
    cleanedLines = cleanedLines.filter((line, i) =>
      line.length < 15 ||
      !cleanedLines.some((other, j) => j !== i && other.length > line.length && other.includes(line))
    );

    fullText = cleanedLines.join('\n').trim();

    if (!fullText) {
      post.title = post.title || 'Gönderi';
      post.description = post.description || '';
      return;
    }

    const lines = fullText.split('\n').map(l => l.trim()).filter(Boolean);
    let title = lines[0] || 'Gönderi';
    let desc = lines.slice(1).join('\n').trim();

    if (!desc && title.length > 80) {
      const dotIndex = title.indexOf('. ');
      if (dotIndex > 10) {
        desc = title.substring(dotIndex + 1).trim();
        title = title.substring(0, dotIndex + 1).trim();
      }
    }

    if (title.length > 150) title = title.substring(0, 150);
    if (desc.length > 1500) desc = desc.substring(0, 1500);

    post.title = title || 'Gönderi';
    post.description = desc;
  } catch (_) {
    post.title = post.title || 'Gönderi';
  }
}

function extractTime(post, root) {
  try {
    // Kesin timestamp: abbr[data-store*='time'] → JSON {time: unix}
    const ds = root.querySelector('abbr[data-store*="time"]');
    if (ds) {
      try {
        const j = JSON.parse(ds.getAttribute('data-store'));
        if (j && j.time) post.timestamp = Number(j.time);
      } catch (_) {}
    }

    // DİKKAT: Eskiden buradaki seçicide çıplak `span[aria-label]` vardı ve
    // kartta ilk bulunan aria-label'li span alınıyordu. Bu çoğu zaman zaman
    // damgası değil, tepki/etkileşim düğmesi oluyordu; panoda saat yerine
    // "Buna ifade bırakanları gör" yazıyordu. Artık adaylar taranır ve
    // yalnızca gerçekten ZAMANA benzeyen değer kabul edilir.
    const accept = (value) => {
      const v = (value || '').trim();
      if (!v || v.length > 60) return false;
      if (!TIME_ONLY_RE.test(v) && !DATE_LINE_RE.test(v)) return false;
      post.time = v;
      return true;
    };

    // 1) İşaretli adaylar (aria-label / title taşıyanlar)
    const labelled = root.querySelectorAll(
      'abbr, time, [data-utime], a[aria-label], span[aria-label], [class*="timestamp"]'
    );
    for (const el of labelled) {
      if (accept(el.getAttribute('aria-label')) ||
          accept(el.getAttribute('title')) ||
          accept(readText(el))) return;
    }

    // 2) Yedek: Facebook zaman damgasını çoğu zaman işaretsiz bir span/a
    // içinde verir ("11s", "3 sa", "27 Tem"). Kalıplar katı olduğu için
    // düz metin taraması güvenli; maliyeti sınırlamak adına ilk 80 eleman.
    const plain = root.querySelectorAll('span, a, abbr, time');
    const limit = Math.min(plain.length, 80);
    for (let i = 0; i < limit; i++) {
      if (accept(readText(plain[i]))) return;
    }
  } catch (_) {}
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

/**
 * "1.2K" / "34" / "2,400" gibi sayıları parse eder.
 */
function parseCount(str) {
  const m = String(str).replace(/\s/g, '').match(/^([\d.,]+)([KMB])?$/i);
  if (!m) return null;
  let n = parseFloat(m[1].replace(',', '.'));
  if (m[2]) {
    const u = m[2].toUpperCase();
    n *= u === 'K' ? 1000 : u === 'M' ? 1e6 : 1e9;
  }
  return Math.round(n);
}

/**
 * Beğeni ve yorum sayılarını çıkarır (apify-actor-facebook tekniği):
 * - Beğeni: butonun aria-label'i "Like: 34 people reacted" / "Beğen: 34 kişi"
 * - Yorum: "3 yorum" / "6 comments" metin eşleşmesi
 */
function extractStats(post, root) {
  try {
    const likeEl = root.querySelector('[aria-label*="Like:"], [aria-label*="Beğen:"]');
    if (likeEl) {
      const label = likeEl.getAttribute('aria-label') || '';
      const m = label.match(/([\d.,]+)\s*(?:people|kişi|person|users?|kullanıcı)/i)
        || label.match(/([\d.,]+)/);
      if (m) {
        const n = parseCount(m[1]);
        if (n != null) post.likes = n;
      }
    }

    for (const el of root.querySelectorAll('span[dir="auto"], a[href*="?comment_id="], [role="button"] span')) {
      const t = (el.textContent || '').trim();
      const m = t.match(/([\d.,KMB]+)\s+(?:yorum|comments?)/i);
      if (m) {
        const n = parseCount(m[1]);
        if (n != null) { post.comments = n; break; }
      }
    }
  } catch (_) {}
}