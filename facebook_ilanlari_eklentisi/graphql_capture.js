// graphql_capture.js - SAYFA (MAIN) DÜNYASINDA çalışan GraphQL dinleyicisi
//
// NEDEN AYRI DOSYA:
// Content script'ler izole bir JS dünyasında çalışır; oradaki
// window.fetch / XMLHttpRequest.prototype yamaları sayfanın KENDİ ağ
// isteklerini görmez. Eskiden bu yama content.js içindeydi ve bu yüzden
// GraphQL stratejisi her zaman 0 gönderi döndürüyordu.
//
// Bu dosya manifest'te "world": "MAIN" ile document_start'ta enjekte edilir;
// Facebook'un /api/graphql/ yanıtlarını yakalar, gönderileri çıkarır ve
// window.postMessage ile content.js'e (izole dünya) aktarır.

(() => {
  if (window.__fbtGqlCaptureInstalled) return;
  window.__fbtGqlCaptureInstalled = true;

  const CHANNEL = 'FBT_GQL_POSTS';
  const REQUEST_CHANNEL = 'FBT_GQL_REQUEST';
  // Teşhiste tooBig=1 görüldü: bir feed yanıtı 2 MB'ı aşıp hiç okunmadı.
  // Feed sayfaları büyük olabiliyor; sınır 8 MB'a çıkarıldı.
  const MAX_BODY = 8000000;
  const MAX_POSTS = 400;      // sayfa başına toplam üst sınır

  const sentIds = new Set();
  // Bu script document_start'ta çalışır, content.js ise document_idle'da.
  // Aradaki sürede yakalanan gönderilerin kaybolmaması için hepsi burada
  // saklanır; content.js hazır olunca tamamını tek seferde ister.
  const buffered = [];

  // TEŞHİS SAYAÇLARI: graphqlCount=0 geldiğinde sorunun nerede olduğunu
  // (istek hiç görülmedi mi, gövde çok mu büyük, ayrıştırma mı boş döndü)
  // tahmin etmeden söyleyebilmek için. diag.gql olarak panoya taşınır.
  const stats = {
    installed: 1, fetchAll: 0, fetchGql: 0, xhrAll: 0, xhrGql: 0,
    bodies: 0, tooBig: 0, noMarker: 0, parsedPosts: 0, readErrors: 0,
    droppedNoTime: 0, droppedReels: 0
  };

  // /groups/feed/ (birleşik akış) gibi ayrılmış yollar grup id'si DEĞİLDİR;
  // aksi halde facebook.com/groups/feed/posts/<id> gibi kırık linkler üretilir.
  const RESERVED_GROUP_PATHS = new Set([
    'feed', 'discover', 'joins', 'create', 'search', 'your_groups',
    'invites', 'notifications', 'category', 'browse'
  ]);

  const groupIdFromLocation = () => {
    const m = location.pathname.match(/\/groups\/([^\/\?]+)/);
    if (!m) return '';
    return RESERVED_GROUP_PATHS.has(m[1].toLowerCase()) ? '' : m[1];
  };

  const isPlausibleId = (id) => /^\d{8,}$/.test(id) || /^pfbid[a-zA-Z0-9]{6,}$/.test(id);

  /** message / message_context / text gibi alanlardan düz metni çıkarır. */
  const textOf = (value) => {
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object' && typeof value.text === 'string') return value.text;
    return null;
  };

  // Metin adayları puanlanır; aynı gönderi için en güvenilir alan kazanır
  // (uth-notifier'ın message > message_context > title > text sıralaması).
  const TEXT_FIELDS = [['message', 100], ['message_context', 80], ['title', 50], ['text', 40]];

  // TEŞHİS (09.08.2026): metinsiz fotoğraf ilanlarında açıklama "Yönetici"
  // çıkıyordu. Sebebi: yazarın yönetici rozeti GraphQL'de
  // {title:{text:"Yönetici"}} düğümü olarak geliyor ve id mirası yüzünden
  // gönderiye bağlanıyor; 'title' de metin adayı olduğu için kazanıyordu.
  // uth-notifier'ın kuralı: metin adayı en az 20 karakter olmalı
  // (crates/crawler/src/facebook.rs -> text.chars().count() >= 20).
  const MIN_TEXT_LEN = 20;

  // Reels (kısa video) gönderileri panoya alınmaz — kullanıcı tercihi.
  const REEL_URL_RE = /(\/reel\/|\/reels\/|[?&]reel_id=|\/videos\/reel\/)/i;

  // Bu anahtarların altına inerken post id MİRASI kesilir; aksi halde
  // YORUMLARIN metni gönderinin açıklaması sanılır.
  //
  // DİKKAT: attached_story / attachments burada YOK ve olmamalı. Paylaşılan
  // gönderilerde (bir sayfanın ilanını grupta paylaşma) dış gönderinin kendi
  // metni yoktur; asıl ilan metni fotoğrafın altındaki attached_story
  // içindedir. Bunlar bariyere konursa o ilanlar metinsiz kalır.
  // Ayrıca yazar/rozet alt ağaçları: oradaki "Yönetici", "Grup Üyesi" gibi
  // etiketler gönderi metni değildir. (absorb yazar adını node.actors[0].name
  // üzerinden DOĞRUDAN okur; buraya inmeye gerek yok.)
  const ID_BARRIER_KEYS = new Set([
    'comments', 'comment_rendering_instance', 'display_comments',
    'comment_list_renderer', 'parent_post',
    'interesting_top_level_comments', 'top_level_comments', 'preview_comments',
    'feedback_context', 'comment',
    'actors', 'actor', 'owning_profile', 'author', 'badge', 'badges',
    'profile_badges', 'group_member_profile_badges', 'title_badge'
  ]);

  /**
   * Bir gönderiye ait alanları biriktirir. Facebook GraphQL'de creation_time,
   * message ve permalink_url çoğu zaman id'yi taşıyan düğümde DEĞİL, onun
   * altındaki farklı düğümlerdedir; bu yüzden id alt ağaca miras bırakılır ve
   * parçalar id bazında birleştirilir.
   */
  const absorb = (acc, node, depth) => {
    // ZAMAN: gönderi düğümüne EN YAKIN olan kazanır — en küçük olan değil.
    // TEŞHİS (09.08.2026): grup yöneticisinin 6 saniye önce paylaştığı bir
    // video gönderisinde attached_story (orijinal video) 27 Temmuz tarihliydi.
    // "en küçük zaman" kuralı 27 Temmuz'u seçiyor, gönderi de 1 günlük yaş
    // süzgecine takılıp "eski" sayılarak siliniyordu. Paylaşımın kendi
    // zamanı dış (daha sığ) düğümdedir.
    for (const key of ['creation_time', 'publish_time']) {
      const ts = Number(node[key]);
      if (ts > 0 && depth < acc.timestampDepth) {
        acc.timestamp = ts;
        acc.timestampDepth = depth;
      }
    }

    for (const [key, score] of TEXT_FIELDS) {
      const text = textOf(node[key]);
      if (!text) continue;
      const trimmed = text.trim();
      if (trimmed.length < MIN_TEXT_LEN) continue;
      // Öncelik: (1) alan puanı, (2) gönderi düğümüne YAKINLIK, (3) uzunluk.
      // Yakınlık şart: paylaşılan gönderilerde dış gönderinin kendi metni
      // attached_story'nin metninden daha sığdır; kendi metni varsa o kazanır,
      // yoksa daha derindeki paylaşılan ilan metni devreye girer.
      const better =
        score > acc.textScore ||
        (score === acc.textScore && depth < acc.textDepth) ||
        (score === acc.textScore && depth === acc.textDepth && trimmed.length > acc.text.length);
      if (better) {
        acc.textScore = score;
        acc.textDepth = depth;
        acc.text = trimmed;
      }
    }

    for (const key of ['url', 'permalink_url']) {
      const value = node[key];
      if (typeof value !== 'string') continue;
      // Reels panoya alınmıyor (kullanıcı tercihi): bu gönderiyi işaretle
      if (REEL_URL_RE.test(value)) { acc.isReel = true; continue; }
      if (!/\/posts\/|\/videos\/|story_fbid=|\/permalink\//.test(value)) continue;
      try {
        const abs = new URL(value, 'https://www.facebook.com');
        if (abs.protocol !== 'https:' && abs.protocol !== 'http:') continue;
        if (!acc.url) acc.url = abs.href;
      } catch (_) {}
    }

    // GRUP BİLGİSİ (birleşik akış için şart): comet akışında gönderinin
    // hedefi `to` alanıdır; grup adı ve id'si oradan gelir. Bulunamazsa
    // permalink_url'deki /groups/<id>/ parçasından çıkarılır.
    try {
      const g = node.to || node.group || node.target_group;
      if (g && typeof g === 'object') {
        if (!acc.groupId && (typeof g.id === 'string' || typeof g.id === 'number')) {
          const gid = String(g.id);
          if (/^\d{6,}$/.test(gid)) acc.groupId = gid;
        }
        if (!acc.groupName && typeof g.name === 'string' && g.name.trim()) {
          acc.groupName = g.name.trim().substring(0, 80);
        }
      }
      if (!acc.groupId) {
        for (const key of ['url', 'permalink_url']) {
          const v = node[key];
          if (typeof v !== 'string') continue;
          const m = v.match(/\/groups\/([^\/\?#]+)\//);
          if (m && !RESERVED_GROUP_PATHS.has(m[1].toLowerCase())) { acc.groupId = m[1]; break; }
        }
      }
    } catch (_) {}

    // Şema ipucu: __typename / alan adlarında reels geçenler kısa videodur
    try {
      if (typeof node.__typename === 'string' && /reel/i.test(node.__typename)) acc.isReel = true;
      if (node.is_reels_video === true || node.short_form_video_context) acc.isReel = true;
    } catch (_) {}

    try {
      const actor = (Array.isArray(node.actors) && node.actors[0]) || node.owning_profile || node.author;
      const name = actor && typeof actor.name === 'string' ? actor.name.trim() : '';
      if (name && !acc.author) acc.author = name.substring(0, 50);
    } catch (_) {}

    try {
      const cri = node.comment_rendering_instance && node.comment_rendering_instance.comments;
      const total = Number((cri && cri.total_count) || (node.comments && node.comments.total_count));
      if (total > 0 && !acc.comments) acc.comments = total;
    } catch (_) {}

    try {
      const reactors = node.reactors || (node.feedback && node.feedback.reactors);
      const count = Number(reactors && reactors.count);
      if (count > 0 && !acc.likes) acc.likes = count;
    } catch (_) {}
  };

  /**
   * JSON ağacında şema bağımsız yürüyüş. inheritedId sayesinde id'yi taşıyan
   * düğümün altındaki metin/zaman alanları da doğru gönderiye bağlanır.
   */
  const walk = (node, depth, acc, inheritedId) => {
    if (!node || typeof node !== 'object' || depth > 45) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1, acc, inheritedId);
      return;
    }

    // subscription_target_id KASITLI olarak yok: gönderi id'si değil, abonelik
    // hedefi (grup/sayfa) id'si. Dahil edilince akışta olmayan sahte
    // "gönderiler" üretiyordu.
    const rawId = node.top_level_post_id || node.post_id || node.ft_ent_identifier ||
      node.story_fbid;
    let id = inheritedId;
    if (rawId) {
      const candidate = String(rawId);
      if (isPlausibleId(candidate)) id = candidate;
    }

    if (id) {
      if (!acc.has(id)) {
        if (acc.size >= MAX_POSTS) return;
        acc.set(id, {
          id, url: '', text: '', textScore: 0, textDepth: Infinity,
          author: '', timestamp: 0, timestampDepth: Infinity,
          likes: 0, comments: 0, isReel: false, groupId: '', groupName: ''
        });
      }
      absorb(acc.get(id), node, depth);
    }

    for (const key of Object.keys(node)) {
      const val = node[key];
      if (!val || typeof val !== 'object') continue;
      walk(val, depth + 1, acc, ID_BARRIER_KEYS.has(key) ? '' : id);
    }
  };

  /** Biriktirilmiş parçaları panonun beklediği gönderi nesnesine dönüştürür. */
  const finalize = (acc) => {
    const pageGroupId = groupIdFromLocation();
    const out = [];
    for (const item of acc.values()) {
      if (sentIds.has(item.id)) continue;

      // ZAMAN DAMGASI ZORUNLU.
      // TEŞHİS (08.08.2026): 420 GraphQL "gönderi"sinin çoğunda creation_time
      // yoktu. Zaman damgası olmayan kayıt background'daki 1 günlük yaş
      // filtresini de atlıyor (`if (post.timestamp && ...)`) ve akışta hiç
      // olmayan eski/alakasız kayıtlar panoya doluyordu (334 ilan).
      // Gerçek akış gönderileri creation_time/publish_time taşır; taşımayan
      // düğümler reklam, öneri, profil kartı vb.
      if (!item.timestamp) { stats.droppedNoTime++; continue; }

      // REELS: kısa videolar panoya alınmıyor
      if (item.isReel || REEL_URL_RE.test(item.url || '')) {
        stats.droppedReels++;
        sentIds.add(item.id);   // tekrar tekrar değerlendirilmesin
        continue;
      }

      sentIds.add(item.id);

      const description = item.text.substring(0, 1500);
      // Birleşik akışta her gönderi farklı gruba ait: önce gönderinin
      // kendi grubu, yoksa sayfanın grubu.
      const gid = item.groupId || pageGroupId;
      out.push({
        id: item.id,
        groupId: gid,
        groupName: item.groupName,
        url: item.url || (gid
          ? `https://www.facebook.com/groups/${gid}/posts/${item.id}`
          : `https://www.facebook.com/story.php?story_fbid=${item.id}`),
        title: description ? description.split('\n')[0].substring(0, 150) : '',
        description: description,
        author: item.author,
        time: '',
        timestamp: item.timestamp,
        likes: item.likes,
        comments: item.comments
      });
    }
    return out;
  };

  /** Facebook'un XSSI koruma ön ekini ( for (;;); ) temizler. */
  const stripXssiPrefix = (text) => text.replace(/^\s*for\s*\(\s*;\s*;\s*\)\s*;?\s*/, '');

  const handleBody = (url, text) => {
    try {
      if (!url || !text) return;
      stats.bodies++;
      if (text.length > MAX_BODY) { stats.tooBig++; return; }
      if (!/top_level_post_id|creation_time|post_id|story_fbid/.test(text)) { stats.noMarker++; return; }

      // Facebook çoklu-parça yanıtları satır satır JSON gönderir; ayrıca
      // XSSI koruması için başta for (;;); bulunur. DİKKAT: kapanış
      // parantezinden SONRAKİ noktalı virgül de temizlenmeli, aksi halde
      // ilk satır ";{...}" olarak kalıp JSON.parse'a hiç girmez.
      const acc = new Map();
      const lines = stripXssiPrefix(text).split('\n');
      for (const line of lines) {
        const t = line.trim();
        if (!t || (t[0] !== '{' && t[0] !== '[')) continue;
        try { walk(JSON.parse(t), 0, acc, ''); } catch (_) {}
      }

      const out = finalize(acc);
      stats.parsedPosts += out.length;
      if (out.length > 0) {
        for (const p of out) if (buffered.length < MAX_POSTS) buffered.push(p);
        window.postMessage({ source: CHANNEL, posts: out }, location.origin);
      }
    } catch (_) { stats.readErrors++; }
  };

  // content.js hazır olduğunda o ana kadar biriken her şeyi + sayaçları ister.
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    if (!event.data || event.data.source !== REQUEST_CHANNEL) return;
    window.postMessage(
      { source: CHANNEL, posts: buffered.slice(), stats: Object.assign({}, stats) },
      location.origin
    );
  });

  // Facebook uç noktayı hem /api/graphql/ hem /api/graphql biçiminde çağırıyor.
  const isGqlUrl = (url) => String(url || '').indexOf('/api/graphql') !== -1;

  // ---- fetch yaması (Facebook'un ağırlıklı kullandığı yol) ----
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (...args) {
      const p = origFetch.apply(this, args);
      try {
        stats.fetchAll++;
        const reqUrl = (args[0] && args[0].url) || String(args[0] || '');
        if (isGqlUrl(reqUrl)) {
          stats.fetchGql++;
          p.then(res => {
            try {
              res.clone().text()
                .then(t => handleBody(reqUrl, t))
                .catch(() => { stats.readErrors++; });
            } catch (_) { stats.readErrors++; }
          }).catch(() => {});
        }
      } catch (_) {}
      return p;
    };
  }

  // ---- XHR yaması ----
  try {
    const origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      this.__fbtUrl = url || '';
      try {
        stats.xhrAll++;
        if (isGqlUrl(url)) {
          stats.xhrGql++;
          this.addEventListener('loadend', () => {
            try {
              // responseType 'text'/'' dışındaysa responseText erişimi hata verir
              const rt = this.responseType;
              if (rt && rt !== 'text') { stats.readErrors++; return; }
              handleBody(this.__fbtUrl, this.responseText || '');
            } catch (_) { stats.readErrors++; }
          });
        }
      } catch (_) {}
      return origOpen.call(this, method, url, ...rest);
    };
  } catch (_) {}
})();
