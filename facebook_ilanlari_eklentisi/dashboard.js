// dashboard.js - Ortak İlan Panosu Arayüz Mantığı

let currentFilter = 'all';
let currentSearch = '';

document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('refreshBtn').addEventListener('click', async (event) => {
    event.preventDefault();
    const button = document.getElementById('refreshBtn');
    if (button.dataset.scanning === 'true') return;

    button.dataset.scanning = 'true';
    button.textContent = 'Taranıyor...';
    button.style.pointerEvents = 'none';

    chrome.runtime.sendMessage({ action: 'rescan' }, (response) => {
      const messageError = chrome.runtime.lastError;
      if (messageError) {
        button.dataset.scanning = 'false';
        button.textContent = 'Yenile';
        button.style.pointerEvents = '';
        console.error('Tarama başlatma hatası:', messageError.message);
        updateScanInfo({ lastRun: Date.now(), totalFound: 0, groups: [{ name: 'Sistem', found: 0, newOnes: 0, error: messageError.message }] });
        return;
      }

      if (response && response.error) {
        button.dataset.scanning = 'false';
        button.textContent = 'Yenile';
        button.style.pointerEvents = '';
        console.error('Tarama hatası:', response.error);
        updateScanInfo({ lastRun: Date.now(), totalFound: 0, groups: [{ name: 'Sistem', found: 0, newOnes: 0, error: response.error }] });
        return;
      }

      refreshFeed();
    });
  });
  document.getElementById('searchInput').addEventListener('input', (e) => {
    currentSearch = e.target.value.toLowerCase();
    renderFeed();
  });

  // Tümünü Sil butonu
  document.getElementById('clearAllBtn').addEventListener('click', async () => {
    const confirmed = confirm('Tüm taranmış gönderiler silinecek. Emin misiniz?');
    if (!confirmed) return;
    await chrome.storage.local.set({ masterFeed: [] });
    try { chrome.runtime.sendMessage({ action: 'updateBadge' }); } catch (_) {}
    refreshFeed();
  });

  let activeLogFilter = 'all';

  async function renderLogs() {
    const content = document.getElementById('logsContent');
    if (!content) return;

    const { logs } = await chrome.storage.local.get('logs');
    if (!logs || logs.length === 0) {
      content.innerHTML = '<div class="log-line">Henüz log yok. "Yenile" ile tarama başlatın.</div>';
      return;
    }

    let filtered = logs;
    if (activeLogFilter === 'err') {
      filtered = logs.filter(l => l.level === 'error' || l.level === 'warn' || /hata|error|HATA/i.test(l.msg));
    } else if (activeLogFilter === 'scroll') {
      filtered = logs.filter(l => (l.tag && l.tag.includes('scroll')) || /scroll/i.test(l.msg));
    } else if (activeLogFilter === 'extract') {
      filtered = logs.filter(l => (l.tag && (l.tag.includes('extract') || l.tag.includes('content'))) || /author|yazar|gönderi|extract/i.test(l.msg));
    }

    let html = '';
    filtered.slice(-150).forEach(entry => {
      const time = new Date(entry.t).toLocaleTimeString('tr-TR');
      let lvlClass = 'log-info';
      if (entry.level === 'error' || /hata|error|HATA/i.test(entry.msg)) lvlClass = 'log-err';
      else if (entry.level === 'warn') lvlClass = 'log-warn';
      else if (entry.level === 'success') lvlClass = 'log-success';

      const dataStr = entry.data ? ` | ${JSON.stringify(entry.data)}` : '';
      const tagStr = entry.tag ? `${entry.tag} ` : '';
      html += `<div class="log-line ${lvlClass}">[${time}] ${tagStr}${escape(entry.msg)}${escape(dataStr)}</div>`;
    });

    content.innerHTML = html;
    content.scrollTop = content.scrollHeight;
  }

  // Log paneli aç/kapa
  document.getElementById('logsToggle').addEventListener('click', async (e) => {
    e.preventDefault();
    const panel = document.getElementById('logsPanel');
    if (panel.classList.contains('open')) {
      panel.classList.remove('open');
      return;
    }
    await renderLogs();
    panel.classList.add('open');
  });

  // Log filtre butonları
  document.querySelectorAll('[data-logfilter]').forEach(btn => {
    btn.addEventListener('click', async () => {
      document.querySelectorAll('[data-logfilter]').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      activeLogFilter = btn.dataset.logfilter;
      await renderLogs();
    });
  });

  // Logları Temizle
  document.getElementById('clearLogsBtn').addEventListener('click', async () => {
    await chrome.storage.local.set({ logs: [] });
    await renderLogs();
  });

  // Log İndir (.txt)
  document.getElementById('downloadLogsBtn').addEventListener('click', async () => {
    const data = await chrome.storage.local.get(['scanLog', 'logs', 'groups', 'masterFeed']);
    const lines = [];
    lines.push('=== FACEBOOK İLAN PANOSU TEŞHİS VE LOG RAPORU ===');
    lines.push('Tarih: ' + new Date().toLocaleString('tr-TR'));
    lines.push('Eklenti Sürümü: ' + chrome.runtime.getManifest().version);
    lines.push('');
    lines.push('== SON TARAMA BİLGİSİ ==');
    const sl = data.scanLog;
    if (sl && sl.lastRun) {
      lines.push('Zaman: ' + new Date(sl.lastRun).toLocaleString('tr-TR'));
      lines.push('Toplam Bulunan Yeni: ' + sl.totalFound);
      (sl.groups || []).forEach(g => {
        lines.push(`- Grup: ${g.name} | Bulunan: ${g.found} | Yeni: ${g.newOnes} | Hata: ${g.error || '-'}`);
        if (g.diag) lines.push(`  Teşhis: ${JSON.stringify(g.diag)}`);
      });
    } else {
      lines.push('Henüz tarama kaydı yok');
    }
    lines.push('');
    lines.push('== KAYITLI GRUPLAR ==');
    (data.groups || []).forEach(g => lines.push(`- ${g.name}: ${g.url}`));
    lines.push('');
    lines.push(`== FEED DURUMU (${(data.masterFeed || []).length} İlan) ==`);
    (data.masterFeed || []).slice(0, 10).forEach(p => {
      lines.push(`- [${p.groupName}] Yazar: ${p.author || 'Bilinmiyor'} | Başlık: ${p.title || 'Gönderi'} | Link: ${p.url}`);
    });
    lines.push('');
    lines.push('== TÜM HATA VE ÇALIŞMA LOGLARI ==');
    (data.logs || []).forEach(l => {
      const time = new Date(l.t).toLocaleString('tr-TR');
      const tag = l.tag ? `${l.tag} ` : '';
      const dataStr = l.data ? ` | ${JSON.stringify(l.data)}` : '';
      lines.push(`[${time}] [${(l.level || 'info').toUpperCase()}] ${tag}${l.msg}${dataStr}`);
    });

    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Facebook_Ilan_Panosu_Logs_${Date.now()}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  });

  // Teşhis kopyalama
  document.getElementById('diagCopyBtn').addEventListener('click', async (e) => {
    e.preventDefault();
    const data = await chrome.storage.local.get(['scanLog', 'logs', 'groups', 'masterFeed']);
    const lines = [];
    lines.push('== SON TARAMA ==');
    const sl = data.scanLog;
    if (sl && sl.lastRun) {
      lines.push('Zaman: ' + new Date(sl.lastRun).toLocaleString('tr-TR'));
      lines.push('Yeni: ' + sl.totalFound);
      if (sl.feedAtStart !== undefined) {
        lines.push('Feed: başlangıç ' + sl.feedAtStart + ' -> kaydedilen ' + sl.feedSaved +
          ' | budanan: ' + JSON.stringify(sl.pruned || {}));
      }
      if (sl.mergedCopies !== undefined) {
        lines.push('Birleştirilen kopya: ' + sl.mergedCopies);
      }
      (sl.groups || []).forEach(g => {
        lines.push('- ' + g.name + ' | found: ' + g.found + ' | yeni: ' + g.newOnes +
          ' | mükerrer: ' + (g.skippedDuplicate || 0) +
          ' | kopya: ' + (g.mergedCopies || 0) +
          ' | boş: ' + (g.skippedEmpty || 0) +
          ' | eski: ' + (g.skippedOld || 0) +
          ' | hata: ' + (g.error || '-'));
        if (g.diag) lines.push('  diag: ' + JSON.stringify(g.diag));
      });
    } else {
      lines.push('Henüz tarama yok');
    }
    lines.push('');
    lines.push('== GRUPLAR ==');
    (data.groups || []).forEach(g => lines.push('- ' + g.name + ' | ' + g.url));
    lines.push('');
    lines.push('== LOGLAR (son 60) ==');
    (data.logs || []).slice(-60).forEach(l => lines.push('[' + new Date(l.t).toLocaleTimeString('tr-TR') + '] ' + l.msg));
    lines.push('');
    lines.push('Feed boyutu: ' + ((data.masterFeed || []).length));
    const text = lines.join('\n');
    try {
      await navigator.clipboard.writeText(text);
      alert('Teşhis kopyalandı! Mesaja yapıştırın.');
    } catch (_) {
      prompt('Panoya kopyalayamadım. Şu metni kopyalayın:', text);
    }
  });

  // Storage değişikliklerini dinle (background taramayı bitirince otomatik yenile)
  chrome.storage.onChanged.addListener((changes) => {
    if (changes.masterFeed) refreshFeed();
    if (changes.scanLog) {
      const button = document.getElementById('refreshBtn');
      button.dataset.scanning = 'false';
      button.textContent = 'Yenile';
      button.style.pointerEvents = '';
      refreshFeed();
    }
    if (changes.logs && document.getElementById('logsPanel').classList.contains('open')) {
      renderLogs();
    }
  });

  // Pano açıldığında yalnızca kayıtlı ilanlar gösterilir.
  // Tarama KENDİLİĞİNDEN başlamaz; yalnızca "Yenile" düğmesiyle başlar.
  refreshFeed();
});

async function refreshFeed() {
  const result = await chrome.storage.local.get(['masterFeed', 'groups', 'scanLog']);
  const feed = result.masterFeed || [];
  const groups = result.groups || [];
  window._feed = feed;

  // Birleşik akışta (/groups/feed/) ilanlar ayarlarda listelenmeyen
  // gruplardan gelir; filtre düğmeleri bu yüzden AYARLARDAN değil, feed'deki
  // gerçek grup adlarından üretilir. Ayarlardaki gruplar da eklenir ki
  // henüz ilanı olmayan grup listede görünsün.
  // Birleşmiş ilanlar birden fazla gruba ait olabilir: hepsi listelenmeli
  const namesFromFeed = new Set();
  for (const p of feed) for (const n of groupNamesOf(p)) namesFromFeed.add(n);
  for (const g of groups) if (g && g.name) namesFromFeed.add(g.name);
  const groupList = Array.from(namesFromFeed).sort((a, b) => a.localeCompare(b, 'tr'))
    .map(name => ({ name }));

  window._groups = groupList;
  buildFilterButtons(groupList);
  updateScanInfo(result.scanLog);
  renderFeed();
}

/**
 * Son tarama bilgisini gösterir.
 */
function updateScanInfo(log) {
  const el = document.getElementById('scanInfo');
  if (!el) return;
  if (!log || !log.lastRun) {
    el.innerHTML = 'Henüz tarama yapılmadı. Ayarlardan grupları ekleyin veya "Yenile" ile başlatın.';
    return;
  }

  const time = new Date(log.lastRun).toLocaleTimeString('tr-TR');
  let html = `Son tarama: ${time} • Yeni bulunan: ${log.totalFound || 0} ilan`;
  if (log.groups && log.groups.length) {
    html += ' • ';
    html += log.groups.map(g => {
      if (g.error) return `<span class="err">${escape(g.name)}: hata (${escape(g.error)})</span>`;
      let diagText = '';
      if (g.diag) {
        const d = g.diag;
        diagText = ` [${escape(d.strategy || '?')} | article:${d.articleCount ?? '?'} link:${d.linkCount ?? '?'}${d.loginWall ? ' ⚠LOGIN' : ''}${d.fetchStatus ? ' fetch:' + escape(d.fetchStatus) : ''}]`;
      }
      const skipped = (g.skippedDuplicate || g.skippedEmpty || g.skippedPhoto || g.skippedOld)
        ? ` [mükerrer:${g.skippedDuplicate || 0}, boş:${g.skippedEmpty || 0}, foto:${g.skippedPhoto || 0}, eski:${g.skippedOld || 0}]`
        : '';
      return `${escape(g.name)}: ${g.found} ilan${skipped}${diagText}`;
    }).join(' • ');
  }
  el.innerHTML = html;
}

function buildFilterButtons(groups) {
  const container = document.getElementById('filterButtons');
  let allBtn = container.querySelector('[data-filter="all"]');
  if (!allBtn) {
    allBtn = document.createElement('button');
    allBtn.className = 'filter-btn active';
    allBtn.dataset.filter = 'all';
    allBtn.textContent = 'Tümü';
    container.appendChild(allBtn);
  }
  // "Tümü" butonu dashboard.html'de statik olarak da bulunuyor; o durumda
  // yukarıdaki blok atlanıyor ve butona hiç dinleyici bağlanmıyordu
  // (bir gruba filtreledikten sonra "Tümü"ye geri dönülemiyordu).
  if (!allBtn.dataset.bound) {
    allBtn.dataset.bound = '1';
    allBtn.addEventListener('click', () => setFilter('all'));
  }

  groups.forEach((g) => {
    let existing = Array.from(container.querySelectorAll('.filter-btn')).find(b => b.dataset.filter === g.name);
    if (!existing) {
      const btn = document.createElement('button');
      btn.className = 'filter-btn';
      btn.dataset.filter = g.name;
      btn.textContent = g.name;
      btn.addEventListener('click', () => setFilter(g.name));
      container.appendChild(btn);
    }
  });

  const groupNames = new Set(['all', ...groups.map(g => g.name)]);
  container.querySelectorAll('.filter-btn').forEach(btn => {
    if (!groupNames.has(btn.dataset.filter)) btn.remove();
  });
}

function setFilter(filter) {
  currentFilter = filter;
  document.querySelectorAll('.filter-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.filter === filter);
  });
  renderFeed();
}

function renderFeed() {
  const feed = window._feed || [];
  const container = document.getElementById('feedContainer');
  const statBadge = document.getElementById('statBadge');

  let filtered = [...feed];

  // Birleşmiş ilan birden fazla gruba ait olabilir: grup filtresi ve arama
  // kaynak listesindeki TÜM grup adlarına bakmalı, yoksa aynı ilan yalnızca
  // ilk görüldüğü grupta listelenir.
  if (currentFilter !== 'all') {
    filtered = filtered.filter(p => groupNamesOf(p).includes(currentFilter));
  }

  if (currentSearch) {
    filtered = filtered.filter(p =>
      (p.title || '').toLowerCase().includes(currentSearch) ||
      (p.description || '').toLowerCase().includes(currentSearch) ||
      groupNamesOf(p).some(n => n.toLowerCase().includes(currentSearch)) ||
      (p.author || '').toLowerCase().includes(currentSearch)
    );
  }

  filtered.sort((a, b) => (b.discoveredAt || 0) - (a.discoveredAt || 0));

  statBadge.textContent = `${filtered.length} ilan`;

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <h2>İlan bulunamadı</h2>
        <p>Filtreyi değiştirin veya ayarlardan grupları kontrol edin.</p>
      </div>`;
    return;
  }

  const colors = ['c0','c1','c2','c3','c4','c5','c6','c7','c8','c9'];
  const groupColorMap = {};
  window._groups.forEach((g, i) => { groupColorMap[g.name] = colors[i % colors.length]; });

  let html = '';
  filtered.forEach((post) => {
    const isRead = post.isRead || false;
    const groupColor = groupColorMap[post.groupName] || 'c0';
    const timeDisplay = post.time || formatTime((post.timestamp ? post.timestamp * 1000 : 0) || post.discoveredAt);
    const title = post.title || 'Gönderi';
    const description = post.description || '';

    // Beğeni/yorum rozetleri
    const fmtCount = (n) => {
      if (!n) return '0';
      if (n >= 1e6) return (n / 1e6).toFixed(1).replace('.', ',') + 'M';
      if (n >= 1e3) return (n / 1e3).toFixed(1).replace('.', ',') + 'K';
      return String(n);
    };
    const likesChip = post.likes ? `<span class="stat-chip" title="Beğeni">👍 ${fmtCount(post.likes)}</span>` : '';
    const commentsChip = post.comments ? `<span class="stat-chip" title="Yorum">💬 ${fmtCount(post.comments)}</span>` : '';

    // KOPYA ROZETİ: aynı ilan birden fazla kez paylaşılmışsa tek kartta
    // birleşti; kaç kopya olduğunu ve hangi gruplarda göründüğünü göster.
    const copies = copiesOf(post);
    const groupNames = groupNamesOf(post);
    const copiesChip = copies > 1
      ? `<span class="stat-chip" title="${escape(groupNames.join(' • '))}">🔁 ×${copies}</span>`
      : '';

    const statsHtml = (likesChip || commentsChip || copiesChip)
      ? `<div class="card-stats">${copiesChip}${likesChip}${commentsChip}</div>`
      : '';

    // Grup etiketi: birleşmişse "ilk grup +N grup"
    const extraGroups = groupNames.length - 1;
    const groupTagText = (post.groupName || 'Bilinmeyen Grup') +
      (extraGroups > 0 ? ` +${extraGroups} grup` : '');

    // id ve url Facebook'tan geliyor: tırnak/etiket içerirlerse HTML'i bozar
    // (ve enjeksiyona açar). Attribute'a yazmadan önce kaçışlanmalı.
    const safeId = escape(post.id);
    const safeUrl = escape(safeHref(post.url));

    html += `
      <div class="feed-card ${isRead ? 'read' : 'unread'}" data-id="${safeId}">
        <div class="card-header">
          <span class="group-tag ${groupColor}" title="${escape(groupNames.join(' • '))}">${escape(groupTagText)}</span>
          ${post.author ? `<span class="card-author" title="İlanı Veren">👤 ${escape(post.author)}</span>` : ''}
          <span class="card-time">${escape(timeDisplay)}</span>
        </div>
        <div class="card-title">${escape(title)}</div>
        ${description ? `<div class="card-body">${escape(description)}</div>` : ''}
        ${statsHtml}
        ${copies > 1 ? `<div class="card-copies">Bu ilan ${copies} kez paylaşıldı: ${escape(groupNames.join(' • '))}</div>` : ''}
        <div class="card-actions">
          <a href="${safeUrl}" target="_blank" rel="noopener noreferrer">${post.noDirectLink ? 'Grubu Aç (direkt link yok)' : "Facebook'ta Aç"}</a>
          <button class="mark-read-btn" data-id="${safeId}">${isRead ? 'Okundu' : 'Okundu İşaretle'}</button>
          <button class="delete-post-btn" data-id="${safeId}" title="Bu gönderiyi sil">Sil</button>
        </div>
      </div>`;
  });

  container.innerHTML = html;

  container.querySelectorAll('.mark-read-btn').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      await markAsRead(btn.dataset.id);
    });
  });

  // Tek tek silme butonları
  container.querySelectorAll('.delete-post-btn').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const confirmed = confirm('Bu gönderi silinecek. Emin misiniz?');
      if (!confirmed) return;
      await deletePost(btn.dataset.id);
    });
  });

  container.querySelectorAll('.feed-card').forEach(card => {
    card.addEventListener('click', async (e) => {
      if (e.target.tagName === 'A' || e.target.tagName === 'BUTTON') return;
      await markAsRead(card.dataset.id);
    });
  });
}

/**
 * Tek bir gönderiyi siler ve badge'i günceller.
 */
async function deletePost(postId) {
  const result = await chrome.storage.local.get('masterFeed');
  let feed = result.masterFeed || [];
  feed = feed.filter(p => p.id !== postId);
  await chrome.storage.local.set({ masterFeed: feed });
  try { chrome.runtime.sendMessage({ action: 'updateBadge' }); } catch (_) {}
  renderFeed();
}

async function markAsRead(postId) {
  const result = await chrome.storage.local.get('masterFeed');
  let feed = result.masterFeed || [];
  const post = feed.find(p => p.id === postId);
  if (post) {
    post.isRead = true;
    await chrome.storage.local.set({ masterFeed: feed });
    try { chrome.runtime.sendMessage({ action: 'updateBadge' }); } catch (_) {}
    renderFeed();
  }
}

function formatTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  const diff = Math.floor((now - d) / 1000);
  if (diff < 60) return 'az önce';
  if (diff < 3600) return `${Math.floor(diff / 60)} dk önce`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} saat önce`;
  return d.toLocaleDateString('tr-TR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/**
 * Bir ilanın kaynak (kopya) listesi. Eski kayıtlarda `sources` alanı yok —
 * chrome.storage'da şema/migration katmanı olmadığı için her okumada
 * varsayılan üretilmeli.
 */
function sourcesOf(post) {
  if (post && Array.isArray(post.sources) && post.sources.length > 0) return post.sources;
  return [{ groupName: (post && post.groupName) || '', url: (post && post.url) || '' }];
}

/** İlanın göründüğü grup adları (tekilleştirilmiş, sırası korunur). */
function groupNamesOf(post) {
  const names = [];
  for (const s of sourcesOf(post)) {
    const n = (s && s.groupName) || '';
    if (n && !names.includes(n)) names.push(n);
  }
  if (names.length === 0 && post && post.groupName) names.push(post.groupName);
  return names;
}

/** Kaç kopya görüldü (eski kayıtlarda 1). */
function copiesOf(post) {
  if (post && typeof post.copies === 'number' && post.copies > 0) return post.copies;
  return sourcesOf(post).length || 1;
}

function escape(str) {
  if (str === null || str === undefined || str === '') return '';
  const div = document.createElement('div');
  div.textContent = String(str);
  return div.innerHTML;
}

/**
 * Yalnızca http/https bağlantılarına izin verir; javascript:/data: gibi
 * şemaları etkisizleştirir (gönderi URL'leri Facebook DOM'undan geliyor).
 */
function safeHref(url) {
  try {
    const u = new URL(String(url || ''), 'https://www.facebook.com');
    return (u.protocol === 'http:' || u.protocol === 'https:') ? u.href : '#';
  } catch (_) {
    return '#';
  }
}