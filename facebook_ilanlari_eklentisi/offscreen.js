// offscreen.js - HTML ayrıştırıcı (gelişmiş)
// Facebook grup sayfası HTML'inden gönderileri çıkarır:
// 1) <code> bloklarını unescape edip gerçek DOM'a çevirir (en kritik adım)
// 2) Embedded JSON içinden post id'lerini tarar
// 3) Tüm link desenlerini tarar
// 4) Saf regex fallback
// Ayrıca sonraki sayfa için after_cursor bilgisini döndürür.

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'parseGroupPage' && message.target === 'offscreen') {
    try {
      const result = extractPosts(message.html, message.groupUrl, message.groupName);
      sendResponse({ posts: result.posts, afterCursor: result.afterCursor });
    } catch (err) {
      sendResponse({ error: err.message, posts: [], afterCursor: '' });
    }
    return true;
  }
});

function extractPosts(html, groupUrl, groupName) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const groupMatch = groupUrl.match(/\/groups\/([^\/\?]+)/);
  const groupId = groupMatch ? groupMatch[1] : '';

  const seen = new Set();
  const posts = [];

  // ---- ADIM 0: <code> bloklarını unescape et ----
  // Facebook gönderilerinin HTML'i escape edilmiş şekilde <code> etiketi içinde gelir.
  // Bu blokların içeriğini gerçek HTML'e çevirip ayrı birer kök olarak tararız.
  const roots = [doc];
  doc.querySelectorAll('code').forEach(code => {
    try {
      const div = document.createElement('div');
      div.innerHTML = code.textContent || '';
      roots.push(div);
    } catch (_) {}
  });

  // ---- ADIM 1: Tüm köklerde link desenlerini tara ----
  const linkSelectors = [
    'a[href*="/posts/"]',
    'a[href*="/permalink/"]',
    'a[href*="/videos/"]',
    'a[href*="/photo.php"]',
    'a[href*="/story.php"]',
    'a[href*="story_fbid="]',
    'a[href*="video_id="]',
    'a[href*="?fbid="]'
  ];

  roots.forEach(root => {
    linkSelectors.forEach(selector => {
      try {
        root.querySelectorAll(selector).forEach(link => {
          const href = link.getAttribute('href');
          if (!href) return;

          // Gönderi ID'sini birden çok desenle çıkar
          let postId = null;
          const idPatterns = [
            /\/groups\/[^\/]+\/posts\/(\d+)/,
            /\/groups\/[^\/]+\/permalink\/(\d+)/,
            /\/posts\/(\d+)/,
            /\/permalink\/(\d+)/,
            /\bstory_fbid=(\d+)/,
            /[?&]fbid=(\d+)/,
            /\bvideo_id=(\d+)/,
            /\/videos\/(\d+)/,
            /\/photo\.php\?fbid=(\d+)/
          ];

          for (const p of idPatterns) {
            const pm = href.match(p);
            if (pm) { postId = pm[1]; break; }
          }

          if (!postId || postId.length < 8 || seen.has(postId)) return;
          seen.add(postId);

          const container = findContainer(link);
          const root = (container && container !== link) ? container : link;

          const post = buildPostObj(postId, groupId, groupName);
          extractTextContent(post, root);

          extractTime(post, root);

          posts.push(post);
        });
      } catch (_) {}
    });
  });

  // ---- ADIM 2: Embedded JSON'dan post ID'leri ----
  try {
    doc.querySelectorAll('script[type="application/json"], script[data-sjs]').forEach(script => {
      const json = script.textContent || '';
      const jsonPatterns = [
        /\\"post_id\\"\s*:\s*\\"(\d+)\\"/g,
        /"post_id"\s*:\s*"(\d+)"/g,
        /\\"top_level_post_id\\"\s*:\s*\\"(\d+)\\"/g,
        /"top_level_post_id"\s*:\s*"(\d+)"/g,
        /\\"story_fbid\\"\s*:\s*\\"(\d+)\\"/g,
        /"story_fbid"\s*:\s*"(\d+)"/g,
        /"post_id"\s*:\s*(\d+)/g,
        /"story_fbid"\s*:\s*(\d+)/g
      ];
      jsonPatterns.forEach(pattern => {
        let match;
        while ((match = pattern.exec(json)) !== null) {
          const id = match[1];
          if (id.length >= 8 && !seen.has(id)) {
            seen.add(id);
            posts.push(buildPostObj(id, groupId, groupName));
          }
        }
      });
    });
  } catch (_) {}

  // ---- ADIM 3: Saf regex fallback ----
  if (posts.length === 0) {
    const ID_STR = '(?:pfbid[a-zA-Z0-9]+|\\d{8,})';
    const fallbackPatterns = [
      new RegExp(`/groups/[^/]+/posts/(${ID_STR})`, 'g'),
      new RegExp(`/groups/[^/]+/permalink/(${ID_STR})`, 'g'),
      new RegExp(`\\bstory_fbid=(${ID_STR})`, 'g'),
      new RegExp(`[?&]fbid=(${ID_STR})`, 'g')
    ];
    fallbackPatterns.forEach(regex => {
      let match;
      while ((match = regex.exec(html)) !== null) {
        const id = match[1];
        if (!seen.has(id)) {
          seen.add(id);
          posts.push(buildPostObj(id, groupId, groupName));
        }
      }
    });
  }

  // ---- Sonraki sayfa cursor'ı ----
  let afterCursor = '';
  const cursorMatch = html.match(/after_cursor=([^"&\\\s]+)/);
  if (cursorMatch) {
    afterCursor = decodeURIComponent(cursorMatch[1]);
  } else {
    const endCursor = html.match(/"end_cursor"\s*:\s*"([^"]+)"/);
    if (endCursor) afterCursor = endCursor[1];
  }

  // Dedupe + sırala (en yeni önce)
  const unique = [];
  const checked = new Set();
  posts.forEach(p => {
    if (!checked.has(p.id)) {
      checked.add(p.id);
      unique.push(p);
    }
  });
  unique.sort((a, b) => b.id.localeCompare(a.id));

  return { posts: unique, afterCursor: afterCursor };
}

function buildPostObj(postId, groupId, groupName) {
  return {
    id: postId,
    url: groupId
      ? `https://www.facebook.com/groups/${groupId}/posts/${postId}`
      : `https://www.facebook.com/story.php?story_fbid=${postId}`,
    title: '',
    description: '',
    time: '',
    groupName: groupName,
    groupId: groupId,
    isRead: false
  };
}

function findContainer(link) {
  let c = link.closest(
    '[role="article"], div[data-pagelet], .x1yztbdb, .x1n2onr6, [data-testid="post_search_item"], div[data-ad-preview]'
  );
  if (!c) {
    let el = link.parentElement;
    for (let i = 0; i < 15 && el; i++) {
      if (el.getAttribute('role') === 'article' ||
        el.hasAttribute('data-pagelet') ||
        el.hasAttribute('data-ownerid') ||
        el.hasAttribute('data-storeid') ||
        el.hasAttribute('data-testid')) {
        c = el; break;
      }
      el = el.parentElement;
    }
  }
  return c || link;
}

function extractTextContent(post, root) {
  try {
    const raw = root.textContent.trim();
    if (!raw) return;

    let title = '';
    const headingSel = 'h1, h2, h3, h4, h5, strong, [class*="title"], [class*="header"], [class*="headline"]';
    const headings = root.querySelectorAll(headingSel);
    for (const h of headings) {
      const t = h.textContent.trim();
      if (t.length > 5 && t.length < 200) { title = t; break; }
    }

    if (!title) {
      const lines = raw.split(/[\,\.!\n\r]+/).filter(l => l.trim().length > 10);
      title = lines[0] ? lines[0].trim().substring(0, 150) : '';
    }

    let desc = raw;
    if (title && desc.startsWith(title)) {
      desc = desc.substring(title.length).trim();
    }
    if (desc === title) desc = '';
    if (desc.length > 500) desc = desc.substring(0, 500);

    if (!title && desc) {
      title = desc.substring(0, 150);
      desc = desc.substring(150);
    }
    post.title = title || 'Gönderi';
    post.description = desc;
  } catch (_) {
    post.title = post.title || 'Gönderi';
  }
}

function extractTime(post, root) {
  try {
    const timeEl = root.querySelector(
      'abbr, time, [data-utime], a[aria-label*="saat"], a[aria-label*="dakika"], a[aria-label*="gün"], a[aria-label*="hour"], a[aria-label*="min"], span[aria-label], [class*="timestamp"]'
    );
    if (timeEl) {
      post.time = timeEl.getAttribute('aria-label')
        || timeEl.getAttribute('title')
        || timeEl.textContent
        || '';
    }
  } catch (_) {}
}