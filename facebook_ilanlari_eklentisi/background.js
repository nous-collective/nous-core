// background.js - Facebook Grup İlan Panosu Service Worker
// Tarama stratejisi: Arka planda gerçek bir sekmeyi açar (kullanıcının oturumuyla),
// content.js sayfayı kaydırıp gönderileri gerçek DOM'dan çıkarır.
// Queue mantığı ile gruplar sırayla taranır, masterFeed güncellenir, badge ayarlanır.

const MAX_GROUP_COUNT = 15;
// content.js'in tarama bütçesi ~150 sn (bkz. SCROLL_BUDGET_MS) + fetch/parse payı.
// Eski 180 sn'lik sınır bu bütçenin altında kalıp taramayı zaman aşımına
// uğratıyor, sekme sonuç yazılmadan kapatılıyordu.
const TAB_TIMEOUT_MS = 300000;
const MAX_LOG_ENTRIES = 200;
// Feed'de tutulacak süre (gönderi yaşı ve keşif zamanı için ortak eşik).
const RETENTION_MS = 1 * 24 * 60 * 60 * 1000;

// BİRLEŞİK GRUP AKIŞI
// Kullanıcının üye olduğu TÜM grupların gönderilerini tek sayfada gösterir.
// Tek sekmede tüm gruplar tarandığı için grup grup gezmekten çok daha hızlı
// ve Facebook'a çok daha az istek yapılır. Her kartın grubu content.js
// tarafından kartın kendisinden çıkarılır.
const UNIFIED_FEED_URL = 'https://www.facebook.com/groups/feed/';
const UNIFIED_FEED_SOURCE = { name: 'Tüm Gruplar', url: UNIFIED_FEED_URL, unified: true };

// Kullanıcının üye olduğu grupların listelendiği sayfa (grup keşfi için)
const GROUPS_LIST_URL = 'https://www.facebook.com/groups/joins/';
const DISCOVER_TIMEOUT_MS = 90000;

/**
 * Taranacak kaynakları belirler.
 *
 * BİRİNCİL STRATEJİ: gruplara TEK TEK girmek. Birleşik akış (/groups/feed/)
 * sınırlı sayıda gönderi gösterip "Hepsini Gördün" diyor; grup sayfaları
 * sorting_setting=CHRONOLOGICAL ile çok daha derine iniyor. Bu yüzden
 * birleşik akış varsayılan olarak KAPALI.
 */
async function getScanSources() {
  const { groups, scanUnifiedFeed } = await chrome.storage.local.get(['groups', 'scanUnifiedFeed']);
  const list = [];
  if (scanUnifiedFeed === true) list.push(UNIFIED_FEED_SOURCE);
  if (Array.isArray(groups)) {
    list.push(...groups.filter(g => g && g.url && g.enabled !== false));
  }
  return list;
}

let scanning = false;

// KALICI TARAMA KİLİDİ
// `scanning` yalnızca bellekte; MV3'te service worker tarama ortasında
// sonlandırılıp yeniden başlatılabildiği için bayrak sıfırlanıyor ve İKİNCİ
// bir tarama başlayabiliyordu (log: 14:32:19 ve 14:33:17 taramaları üst üste).
// İki tarama da başta masterFeed'i okuyup sonunda geri yazdığı için sonra
// biten, diğerinin eklediği ilanları eziyordu -> feed birikmiyordu.
const SCAN_LOCK_TTL_MS = TAB_TIMEOUT_MS + 120000;

async function acquireScanLock() {
  const { scanLock } = await chrome.storage.local.get('scanLock');
  if (scanLock && (Date.now() - scanLock) < SCAN_LOCK_TTL_MS) return false;
  await chrome.storage.local.set({ scanLock: Date.now() });
  return true;
}

/** Uzun taramalarda kilidin bayatlamaması için zaman damgasını tazeler. */
async function touchScanLock() {
  try { await chrome.storage.local.set({ scanLock: Date.now() }); } catch (_) {}
}

async function releaseScanLock() {
  try { await chrome.storage.local.remove('scanLock'); } catch (_) {}
}

// Kusursuz Gelişmiş Loglama ve Teşhis Sistemi
async function writeLog(level, tag, msg, data = null) {
  try {
    console.log(`[FBT][${level.toUpperCase()}] ${tag} ${msg}`, data || '');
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
    if (logList.length > MAX_LOG_ENTRIES) logList.shift();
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
  await writeLog('info', '[sys]', msg);
}

// Logları temizle
async function clearLogs() {
  await chrome.storage.local.set({ logs: [] });
}

chrome.runtime.onInstalled.addListener(async (details) => {
  await updateBadgeCount();
  await clearScanAlarm();
  // Panoyu yalnızca ilk kurulumda aç; her sürüm güncellemesinde değil.
  if (details && details.reason === 'install') {
    try {
      chrome.tabs.create({ url: 'dashboard.html' });
    } catch (_) {}
  }
});

chrome.runtime.onStartup.addListener(async () => {
  await clearScanAlarm();
  await updateBadgeCount();
});

// Eylem tıklandığında dashboard'u aç
chrome.action.onClicked.addListener(() => {
  chrome.tabs.create({ url: 'dashboard.html' });
});

// Mesaj dinleyici
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Otomatik tarama kapalı: ayarlardan gelen eski 'updateAlarm' isteği
  // yeni alarm kurmaz, varsa mevcut olanı temizler.
  if (message.action === 'updateAlarm') {
    clearScanAlarm();
    sendResponse({ success: true, autoScanDisabled: true });
    return true;
  }
  if (message.action === 'rescan') {
    getScanSources().then((sources) => {
      if (sources.length === 0) {
        sendResponse({ success: false, error: 'Taranacak kaynak yok. Ayarlardan birleşik akışı açın veya grup ekleyin.' });
        return;
      }
      if (scanning) {
        sendResponse({ success: false, error: 'Tarama zaten devam ediyor.' });
        return;
      }
      performScan(true).catch(async e => {
        await writeLog('error', '[scan]', 'Manuel tarama hatası: ' + e.message);
      });
      sendResponse({ success: true, started: true });
    }).catch(e => sendResponse({ success: false, error: e.message }));
    return true;
  }
  // 'autoScan' KASITLI olarak kaldırıldı: tarama yalnızca kullanıcı
  // "Yenile"ye bastığında ('rescan') başlar.
  if (message.action === 'discoverGroups') {
    if (scanning) {
      sendResponse({ success: false, error: 'Tarama sürerken grup keşfi yapılamaz.' });
      return true;
    }
    discoverAndSaveGroups()
      .then(r => sendResponse({ success: true, ...r }))
      .catch(async e => {
        await writeLog('error', '[discover]', 'Grup keşfi hatası: ' + e.message);
        sendResponse({ success: false, error: e.message });
      });
    return true;
  }
  if (message.action === 'updateBadge') {
    updateBadgeCount();
    sendResponse({ success: true });
    return true;
  }
  if (message.action === 'testOnce') {
    getScanSources().then((sources) => {
      if (sources.length === 0) {
        sendResponse({ success: false, error: 'Taranacak kaynak yok. Ayarlardan birleşik akışı açın veya grup ekleyin.' });
        return;
      }
      if (scanning) {
        sendResponse({ success: false, error: 'Tarama zaten devam ediyor.' });
        return;
      }
      performScan(true).catch(async e => {
        await writeLog('error', '[scan]', 'Test taraması hatası: ' + e.message);
      });
      sendResponse({ success: true, started: true });
    }).catch(e => sendResponse({ success: false, error: e.message }));
    return true;
  }
});

// OTOMATİK TARAMA KAPALI (kullanıcı tercihi).
// Tarama yalnızca panodaki "Yenile" düğmesiyle başlar. Önceki sürümlerden
// kalmış bir 'groupScan' alarmı varsa tetiklendiğinde tarama başlatmadan
// temizlenir; böylece eski kurulumlarda arka planda kendiliğinden sekme
// açılmaya devam etmez.
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== 'groupScan') return;
  clearScanAlarm();
});

// Tarama sırasında content.js'ten gelen keep-alive portu.
// Port bağlantısı açık kaldığı sürece Chrome service worker'ı kapatmaz.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'scanKeepAlive') return;
  port.onMessage.addListener(() => {});
  port.onDisconnect.addListener(() => {});
});

/** Zamanlanmış tarama alarmını kaldırır (otomatik tarama kapalı). */
function clearScanAlarm() {
  return new Promise(resolve => {
    try {
      chrome.alarms.clear('groupScan', () => resolve());
    } catch (_) {
      resolve();
    }
  });
}

/**
 * Tüm grupları kuyruk halinde sırayla tarar.
 * Her grup için arka planda bir sekme açılır, sayfa kaydırılır,
 * content.js gönderileri çıkarır ve sonuç geri döner.
 */
async function performScan(isManual = false) {
  if (scanning) {
    console.log('Tarama zaten sürüyor, atlandı.');
    if (isManual) throw new Error('Tarama zaten devam ediyor. Biraz bekleyip tekrar deneyin.');
    return;
  }
  // Bellekteki bayrak service worker yeniden başlayınca sıfırlandığı için
  // asıl koruma storage'daki kilit.
  if (!(await acquireScanLock())) {
    await log('Tarama atlandı: başka bir tarama sürüyor (kalıcı kilit).');
    if (isManual) throw new Error('Tarama zaten devam ediyor. Biraz bekleyip tekrar deneyin.');
    return;
  }
  scanning = true;

  try {
    await log('Tarama başladı (isManual=' + isManual + ')');
    const { masterFeed } = await chrome.storage.local.get('masterFeed');
    const sources = await getScanSources();
    if (sources.length === 0) {
      await log('HATA: Taranacak kaynak yok (birleşik akış kapalı ve grup listesi boş)');
      if (isManual) throw new Error('Taranacak kaynak yok. Ayarlardan birleşik akışı açın veya grup ekleyin.');
      return;
    }

    // Güvenlik: çok fazla kaynak eklenmişse sınırla
    const activeGroups = sources.slice(0, MAX_GROUP_COUNT);

    let feed = masterFeed || [];
    const feedAtStart = feed.length;
    await log('Feed başlangıç boyutu: ' + feedAtStart);
    const allNewPosts = [];
    const scanGroups = [];
    const pruneStats = { byDiscovered: 0, byAge: 0, byLimit: 0 };

    // Aynı gönderinin yeniden görülmesini yakalamak için grup bazlı kovalar.
    const existingByGroup = new Map();
    // Aynı ilanın FARKLI gruplarda yeniden paylaşılmasını yakalamak için
    // gruptan BAĞIMSIZ içerik indeksi. Kopya sayacı buradan işler.
    const contentIndex = new Map();
    for (const p of feed) {
      const key = p.groupName || '';
      if (!existingByGroup.has(key)) existingByGroup.set(key, []);
      existingByGroup.get(key).push(p);

      const ck = contentKeyOf(p);
      if (ck && !contentIndex.has(ck)) contentIndex.set(ck, p);
    }
    let mergedCopiesTotal = 0;

    for (const group of activeGroups) {
      const groupResult = { name: group.name, found: 0, newOnes: 0, skippedDuplicate: 0, mergedCopies: 0, skippedEmpty: 0, skippedPhoto: 0, skippedOld: 0, error: null, diag: null };
      try {
        await randomDelay(2000, 4000);
        await touchScanLock();

        await log('Sekme açılıyor: ' + group.name + ' (' + group.url + ')');
        const result = await scanGroupViaTab(group);
        const posts = result.posts || [];
        groupResult.diag = result.diag ? { ...result.diag, finalTabUrl: result.finalTabUrl } : null;

        await log('[' + group.name + '] ' + posts.length + ' gönderi | ' + JSON.stringify(groupResult.diag));
        console.log(`[${group.name}] ${posts.length} gönderi bulundu.`, groupResult.diag || '');
        groupResult.found = posts.length;

        // Yalnızca son 1 gün içindeki gönderiler + mükerrer ayıklama.
        const cutoffSeconds = Math.floor((Date.now() - RETENTION_MS) / 1000);

        // Mükerrer karşılaştırması aynı GRUBUN kayıtlarına karşı yapılır.
        // Birleşik akışta her gönderi farklı bir gruba ait olduğu için
        // kaynağın adına göre tek bir kova kullanmak YANLIŞ olur; kovalar
        // gönderinin kendi grup adına göre kurulur.
        const bucketFor = (name) => {
          const key = name || '';
          if (!existingByGroup.has(key)) existingByGroup.set(key, []);
          return existingByGroup.get(key);
        };

        for (const post of posts) {
          if (post.timestamp && post.timestamp < cutoffSeconds) {
            groupResult.skippedOld++;
            continue;
          }

          // Metinsiz kart panoda işe yaramaz: başlık 'Gönderi' fallback'i de
          // metin sayılmaz (extractText metin bulamayınca bunu koyar).
          const hasText = (post.description && post.description.trim()) ||
            (post.title && post.title.trim() && post.title.trim() !== 'Gönderi');
          if (!hasText) {
            groupResult.skippedEmpty++;
            continue;
          }

          // Grup adı: birleşik akışta gönderinin KENDİ grubu (content.js
          // karttan çıkarır); yoksa taranan kaynağın adı.
          const postGroupName = post.groupName || group.name;
          const bucket = bucketFor(postGroupName);

          // 1) AYNI GÖNDERİ Mİ? (id/URL) — sonraki taramada aynı ilanı tekrar
          // görmek. Kopya DEĞİLDİR, sayaç artmaz; yalnızca eksik alanlar dolar.
          const samePosting = bucket.find(ex => isSamePosting(ex, post));
          if (samePosting) {
            if (!samePosting.description && post.description) samePosting.description = post.description;
            if (!samePosting.author && post.author) samePosting.author = post.author;
            if (!samePosting.timestamp && post.timestamp) samePosting.timestamp = post.timestamp;
            if (!samePosting.likes && post.likes) samePosting.likes = post.likes;
            if (!samePosting.comments && post.comments) samePosting.comments = post.comments;
            groupResult.skippedDuplicate++;
            continue;
          }

          // 2) AYNI İÇERİK Mİ? (gruplar arası dahil) — asıl KOPYA. Tek kartta
          // birleşir, sayaç artar, kopyanın kendi linki saklanır.
          const contentKey = contentKeyOf(post);
          const contentMatch = contentKey ? contentIndex.get(contentKey) : null;
          if (contentMatch && isSameContent(contentMatch, post)) {
            contentMatch.sources = sourcesOf(contentMatch);
            const already = contentMatch.sources.some(s =>
              normalizePostUrl(s.url) === normalizePostUrl(post.url));
            if (already) {
              // Bu kopya daha önce birleştirilmişti; sonraki taramada yeniden
              // görüldü. Sayaç artmamalı ama teşhiste kaybolmamalı da —
              // aksi halde "found" ile sayaçların toplamı tutmaz.
              groupResult.skippedDuplicate++;
            } else {
              contentMatch.sources.push({
                groupName: postGroupName,
                groupId: post.groupId || '',
                url: post.url || '',
                timestamp: post.timestamp || 0
              });
              contentMatch.copies = contentMatch.sources.length;
              groupResult.mergedCopies++;
              mergedCopiesTotal++;
            }
            // NOT: discoveredAt KASITLI olarak güncellenmiyor — kart listede
            // zıplamasın ve saveFeed budaması özgün takvimine göre işlesin.
            continue;
          }

          // 3) Yeni ilan
          post.groupName = postGroupName;
          post.isRead = false;
          post.discoveredAt = Date.now();
          post.copies = 1;
          post.sources = [{
            groupName: postGroupName,
            groupId: post.groupId || '',
            url: post.url || '',
            timestamp: post.timestamp || 0
          }];
          feed.push(post);
          bucket.push(post);
          if (contentKey && !contentIndex.has(contentKey)) contentIndex.set(contentKey, post);
          allNewPosts.push(post);
          groupResult.newOnes++;
        }

        // Her gruptan sonra feed'i kaydet -> dashboard anında güncellenir
        feed = await saveFeed(feed, scanGroups, allNewPosts.length, { feedAtStart, pruneStats, mergedCopiesTotal });

        await randomDelay(1000, 2000);
      } catch (groupErr) {
        console.error(`Hata [${group.name}]:`, groupErr.message);
        groupResult.error = groupErr.message;
        await log('HATA [' + group.name + ']: ' + groupErr.message);
      }
      scanGroups.push(groupResult);
    }

    // Son tarama logu
    feed = await saveFeed(feed, scanGroups, allNewPosts.length, { feedAtStart, pruneStats, mergedCopiesTotal });

    // Yeni ilan varsa desktop ve Telegram bildirimi göster
    if (allNewPosts.length > 0) {
      try {
        await chrome.notifications.create('newPosts_' + Date.now(), {
          type: 'basic',
          iconUrl: 'icons/icon128.png',
          title: 'Yeni ilanlar bulundu',
          message: allNewPosts.length + ' yeni ilan eklendi' +
            (mergedCopiesTotal > 0 ? ' (' + mergedCopiesTotal + ' tekrar birleştirildi)' : ''),
          priority: 2
        });
      } catch (_) {}

      try {
        const { botToken, chatId } = await chrome.storage.local.get(['botToken', 'chatId']);
        if (botToken && chatId) {
          const mergedNote = mergedCopiesTotal > 0
            ? `_(${mergedCopiesTotal} tekrar paylaşım tek ilanda birleştirildi)_\n\n`
            : '';
          const msgText = `📢 *Yeni ${allNewPosts.length} İlan Bulundu!*\n\n` + mergedNote +
            allNewPosts.slice(0, 5).map(p => `• *${p.groupName}*${p.author ? ` (👤 ${p.author})` : ''}: ${p.title || 'Gönderi'}\n${p.url}`).join('\n\n');
          await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: chatId,
              text: msgText,
              parse_mode: 'Markdown',
              disable_web_page_preview: false
            })
          });
        }
      } catch (tgErr) {
        console.warn('Telegram bildirim hatası:', tgErr.message);
      }
    }

    await updateBadgeCount();
    await log('Tarama tamam. ' + allNewPosts.length + ' yeni gönderi, ' + mergedCopiesTotal + ' kopya birleştirildi, feed boyutu: ' + feed.length);
    console.log(`Tarama tamam. ${allNewPosts.length} yeni gönderi.`);
  } catch (err) {
    console.error('Tarama hatası:', err.message);
    await log('TARAMA HATASI: ' + err.message);
    if (isManual) throw err;
  } finally {
    scanning = false;
    await releaseScanLock();
  }
}

function normalizePostText(value) {
  return String(value || '')
    .toLocaleLowerCase('tr-TR')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\bgönderi\b/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function normalizePostUrl(value) {
  try {
    const url = new URL(value);
    url.hash = '';
    url.searchParams.delete('set');
    url.searchParams.delete('refid');
    url.searchParams.delete('__tn__');
    return url.href.replace(/\/$/, '');
  } catch (_) {
    return String(value || '').split('#')[0].replace(/\/$/, '');
  }
}

// İçerik anahtarı için asgari uzunluk. Kısa metinler ("Satılık", "Acil")
// farklı ilanlarda da aynı olabildiği için birleştirmede kullanılmaz.
const MIN_CONTENT_KEY_LEN = 30;

/**
 * AYNI GÖNDERİ Mİ? (aynı ilanın yeniden görülmesi)
 * id veya kanonik URL eşleşmesi. Bu bir "kopya" DEĞİLDİR — sonraki taramada
 * aynı gönderiyi tekrar görmekten ibarettir, sayaç artmamalıdır.
 */
function isSamePosting(existing, candidate) {
  if (!existing || !candidate) return false;
  if (existing.id && candidate.id && existing.id === candidate.id) return true;

  const existingUrl = normalizePostUrl(existing.url);
  const candidateUrl = normalizePostUrl(candidate.url);
  return !!(existingUrl && candidateUrl && existingUrl === candidateUrl);
}

/**
 * Bir gönderinin içerik anahtarı; yoksa '' döner (birleştirmeye girmez).
 * Başlık + açıklama normalize edilir.
 */
function contentKeyOf(post) {
  if (!post) return '';
  const text = normalizePostText(`${post.title || ''} ${post.description || ''}`);
  return text.length >= MIN_CONTENT_KEY_LEN ? text : '';
}

/**
 * AYNI İÇERİK Mİ? (aynı ilanın farklı bir gönderi olarak yeniden paylaşılması)
 * Bu KOPYA sayılır ve sayaç artar.
 *
 * DİKKAT: Burada 5 dakikalık zaman damgası koruması YOK. Eski samePost'ta
 * vardı ve gruplar arası birleştirmeyi baştan imkânsız kılıyordu: aynı ilanı
 * 5 gruba yaymak dakikalar sürer. Yaş penceresi zaten RETENTION_MS (1 gün).
 * Yazar koruması korunur: metin aynı ama satıcı farklıysa ayrı ilanlardır.
 */
function isSameContent(existing, candidate) {
  if (!existing || !candidate) return false;
  const a = contentKeyOf(existing);
  const b = contentKeyOf(candidate);
  if (!a || !b || a !== b) return false;

  if (existing.author && candidate.author &&
      normalizePostText(existing.author) !== normalizePostText(candidate.author)) return false;
  return true;
}

/**
 * Geriye dönük uyumluluk: eski çağrılar ve testler için korunur.
 * Aynı gönderi VEYA aynı içerik (aynı grup içinde) ise true.
 */
function samePost(existing, candidate, groupName) {
  if (!existing || !candidate) return false;
  if (existing.groupName && groupName && existing.groupName !== groupName) return false;
  if (isSamePosting(existing, candidate)) return true;
  if (!isSameContent(existing, candidate)) return false;
  if (existing.timestamp && candidate.timestamp &&
      Math.abs(existing.timestamp - candidate.timestamp) > 300) return false;
  return true;
}

/** Bir gönderinin kaynak (kopya) listesini geriye dönük uyumlu okur. */
function sourcesOf(post) {
  if (Array.isArray(post.sources) && post.sources.length > 0) return post.sources;
  return [{
    groupName: post.groupName || '',
    groupId: post.groupId || '',
    url: post.url || '',
    timestamp: post.timestamp || 0
  }];
}

/**
 * Feed'den süresi geçmiş gönderileri temizler, sıralar, 500 ile sınırlar ve
 * kaydeder. Tarama logunu da günceller.
 * @returns {Promise<Array>} Kaydedilen (filtrelenmiş) feed. Çağıran bu diziyle
 *   devam etmelidir; aksi halde budama/sınırlama yerel kopyaya yansımaz.
 */
async function saveFeed(feed, scanGroups, totalFound, extra) {
  const cutoff = Date.now() - RETENTION_MS;
  const cutoffSeconds = Math.floor(cutoff / 1000);
  const stats = (extra && extra.pruneStats) || { byDiscovered: 0, byAge: 0, byLimit: 0 };
  stats.byDiscovered = 0;
  stats.byAge = 0;
  stats.byLimit = 0;

  feed = feed.filter(p => {
    if (!p.discoveredAt || p.discoveredAt < cutoff) { stats.byDiscovered++; return false; }
    if (p.timestamp && p.timestamp < cutoffSeconds) { stats.byAge++; return false; }
    return true;
  });

  feed.sort((a, b) => b.discoveredAt - a.discoveredAt);
  if (feed.length > 500) {
    stats.byLimit = feed.length - 500;
    feed = feed.slice(0, 500);
  }

  await chrome.storage.local.set({ masterFeed: feed });

  await chrome.storage.local.set({
    scanLog: {
      lastRun: Date.now(),
      groups: scanGroups,
      totalFound: totalFound,
      // Feed'in neden birikmediğini tahmin etmeden görebilmek için
      feedAtStart: extra ? extra.feedAtStart : undefined,
      feedSaved: feed.length,
      mergedCopies: extra ? extra.mergedCopiesTotal : undefined,
      pruned: { ...stats }
    }
  });

  return feed;
}

/**
 * Bir grup için arka planda sekme açar, sayfanın tam yüklenmesini bekler,
 * content.js'e gönderi çıkarma emri verir, sonucu alır ve sekmeyi kapatır.
 * @param {Object} group - { name, url }
 * @returns {Promise<Object>} { posts, diag, finalTabUrl }
 */
async function scanGroupViaTab(group) {
  // Tek grup sayfalarında Facebook'un "Yeni Gönderiler" (CHRONOLOGICAL)
  // sıralamasını zorla. Birleşik akışta (/groups/feed/) bu parametre
  // geçersizdir ve yönlendirmeye yol açabilir; olduğu gibi açılır.
  let url = group.url;
  if (!group.unified) {
    try {
      const u = new URL(group.url);
      u.searchParams.set('sorting_setting', 'CHRONOLOGICAL');
      url = u.toString();
    } catch (_) {
      const sep = group.url.includes('?') ? '&' : '?';
      url = group.url + sep + 'sorting_setting=CHRONOLOGICAL';
    }
  }

  return withFacebookTab(url, async (tabId, scanKey) => {
    // Content script'e gönderi çıkarma emri gönder; sonucu storage'dan al
    // (content.js kendi içinde "tepeye dön + yeniden topla" ikinci geçişini de yapar)
    const result = await requestExtraction(tabId, {
      action: 'extractPosts',
      groupUrl: group.url,
      groupName: group.name,
      scanKey: scanKey
    }, scanKey);

    // Teşhis: sekmenin son gerçek URL'si (redirect olmuş mu?)
    let finalTabUrl = '';
    try {
      const tabInfo = await chrome.tabs.get(tabId);
      finalTabUrl = tabInfo.url || '';
    } catch (_) {}

    return {
      posts: (result && result.posts) || [],
      diag: (result && result.diag) || null,
      finalTabUrl: finalTabUrl
    };
  });
}

/**
 * Facebook'ta geçici bir sekme açar, işi yaptırır, sekmeyi kapatıp önceki
 * sekmeye döner. Sekme yaşam döngüsü tek yerde toplansın diye ayrıldı
 * (tarama ve grup keşfi aynı mantığı paylaşır).
 *
 * @param {string} url Açılacak adres
 * @param {(tabId: number, scanKey: string) => Promise<any>} work
 */
async function withFacebookTab(url, work) {
  // Benzersiz sonuç anahtarı: content.js sonucu storage'a da yazar,
  // böylece mesaj kanalı koparsa bile sonuç kaybolmaz.
  const scanKey = 'scan_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);

  // İş bitince geri dönmek için şu anki aktif sekmeyi hatırla
  let prevTabId = null;
  try {
    const [prev] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (prev && prev.id) prevTabId = prev.id;
  } catch (_) {}

  // Sekmeyi aktif olarak aç (Chrome gizli sekmelerde React/DOM render'ı kısıtlar)
  const tab = await chrome.tabs.create({ url, active: true });

  try {
    // Sayfanın tamamen yüklenmesini bekle (max 30 sn)
    await waitForTabComplete(tab.id, 30000);
    // İlk render partisi için bekle
    await sleep(3000);
    return await work(tab.id, scanKey);
  } finally {
    try { await chrome.storage.local.remove(scanKey); } catch (_) {}
    try { await chrome.tabs.remove(tab.id); } catch (_) {}
    if (prevTabId) {
      try { await chrome.tabs.update(prevTabId, { active: true }); } catch (_) {}
    }
  }
}

/**
 * "Gruplarım" sayfasını açıp kullanıcının gruplarını toplar ve kayıtlı
 * listeyle id bazında birleştirir (var olanların adını/ayarını EZMEZ).
 * @returns {Promise<{added: number, total: number, groups: Array}>}
 */
async function discoverAndSaveGroups() {
  const found = await withFacebookTab(GROUPS_LIST_URL, async (tabId, scanKey) => {
    const res = await requestDiscovery(tabId, { action: 'discoverGroups', scanKey }, scanKey);
    return (res && res.groups) || [];
  });

  const { groups } = await chrome.storage.local.get('groups');
  const existing = Array.isArray(groups) ? groups.slice() : [];

  // Kayıtlı grupların id'leri (URL'den çözülür; eski kayıtlarda id alanı yok)
  const idOf = (g) => {
    const m = String((g && g.url) || '').match(/\/groups\/([^\/\?#]+)/);
    return m ? m[1] : '';
  };
  const known = new Set(existing.map(idOf).filter(Boolean));

  let added = 0;
  for (const g of found) {
    if (known.has(g.id)) continue;
    known.add(g.id);
    existing.push({ name: g.name, url: g.url, enabled: true });
    added++;
  }

  await chrome.storage.local.set({ groups: existing });
  await log('Grup keşfi: ' + found.length + ' bulundu, ' + added + ' yeni eklendi');
  return { added: added, total: existing.length, found: found.length };
}

/**
 * discoverGroups yanıtını bekler. requestExtraction ile aynı iki kanallı
 * mantık (mesaj yanıtı + storage), ama beklenen alan `groups`.
 */
async function requestDiscovery(tabId, message, scanKey) {
  const start = Date.now();
  let lastError = '';

  while (Date.now() - start < DISCOVER_TIMEOUT_MS) {
    try {
      const data = await chrome.storage.local.get(scanKey);
      const item = data[scanKey];
      if (item && item.done) return item;
    } catch (_) {}

    try {
      const response = await chrome.tabs.sendMessage(tabId, message);
      if (response && response.error) throw new Error(response.error);
      if (response && Array.isArray(response.groups)) return response;
    } catch (err) {
      lastError = err.message || String(err);
    }

    await sleep(1500);
  }

  throw new Error('Grup keşfi zaman aşımı. Son hata: ' + lastError);
}

/**
 * Content script'i tetikler. Sonuç iki kanaldan biriyle alınır:
 *   1) sendMessage yanıtı (hızlı yol)
 *   2) content.js'in storage'a yazdığı sonuç (kanal kopsa bile güvenilir)
 */
async function requestExtraction(tabId, message, scanKey) {
  const start = Date.now();
  let lastError = '';

  while (Date.now() - start < TAB_TIMEOUT_MS) {
    // 1) Storage sonucunu kontrol et
    try {
      const data = await chrome.storage.local.get(scanKey);
      const item = data[scanKey];
      if (item && item.done) return item;
    } catch (_) {}

    // 2) Mesaj kanalı üzerinden dene
    try {
      const response = await chrome.tabs.sendMessage(tabId, message);
      if (response && response.error) throw new Error(response.error);
      if (response && Array.isArray(response.posts)) return response;
    } catch (err) {
      lastError = err.message || String(err);
      const transient = /receiving end|port closed|channel closed|message channel|no tab/i.test(lastError);
      if (!transient) {
        // Kalıcı hata: yine de storage sonucunu beklemeye devam et
        await sleep(2000);
        continue;
      }
    }

    await sleep(1500);
  }

  throw new Error('Tarama yanıtı zaman aşımı. Son hata: ' + lastError);
}

/**
 * Sekmenin yüklenmesi tamamlanana kadar bekler.
 */
function waitForTabComplete(tabId, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      chrome.tabs.onUpdated.removeListener(onUpdate);
      clearTimeout(timer);
      resolve();
    };

    const timer = setTimeout(finish, timeoutMs);

    const onUpdate = (updatedTabId, changeInfo) => {
      if (updatedTabId === tabId && changeInfo.status === 'complete') {
        finish();
      }
    };

    chrome.tabs.onUpdated.addListener(onUpdate);
  });
}

/**
 * Okunmamış gönderi sayısını badge olarak gösterir (0 ise gizler).
 */
async function updateBadgeCount() {
  try {
    const { masterFeed } = await chrome.storage.local.get('masterFeed');
    const feed = masterFeed || [];
    const unread = feed.filter(p => !p.isRead).length;
    if (unread > 0) {
      chrome.action.setBadgeText({ text: String(unread) });
      chrome.action.setBadgeBackgroundColor({ color: '#e41e3f' });
    } else {
      chrome.action.setBadgeText({ text: '' });
    }
  } catch (_) {}
}

function randomDelay(min, max) {
  const ms = Math.floor(Math.random() * (max - min + 1) + min);
  return new Promise(r => setTimeout(r, ms));
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}