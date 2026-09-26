// settings.js - Ayarlar sayfası mantığı

document.addEventListener('DOMContentLoaded', async () => {
  await loadSettings();
  document.getElementById('addGroupBtn').addEventListener('click', addEmptyGroup);
  document.getElementById('saveBtn').addEventListener('click', saveSettings);
  document.getElementById('discoverBtn').addEventListener('click', discoverGroups);
});

/**
 * Facebook'taki "Gruplarım" sayfasından grup listesini çeker.
 * Background geçici bir sekme açar; işlem 1-2 dakika sürebilir.
 */
async function discoverGroups() {
  const btn = document.getElementById('discoverBtn');
  const original = btn.textContent;
  btn.disabled = true;
  btn.textContent = '⏳ Gruplar aranıyor... (sekme açılacak)';
  showStatus('Facebook sekmesi açılıyor, lütfen bekleyin...', 'info');

  chrome.runtime.sendMessage({ action: 'discoverGroups' }, async (response) => {
    btn.disabled = false;
    btn.textContent = original;

    if (chrome.runtime.lastError) {
      showStatus('Keşif başlatılamadı: ' + chrome.runtime.lastError.message, 'error');
      return;
    }
    if (!response || !response.success) {
      showStatus('Grup keşfi başarısız: ' + ((response && response.error) || 'bilinmeyen hata'), 'error');
      return;
    }

    // Formu storage'daki güncel listeyle tazele
    await loadSettings();
    if (response.added > 0) {
      showStatus(`${response.added} yeni grup eklendi (toplam ${response.total}). İstemediklerinizin işaretini kaldırıp kaydedin.`, 'success');
    } else if (response.found > 0) {
      showStatus(`${response.found} grup bulundu, hepsi zaten listede.`, 'info');
    } else {
      showStatus('Hiç grup bulunamadı. Facebook oturumunuz açık mı?', 'error');
    }
  });
}

/**
 * Storage'dan kayıtlı grupları ve ayarları yükler, forma doldurur.
 */
async function loadSettings() {
  const result = await chrome.storage.local.get(['groups', 'botToken', 'chatId', 'scanUnifiedFeed']);

  const groupList = document.getElementById('groupList');
  groupList.innerHTML = '';

  // Birleşik akış varsayılan olarak KAPALI (sınırlı sayıda gönderi gösteriyor)
  document.getElementById('scanUnifiedFeed').checked = result.scanUnifiedFeed === true;

  const groups = result.groups || [];
  groups.forEach((g, i) => addGroupEntry(g.name, g.url, i, g.enabled !== false));

  if (result.botToken) document.getElementById('botToken').value = result.botToken;
  if (result.chatId) document.getElementById('chatId').value = result.chatId;
}

/**
 * Forma yeni bir boş grup girişi ekler.
 */
function addEmptyGroup() {
  const index = document.querySelectorAll('.group-entry').length;
  addGroupEntry('', '', index, true);
}

/**
 * Forma bir grup giriş satırı ekler.
 * @param {string} name - Grup adı
 * @param {string} url - Grup URL'si
 * @param {number} index - Sıra numarası
 * @param {boolean} enabled - Taramaya dahil mi (keşif 20+ grup ekleyebilir)
 */
function addGroupEntry(name, url, index, enabled) {
  const container = document.getElementById('groupList');
  const entry = document.createElement('div');
  entry.className = 'group-entry';
  entry.dataset.index = index;

  entry.innerHTML = `
    <input type="checkbox" class="group-enabled" title="Bu grubu tara" ${enabled === false ? '' : 'checked'} style="width:auto;flex:0 0 auto;">
    <input type="text" class="group-name" placeholder="Grup Adı (örn: İkinci El Eşya)" value="${escapeHtml(name)}">
    <input type="text" class="group-url" placeholder="https://www.facebook.com/groups/GRUP_ID" value="${escapeHtml(url)}">
    <button class="remove-btn" data-index="${index}">Sil</button>
  `;

  entry.querySelector('.remove-btn').addEventListener('click', (e) => {
    entry.remove();
  });

  container.appendChild(entry);
}

/**
 * Formdaki tüm grup verilerini toplar, doğrular ve storage'a kaydeder.
 */
async function saveSettings() {
  const entries = document.querySelectorAll('.group-entry');
  const groups = [];
  let hasError = false;

  entries.forEach((entry) => {
    const name = entry.querySelector('.group-name').value.trim();
    const url = entry.querySelector('.group-url').value.trim();
    const enabled = entry.querySelector('.group-enabled').checked;

    if (!name || !url) return;

    if (!url.includes('/groups/') || !url.startsWith('https://')) {
      showStatus(`Geçersiz URL: ${url}. Facebook grup URL'si olmalı.`, 'error');
      hasError = true;
      return;
    }

    groups.push({ name, url, enabled });
  });

  if (hasError) return;

  const scanUnifiedFeed = document.getElementById('scanUnifiedFeed').checked;

  // Taranacak kaynak kalmadıysa uyar (etkin grup yok VE birleşik akış kapalı)
  if (!scanUnifiedFeed && !groups.some(g => g.enabled)) {
    showStatus('En az bir grubu işaretleyin veya Tüm Gruplar akışını açın.', 'error');
    return;
  }

  const botToken = document.getElementById('botToken').value.trim();
  const chatId = document.getElementById('chatId').value.trim();

  try {
    // scanInterval KASITLI olarak yazılmıyor: otomatik tarama kapalı.
    await chrome.storage.local.set({ groups, botToken, chatId, scanUnifiedFeed });

    showStatus('Ayarlar başarıyla kaydedildi!', 'success');
  } catch (err) {
    showStatus('Kaydetme hatası: ' + err.message, 'error');
  }
}

/**
 * Durum mesajı gösterir, 3 saniye sonra gizler.
 */
function showStatus(msg, type) {
  const el = document.getElementById('statusMessage');
  el.textContent = msg;
  el.className = 'status ' + type;
  setTimeout(() => { el.className = 'status'; el.textContent = ''; }, 3000);
}

function escapeHtml(str) {
  if (!str) return '';
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}