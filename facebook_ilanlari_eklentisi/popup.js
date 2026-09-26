// popup.js - Facebook Grup Takipçisi Ayarlar Paneli

document.addEventListener('DOMContentLoaded', async () => {
  await loadSettings();
  document.getElementById('btnSave').addEventListener('click', saveSettings);
  document.getElementById('btnTest').addEventListener('click', testOnce);
});

/**
 * Chrome storage'dan kayıtlı ayarları yükleyip forma doldurur.
 */
async function loadSettings() {
  try {
    const result = await chrome.storage.local.get([
      'groups',
      'scanInterval',
      'groupUrls',
      'checkInterval',
      'botToken',
      'chatId'
    ]);

    if (result.groups && result.groups.length > 0) {
      document.getElementById('groupUrls').value = result.groups.map(g => g.url).join('\n');
    } else if (result.groupUrls) {
      document.getElementById('groupUrls').value = result.groupUrls.join('\n');
    }

    const interval = result.scanInterval || result.checkInterval;
    if (interval) {
      document.getElementById('checkInterval').value = interval;
    }

    if (result.botToken) {
      document.getElementById('botToken').value = result.botToken;
    }

    if (result.chatId) {
      document.getElementById('chatId').value = result.chatId;
    }
  } catch (error) {
    showStatus('Ayarlar yüklenirken hata oluştu: ' + error.message, 'error');
  }
}

/**
 * Form değerlerini chrome.storage'a kaydeder ve alarmı günceller.
 */
async function saveSettings() {
  const groupUrlsRaw = document.getElementById('groupUrls').value.trim();
  const checkInterval = parseInt(document.getElementById('checkInterval').value, 10);
  const botToken = document.getElementById('botToken').value.trim();
  const chatId = document.getElementById('chatId').value.trim();

  const groupUrls = groupUrlsRaw
    .split('\n')
    .map(url => url.trim())
    .filter(url => url.length > 0);

  const validUrls = groupUrls.filter(url => {
    try {
      const parsed = new URL(url);
      return parsed.hostname.includes('facebook.com') && url.includes('/groups/');
    } catch {
      return false;
    }
  });

  if (validUrls.length === 0) {
    showStatus('Lütfen en az bir geçerli Facebook grup URL\'si girin!', 'error');
    return;
  }

  if (validUrls.length < groupUrls.length) {
    showStatus('Bazı URL\'ler geçerli değil. Sadece geçerli olanlar kaydedildi.', 'info');
  }

  try {
    const existing = (await chrome.storage.local.get('groups')).groups || [];
    const groups = validUrls.map((url, i) => {
      const found = existing.find(g => g.url === url);
      if (found) return found;
      const m = url.match(/\/groups\/([^\/\?]+)/);
      const name = m ? m[1] : `Grup ${i + 1}`;
      return { name, url };
    });

    await chrome.storage.local.set({
      groups: groups,
      scanInterval: checkInterval,
      groupUrls: validUrls,
      checkInterval: checkInterval,
      botToken: botToken,
      chatId: chatId
    });

    chrome.runtime.sendMessage({ action: 'updateAlarm', interval: checkInterval }, () => {
      if (chrome.runtime.lastError) {
        console.log('Background mesajı:', chrome.runtime.lastError.message);
      }
    });

    showStatus('Ayarlar başarıyla kaydedildi!', 'success');
  } catch (error) {
    showStatus('Kaydetme hatası: ' + error.message, 'error');
  }
}

/**
 * Formdaki mevcut değerleri sessizce storage'a kaydeder.
 */
async function saveSettingsSilent() {
  const groupUrlsRaw = document.getElementById('groupUrls').value.trim();
  const checkInterval = parseInt(document.getElementById('checkInterval').value, 10);
  const botToken = document.getElementById('botToken').value.trim();
  const chatId = document.getElementById('chatId').value.trim();

  const groupUrls = groupUrlsRaw
    .split('\n')
    .map(url => url.trim())
    .filter(url => url.length > 0);

  const validUrls = groupUrls.filter(url => {
    try {
      const parsed = new URL(url);
      return parsed.hostname.includes('facebook.com') && url.includes('/groups/');
    } catch {
      return false;
    }
  });

  const existing = (await chrome.storage.local.get('groups')).groups || [];
  const groups = validUrls.map((url, i) => {
    const found = existing.find(g => g.url === url);
    if (found) return found;
    const m = url.match(/\/groups\/([^\/\?]+)/);
    const name = m ? m[1] : `Grup ${i + 1}`;
    return { name, url };
  });

  await chrome.storage.local.set({
    groups: groups,
    scanInterval: checkInterval,
    groupUrls: validUrls,
    checkInterval: checkInterval,
    botToken: botToken,
    chatId: chatId
  });

  chrome.runtime.sendMessage({ action: 'updateAlarm', interval: checkInterval }, () => {
    if (chrome.runtime.lastError) {
      console.log('Background mesajı:', chrome.runtime.lastError.message);
    }
  });
}

/**
 * "Şimdi Test Et" - ayarları kaydedip manuel tek seferlik kontrol başlatır.
 */
async function testOnce() {
  showStatus('Gönderiler kontrol ediliyor...', 'info');
  await saveSettingsSilent();

  chrome.runtime.sendMessage({ action: 'testOnce' }, (response) => {
    if (chrome.runtime.lastError) {
      showStatus('Test başlatma hatası: ' + chrome.runtime.lastError.message, 'error');
      return;
    }

    if (response && response.success) {
      showStatus('Kontrol başlatıldı. Yeni gönderi varsa bildirim alacaksınız.', 'info');
    } else if (response && response.error) {
      showStatus('Hata: ' + response.error, 'error');
    }
  });
}

/**
 * Durum mesajını popup'ta gösterir, 3.5 saniye sonra gizler.
 */
function showStatus(message, type) {
  const statusEl = document.getElementById('statusMessage');
  statusEl.textContent = message;
  statusEl.className = 'status ' + type;

  setTimeout(() => {
    statusEl.className = 'status';
    statusEl.textContent = '';
  }, 3500);
}