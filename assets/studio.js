/* 星梦Staream · 站长工坊
   静态站没有账号系统，因此「是不是我」由两层凭证判定：
   1) 设备凭证：工坊入口不再公开。持有密钥链接 ?key=<密钥>#/studio 的设备首次访问时
      通过 SHA-256 校验并写入本机 90 天签名标记；之后导航才会出现工坊入口，
      其它设备的 #/studio 渲染为「页面不存在」，源码中只保留摘要（明码永不入库）。
   2) 发布凭证：真正把内容写上线时，用 GitHub 细粒度令牌，
      由 GitHub 服务器确认「你确实是这个仓库的所有者」，前端说了不算；
      开启自动同步时令牌保存在这台设备，关闭则只存在内存里。
   创作内容先存本机 localStorage，每次新增 / 修改 / 删除后自动整体重写
   assets/site-data.js 推到仓库，其它设备刷新即可读到最新状态。 */

(function () {
  var DATA = window.STUDIO_DATA;
  if (!DATA) return;

  var GATE_SALT = 'star-dream::owner-gate::v3';
  /* 只存「盐 + 密钥」的 SHA-256 摘要。密钥本身不写进任何站点文件、DOM、
     存储或网络请求，地址栏在校验通过的同一帧就被清理干净。 */
  var OWNER_HASH = '3b1513d52540c3e0f04385c95decbff72df25182141f15ff7962178cc80ca7a0';
  var DEVICE_KEY = 'zb-owner-device';
  var LOCAL_KEY = 'zb-studio-local';
  var DEAD_KEY = 'zb-studio-dead';
  var SITE_KEY = 'zb-studio-site';
  var RESET_KEY = 'zb-studio-reset';
  var PAT_KEY = 'zb-gh-pat';
  /* 令牌混淆存储：本机随机密钥（另存一键）XOR + Base64，localStorage 里不出现
     明文 github_pat_ 字符串；F12 直接翻存储拿不到可用令牌。兼容旧的明文存档。 */
  var OBF_KEY = 'zb-obf-k';
  function obfKey() {
    var k = ls(OBF_KEY);
    if (!k) { k = 'zk' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10); setLs(OBF_KEY, k); }
    return k;
  }
  function patEncode(t) {
    try {
      var k = obfKey(), s = String(t), o = '';
      for (var i = 0; i < s.length; i++) o += String.fromCharCode(s.charCodeAt(i) ^ k.charCodeAt(i % k.length));
      return 'ob1:' + btoa(o);
    } catch (e) { return String(t); }
  }
  function patDecode(v) {
    var s = String(v || '');
    if (s.slice(0, 4) !== 'ob1:') return s.trim();
    try {
      var k = ls(OBF_KEY) || '', o = atob(s.slice(4)), r = '';
      for (var i = 0; i < o.length; i++) r += String.fromCharCode(o.charCodeAt(i) ^ k.charCodeAt(i % k.length));
      return r;
    } catch (e) { return ''; }
  }
  var AUTO_KEY = 'zb-studio-autosync';
  var PENDING_KEY = 'zb-studio-pending';
  var REPO = 'ZXY-cc/zxy-cc.github.io';
  var FILE = 'assets/site-data.js';
  var BRANCH = 'main';
  /* 细粒度令牌一键生成页：预填名称、说明与 Contents 读写权限，免去在设置菜单里找入口 */
  var TOKEN_NEW_URL = 'https://github.com/settings/personal-access-tokens/new' +
    '?name=ZXY-Blog-Studio&description=Blog%20studio%20auto-sync&contents=write&expires_in=none';
  var DAYS = 90;
  var KINDS = ['posts', 'moments', 'chatter', 'albums', 'projects', 'friends'];
  var DRAFT_KEY = 'zb-studio-draft';
  var TAGLIB_KEY = 'zb-studio-taglib';
  var state = { tab: 'post', msg: '', busy: false, files: [], fileNotes: [], tagDraft: '', tagQ: '', dragTag: -1,
    mode: 'write', draft: null, saveTimer: null, editing: null, pat: '',
    manage: { q: '', time: '', tag: '' } };
  /* 自动同步队列：改动先落本机，防抖合并后串行写仓库；失败保留本机内容并重试 */
  var sync = { timer: null, running: false, dirty: false, fails: 0, status: '', warn: true };

  /* ---------- 同步 SHA-256（不依赖 Web Crypto，http / file 下同样可用） ---------- */
  var K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }
  function sha256(msg) {
    var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
             0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var s = unescape(encodeURIComponent(String(msg)));
    var b = [], i;
    for (i = 0; i < s.length; i++) b.push(s.charCodeAt(i));
    var bits = b.length * 8;
    b.push(0x80);
    while (b.length % 64 !== 56) b.push(0);
    b.push(0, 0, 0, 0, (bits >>> 24) & 255, (bits >>> 16) & 255, (bits >>> 8) & 255, bits & 255);
    for (var off = 0; off < b.length; off += 64) {
      var w = [];
      for (i = 0; i < 16; i++) {
        w[i] = ((b[off + i * 4] << 24) | (b[off + i * 4 + 1] << 16) |
                (b[off + i * 4 + 2] << 8) | b[off + i * 4 + 3]) >>> 0;
      }
      for (i = 16; i < 64; i++) {
        var s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        var s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      var a = H[0], bb = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (i = 0; i < 64; i++) {
        var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        var ch = (e & f) ^ (~e & g);
        var t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
        var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        var maj = (a & bb) ^ (a & c) ^ (bb & c);
        var t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0;
        d = c; c = bb; bb = a; a = (t1 + t2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + bb) >>> 0;
      H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
      H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    return H.map(function (x) { return ('00000000' + x.toString(16)).slice(-8); }).join('');
  }

  /* ---------- 本机存储 ---------- */
  function ls(k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } }
  function setLs(k, v) { try { window.localStorage.setItem(k, v); return true; } catch (e) { return false; } }
  function delLs(k) { try { window.localStorage.removeItem(k); } catch (e) {} }
  function blank() {
    var o = {};
    KINDS.forEach(function (k) { o[k] = []; });
    return o;
  }
  function readLocal() {
    var o = null;
    try { o = JSON.parse(ls(LOCAL_KEY) || 'null'); } catch (e) { o = null; }
    var b = blank();
    if (o) KINDS.forEach(function (k) { if (Object.prototype.toString.call(o[k]) === '[object Array]') b[k] = o[k]; });
    return b;
  }
  function keyOf(x, k) { return k === 'posts' ? (x.slug || '') : (x.id || ''); }
  /* 老数据文件里部分条目（尤其友链）没有 id：keyOf 会全返回空串，
     删除一条就会把同组全部过滤掉。这里按内容生成一个稳定的短 id，
     保证每条可单独编辑 / 删除；新发布的数据文件会带着 id 一起写回。 */
  function stableId(kind, x, i) {
    var src = [x.url, x.name, x.title, x.text, x.desc].filter(Boolean).join('|') || String(i);
    var h = 2166136261;
    for (var j = 0; j < src.length; j++) {
      h ^= src.charCodeAt(j);
      h = (h * 16777619) >>> 0;
    }
    return (kind === 'friends' ? 'fr-' : kind.slice(0, 2) + '-') + h.toString(36);
  }
  function ensureIds() {
    KINDS.forEach(function (k) {
      (DATA[k] || []).forEach(function (x, i) {
        if (k === 'posts') { if (!x.slug) x.slug = 'p-' + stableId(k, x, i).slice(3); return; }
        if (!x.id) x.id = stableId(k, x, i);
      });
    });
  }
  /* 一次性清理：站点数据文件里带 studioReset 标记，站长设备第一次读到新标记时
     清掉上一次遗留的本机内容与草稿（本机 localStorage 无法从仓库直接删）。
     墓碑 DEAD_KEY 保留，已删除的线上内容不会因此复活。 */
  function applyContentReset() {
    var marker = String(DATA.studioReset || '');
    if (!marker || ls(RESET_KEY) === marker) return;
    delLs(LOCAL_KEY);
    delLs(DRAFT_KEY);
    setLs(RESET_KEY, marker);
  }
  /* 名片设置（头像 / 签名）也存本机，刷新后覆盖到共享的 DATA.site 上，
     发布上线时随 dataFile() 写进站点数据文件，对全部访客生效。 */
  function applySiteLocal() {
    if (!DATA.site || typeof DATA.site !== 'object') DATA.site = {};
    var s = null;
    try { s = JSON.parse(ls(SITE_KEY) || 'null'); } catch (e) { s = null; }
    if (!s || typeof s !== 'object') return;
    if (s.avatar) DATA.site.avatar = String(s.avatar);
    if (typeof s.bio === 'string') DATA.site.bio = s.bio;
    if (typeof s.tagline === 'string') DATA.site.tagline = s.tagline;
    if (typeof s.intro === 'string') DATA.site.intro = s.intro;
    if (Object.prototype.toString.call(s.skills) === '[object Array]') DATA.site.skills = s.skills;
    if (Object.prototype.toString.call(s.social) === '[object Array]') DATA.site.social = s.social;
    if (Number(s.homeViewsVer) >= 1) DATA.site.homeViewsVer = Math.floor(Number(s.homeViewsVer));
  }
  /* ---------- 标签库 ----------
     顺序由「内容管理 → 标签管理」维护，写进站点数据文件随自动同步下发；
     写文章与杂谈都从这里取候选标签，A / B 恒排最后供首页文章卡分区用。 */
  function tagLibNormalize(list) {
    var seen = {}, out = [], hasA = false, hasB = false;
    (list || []).forEach(function (t) {
      t = String(t == null ? '' : t).trim().replace(/^#/, '');
      if (t === '⭐') return; /* 置顶标签恒在，固定排最前 */
      if (t === 'A') { hasA = true; return; }
      if (t === 'B') { hasB = true; return; }
      if (t && !seen[t]) { seen[t] = 1; out.push(t); }
    });
    return ['⭐'].concat(out, hasA ? ['A'] : [], hasB ? ['B'] : []);
  }
  function tagLib() {
    var lib = DATA.tagLibrary;
    if (Object.prototype.toString.call(lib) === '[object Array]' && lib.length) {
      return tagLibNormalize(lib);
    }
    var used = [], seen = {};
    (window.POSTS || []).concat(DATA.posts || [], DATA.chatter || []).forEach(function (p) {
      (p.tags || []).forEach(function (t) { if (t && !seen[t]) { seen[t] = 1; used.push(t); } });
    });
    return tagLibNormalize(used.concat(['A', 'B']));
  }
  function tagLibAll() {
    var out = tagLib().slice(), seen = {};
    out.forEach(function (t) { seen[t] = 1; });
    (window.POSTS || []).concat(DATA.posts || [], DATA.chatter || []).forEach(function (p) {
      (p.tags || []).forEach(function (t) { if (t && !seen[t]) { seen[t] = 1; out.push(t); } });
    });
    return tagLibNormalize(out);
  }
  /* 选择标签时的显示顺序：⭐ 恒最前、A / B 恒最后，其余按标签库顺序，
     成员一个不少一个不多——候选按钮与已选标签胶囊都走这一套排序。 */
  function tagLibOrder(list) {
    var lib = tagLib(), seen = {}, out = [];
    (list || []).forEach(function (t) {
      t = String(t == null ? '' : t).trim().replace(/^#/, '');
      if (t && !seen[t]) { seen[t] = 1; out.push(t); }
    });
    function rank(t) { return t === '⭐' ? 0 : (t === 'A' ? 2 : (t === 'B' ? 3 : 1)); }
    return out.sort(function (a, b) {
      var ra = rank(a), rb = rank(b);
      if (ra !== rb) return ra - rb;
      if (ra === 0) return 0;
      var ia = lib.indexOf(a), ib = lib.indexOf(b);
      if (ia < 0 && ib < 0) return String(a).localeCompare(String(b), 'zh');
      if (ia < 0) return 1;
      if (ib < 0) return -1;
      return ia - ib;
    });
  }
  function tagLibChoices() { return tagLibOrder(tagLibAll()); }
  function applyTagLibLocal() {
    var lib = null;
    try { lib = JSON.parse(ls(TAGLIB_KEY) || 'null'); } catch (e) { lib = null; }
    if (Object.prototype.toString.call(lib) === '[object Array]') {
      DATA.tagLibrary = tagLibNormalize(lib);
    }
  }
  function saveTagLib(list) {
    DATA.tagLibrary = tagLibNormalize(list);
    setLs(TAGLIB_KEY, JSON.stringify(DATA.tagLibrary));
    queueSync();
    try { document.dispatchEvent(new CustomEvent('zb:studio-data')); } catch (e) {}
    render(document.getElementById('app'));
  }
  ensureIds();
  /* 线上数据文件里原本的头像与签名，供「恢复」用（本机覆盖层生效之前先存一份） */
  var RAW_SITE = JSON.parse(JSON.stringify(DATA.site || {}));
  applySiteLocal();
  applyTagLibLocal();
  /* 内置内容快照：每次合并都先回到线上版本，再叠加本机条目，
     这样删除本机条目不会把 site-data.js 里的原有内容一起抹掉。 */
  var BUILTIN = {};
  KINDS.forEach(function (k) {
    BUILTIN[k] = JSON.parse(JSON.stringify(
      Object.prototype.toString.call(DATA[k]) === '[object Array]' ? DATA[k] : []));
  });
  /* 线上数据文件自带的 deleted.posts（其它设备上删除基础文章后发布的）也要认 */
  var BUILTIN_DEAD = JSON.parse(JSON.stringify(
    DATA.deleted && Object.prototype.toString.call(DATA.deleted.posts) === '[object Array]'
      ? { posts: DATA.deleted.posts } : { posts: [] }));
  function mergeLocal() {
    var local = readLocal();
    var dead = readDead();
    KINDS.forEach(function (k) {
      var base = JSON.parse(JSON.stringify(BUILTIN[k]));
      local[k].forEach(function (item) {
        var id = keyOf(item, k);
        if (!id) return;
        var found = false;
        for (var i = 0; i < base.length; i++) {
          if (keyOf(base[i], k) === id) { base[i] = item; found = true; break; }
        }
        if (!found) base.push(item);
      });
      /* 墓碑清理：条目已不在基础快照里（发布删除后 / 本机草稿）就不再保留；
         版本日志文章（build 生成，不在基础快照与 posts.js 里）的墓碑要保留 */
      dead[k] = dead[k].filter(function (id) {
        return inBuiltin(k, id) ||
          (k === 'posts' && (inBasePosts(id) || isChangelogSlug(id)));
      });
      DATA[k] = base.filter(function (x) { return dead[k].indexOf(keyOf(x, k)) < 0; });
    });
    setLs(DEAD_KEY, JSON.stringify(dead));
    /* posts.js 基础文章的删除走 site-data.js 里的 deleted.posts，前台据此过滤；
       本机墓碑与线上数据文件里的墓碑取并集 */
    var seen = {};
    DATA.deleted = { posts: BUILTIN_DEAD.posts.concat(dead.posts).filter(function (id) {
      if (seen[id]) return false;
      seen[id] = true;
      return true;
    }) };
    /* 通知前台重算文章集合：删掉的文章不用等刷新就从首页消失 */
    try {
      document.dispatchEvent(new CustomEvent('zb:studio-data'));
    } catch (e) {}
  }
  function upsert(kind, item) {
    var local = readLocal();
    var id = keyOf(item, kind);
    var replaced = false;
    local[kind] = local[kind].map(function (x) {
      if (keyOf(x, kind) === id) { replaced = true; return item; }
      return x;
    });
    if (!replaced) local[kind].push(item);
    /* 重新保存 = 撤销删除（墓碑只在「删除后未再保存」期间生效） */
    if (deadHas(kind, id)) deadRemove(kind, id);
    if (!setLs(LOCAL_KEY, JSON.stringify(local))) return false;
    mergeLocal();
    queueSync();
    return true;
  }
  /* ---------- 删除墓碑 ----------
     已发布内容（站点数据快照 / posts.js 基础文章）删除时记一条墓碑：
     本机先隐藏，发布上线后从数据文件里移除（posts.js 基础文章则以
     deleted.posts 列表随 site-data.js 下发，前台按 slug 过滤）。
     未发布过的本机草稿删除即消失，不留墓碑。 */
  function blankDead() {
    var o = {};
    KINDS.forEach(function (k) { o[k] = []; });
    return o;
  }
  function readDead() {
    var o = null, b = blankDead();
    try { o = JSON.parse(ls(DEAD_KEY) || 'null'); } catch (e) { o = null; }
    if (o) KINDS.forEach(function (k) {
      if (Object.prototype.toString.call(o[k]) === '[object Array]') b[k] = o[k];
    });
    return b;
  }
  function deadHas(kind, id) { return readDead()[kind].indexOf(id) >= 0; }
  function deadRemove(kind, id) {
    var d = readDead();
    d[kind] = d[kind].filter(function (x) { return x !== id; });
    setLs(DEAD_KEY, JSON.stringify(d));
  }
  function inBuiltin(kind, id) {
    return (BUILTIN[kind] || []).some(function (x) { return keyOf(x, kind) === id; });
  }
  function inBasePosts(id) {
    return (window.POSTS || []).some(function (p) { return p.slug === id; });
  }
  function isChangelogSlug(id) {
    return !!(window.CHANGELOG_POST && window.CHANGELOG_POST.slug) &&
      id === window.CHANGELOG_POST.slug;
  }
  function remove(kind, id) {
    /* 已发布内容记墓碑（本机隐藏 + 发布时从数据文件移除）；
       未发布过的本机草稿直接消失。版本日志文章同样可删。 */
    if (inBuiltin(kind, id) || (kind === 'posts' && (inBasePosts(id) || isChangelogSlug(id)))) {
      var d = readDead();
      if (d[kind].indexOf(id) < 0) d[kind].push(id);
      setLs(DEAD_KEY, JSON.stringify(d));
    }
    var local = readLocal();
    local[kind] = local[kind].filter(function (x) { return keyOf(x, kind) !== id; });
    setLs(LOCAL_KEY, JSON.stringify(local));
    mergeLocal();
    queueSync();
  }

  /* ---------- 判定：设备凭证 ----------
     标记绑定门禁摘要：sig = sha256(OWNER_HASH + '::device::' + t)。
     注意：本地标记只控制「是否显示工坊界面」，不含密钥本身；
     真正的发布权限永远由 GitHub 细粒度令牌决定，伪造本机标记拿不到任何内容。 */
  function isOwner() {
    var m = null;
    try { m = JSON.parse(ls(DEVICE_KEY) || 'null'); } catch (e) { m = null; }
    if (!m || !m.t) return false;
    if (Date.now() - m.t > DAYS * 86400000 * 1000) return false;
    return m.sig === sha256(OWNER_HASH + '::device::' + m.t);
  }
  function grant() {
    var t = Date.now();
    setLs(DEVICE_KEY, JSON.stringify({ t: t, sig: sha256(OWNER_HASH + '::device::' + t) }));
  }
  function revoke() { delLs(DEVICE_KEY); }
  function gateCheck(key) { return sha256(GATE_SALT + String(key || '').trim()) === OWNER_HASH; }
  /* 密钥只可能通过 URL 参数送进来：校验通过即写本机 90 天标记，
     随后立刻把地址栏清理成不含密钥的干净 URL。旧参数 o= 一并清掉且不再校验。 */
  function gateBoot() {
    var q = null;
    try { q = new URLSearchParams(String(window.location.search || '')); } catch (e) { q = null; }
    var key = q ? (q.get('key') || '') : '';
    var unlocked = !!(q && q.has('key') && gateCheck(key));
    if (unlocked) grant();
    /* 密钥与「发布完成」的临时参数都不留在地址栏；后者只用来触发一次整页刷新 */
    if (q && (q.has('key') || q.has('o') || q.has('published'))) {
      try {
        window.history.replaceState(null, '',
          String(window.location.pathname || '/') + String(window.location.hash || ''));
      } catch (e) {}
    }
    return unlocked;
  }
  function syncNav() {
    var nav = document.querySelector && document.querySelector('.nav');
    if (!nav || !nav.querySelector) return;
    var a = nav.querySelector('[data-nav="studio"]');
    var x = nav.querySelector('[data-nav="studio-exp"]');
    if (isOwner()) {
      if (!a) {
        var el = document.createElement('a');
        el.setAttribute('href', '#/studio');
        el.setAttribute('data-nav', 'studio');
        el.textContent = '工坊';
        nav.appendChild(el);
      }
      if (x && x.parentNode) x.parentNode.removeChild(x);
    } else {
      /* 游客：完整工坊不出现，换成只读的「工坊 · 体验」入口 */
      if (a && a.parentNode) a.parentNode.removeChild(a);
      if (!x) {
        var ex = document.createElement('a');
        ex.setAttribute('href', '#/studio-exp');
        ex.setAttribute('data-nav', 'studio-exp');
        ex.textContent = '工坊 · 体验';
        nav.appendChild(ex);
      }
    }
    /* 通知前台按「名称意境」设置刷新导航名（墨坊 / 墨坊 · 冥会） */
    try { document.dispatchEvent(new Event('zb-nav-sync')); } catch (e) {}
  }

  /* ---------- Markdown + LaTeX ----------
     渲染统一交给 assets/markdown.js（window.ZBMD）：工坊预览、前台文章、
     静态阅读版共用同一套输出，公式与代码块都不会被二次转义。 */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function mdRender(s) {
    return window.ZBMD ? window.ZBMD.render(s) : '<p>' + esc(s) + '</p>';
  }
  function htmlOfBody(s) { return mdRender(s); }
  /* 早期文章只存渲染后的 HTML，回填编辑器时近似还原为可读的 Markdown */
  function htmlToMd(s) {
    return String(s || '')
      .replace(/<h2[^>]*>/gi, '## ').replace(/<\/h2>/gi, '\n\n')
      .replace(/<h3[^>]*>/gi, '### ').replace(/<\/h3>/gi, '\n\n')
      .replace(/<li[^>]*>/gi, '- ').replace(/<\/li>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<p[^>]*>/gi, '').replace(/<\/p>/gi, '\n\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'").replace(/&amp;/g, '&')
      .replace(/\n{3,}/g, '\n\n').trim();
  }

  /* ---------- 小工具 ---------- */
  function today() {
    var d = new Date();
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function uid(p) { return p + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function val(id) { var e = document.getElementById(id); return e ? String(e.value || '').trim() : ''; }
  function setText(id, v) { var e = document.getElementById(id); if (e) e.value = String(v == null ? '' : v); }
  function splitTags(s) { return s.split(/[,，、\s]+/).filter(Boolean); }
  /* 自动摘要截断：超过 n 字时以「……」结尾，省略号计入总长 */
  function clipSummary(s, n) {
    s = String(s || '').trim();
    if (s.length <= n) return s;
    return s.slice(0, Math.max(1, n - 2)).replace(/[\s,，.。;；:：、!！?？'”’"]+$/, '') + '……';
  }

  /* ---------- 写文章工作台：草稿、工具栏与属性 ---------- */
  function blankDraft() {
    return { slug: '', title: '', markdown: '', tags: [], cover: '',
      summary: '', date: today(), status: 'draft', savedAt: '' };
  }
  function readDraft() {
    var d = null, b = blankDraft();
    try { d = JSON.parse(ls(DRAFT_KEY) || 'null'); } catch (e) { d = null; }
    if (d && typeof d === 'object') {
      ['slug', 'title', 'markdown', 'cover', 'summary', 'date', 'status', 'savedAt']
        .forEach(function (k) { if (d[k] != null) b[k] = String(d[k]); });
      if (Object.prototype.toString.call(d.tags) === '[object Array]') b.tags = d.tags.slice();
    }
    return b;
  }
  function savedLabel() {
    var d = state.draft || blankDraft();
    return d.savedAt ? '已自动保存至本机 · ' + d.savedAt : '文档尚未保存在本机';
  }
  function paintSaveLabel() {
    var a = document.getElementById('draft-saved');
    if (a) a.textContent = savedLabel();
    var b = document.getElementById('meta-saved');
    if (b) b.textContent = (state.draft && state.draft.savedAt) ? state.draft.savedAt : '尚未落盘';
  }
  function syncFromForm() {
    var d = state.draft || (state.draft = readDraft());
    d.title = val('f-title');
    var body = document.getElementById('f-body');
    if (body) d.markdown = body.value;
    d.cover = val('f-cover');
    d.summary = val('f-summary');
    d.date = val('f-date') || d.date;
    var wc = document.getElementById('word-count');
    if (wc) wc.textContent = String(d.markdown.replace(/\s/g, '').length) + ' 字';
    return d;
  }
  function writeDraft(quiet) {
    /* 体验模式不落盘：游客的编辑只在内存里演示，不会写入任何存储 */
    if (!isOwner()) return false;
    var d = syncFromForm(), t = new Date();
    function p(n) { return (n < 10 ? '0' : '') + n; }
    d.savedAt = p(t.getHours()) + ':' + p(t.getMinutes());
    if (!setLs(DRAFT_KEY, JSON.stringify(d))) {
      if (!quiet) say('本机存储空间不足，请先发布并清理。', 'warn');
      return false;
    }
    paintSaveLabel();
    return true;
  }
  function scheduleSave() {
    if (state.saveTimer) window.clearTimeout(state.saveTimer);
    state.saveTimer = window.setTimeout(function () { writeDraft(true); }, 500);
  }
  function refreshPreview() {
    var box = document.getElementById('post-preview');
    if (box) {
      /* 与线上文章阅读同一套重刷上色：多语言示例块逐段上色、
         data-code-lang 语言标识优先，保证预览与发布后的效果一致 */
      var html = mdRender(syncFromForm().markdown);
      if (window.ZBRehl) html = window.ZBRehl(html);
      box.innerHTML = html;
      /* 预览每敲一次字都重渲染，目录也按这次渲染出的标题实时重建 */
      if (window.ZBMD && window.ZBMD.refreshToc) window.ZBMD.refreshToc(box);
    }
    var desk = document.getElementById('desk-body');
    if (desk) desk.setAttribute('data-mode', state.mode);
  }
  function setMode(m) {
    state.mode = m;
    var desk = document.getElementById('desk-body');
    if (desk) desk.setAttribute('data-mode', m);
    var btns = document.querySelectorAll ? document.querySelectorAll('[data-mode-btn]') : [];
    Array.prototype.forEach.call(btns, function (b) {
      var on = b.getAttribute('data-mode-btn') === m;
      if (b.classList) b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    refreshPreview();
  }
  function renderTagPills() {
    var box = document.getElementById('tag-pills');
    var d = state.draft || blankDraft();
    var chosen = tagLibOrder(d.tags);
    if (box) {
      box.innerHTML = chosen.length ? chosen.map(function (t) {
        return '<span class="zb-tag-pill">#' + esc(t) +
          '<button type="button" data-tag-del="' + esc(t) + '" aria-label="移除标签">×</button></span>';
      }).join('') : '<span class="tag-empty">还没有标签</span>';
    }
    /* 首页两区只认 A / B：实时告诉站长这篇文章会不会出现在首页、在哪一栏 */
    var note = document.getElementById('f-home-pane-note');
    if (note) note.textContent = '首页展示：' + (chosen.indexOf('A') >= 0 ? '上半栏（A）'
      : chosen.indexOf('B') >= 0 ? '下半栏（B）' : '不展示 · 仅「文章」页');
  }
  function historyTags() { return tagLibChoices(); }
  function renderTagHistory() {
    var box = document.getElementById('tag-history');
    if (!box) return;
    var cur = (state.draft || blankDraft()).tags;
    box.innerHTML = historyTags().map(function (t) {
      return '<button type="button" class="tag-history-btn' + (cur.indexOf(t) >= 0 ? ' on' : '') +
        '" data-tag-add="' + esc(t) + '">+ ' + esc(t) + '</button>';
    }).join('') || '<span class="tag-empty">暂无历史标签</span>';
  }
  /* 杂谈表单：把标签库全部标签列成按钮，点一下写进隐藏的逗号分隔输入框 */
  function renderChPicker() {
    var box = document.getElementById('ch-tag-picker');
    if (!box) return;
    var cur = splitTags(val('f-ch-tags'));
    box.innerHTML = tagLibChoices().map(function (t) {
      return '<button type="button" class="tag-history-btn' + (cur.indexOf(t) >= 0 ? ' on' : '') +
        '" data-ch-tag="' + esc(t) + '">' + (cur.indexOf(t) >= 0 ? '✓ ' : '+ ') + esc(t) + '</button>';
    }).join('') || '<span class="tag-empty">标签库还是空的</span>';
  }
  /* 项目表单：技术标签只能从标签管理维护的标签库点选，输入框只读，不再手输 */
  function renderPjPicker() {
    var box = document.getElementById('pj-tag-picker');
    if (!box) return;
    var cur = splitTags(val('f-pj-tags'));
    box.innerHTML = tagLibChoices().map(function (t) {
      return '<button type="button" class="tag-history-btn' + (cur.indexOf(t) >= 0 ? ' on' : '') +
        '" data-pj-tag="' + esc(t) + '">' + (cur.indexOf(t) >= 0 ? '✓ ' : '+ ') + esc(t) + '</button>';
    }).join('') || '<span class="tag-empty">标签库还是空的</span>';
  }
  function renderCover() {
    var box = document.getElementById('cover-box');
    if (!box) return;
    var u = val('f-cover');
    box.innerHTML = u ? '<img src="' + esc(u) + '" alt="封面预览">' :
      '<span class="cover-empty">点击上传封面 / 粘贴图片 URL</span>';
  }
  function addTag(t) {
    var d = state.draft || (state.draft = readDraft());
    t = String(t || '').trim().replace(/^#/, '');
    if (!t || d.tags.indexOf(t) >= 0) return;
    d.tags.push(t);
    renderTagPills(); renderTagHistory(); writeDraft(true);
  }
  function delTag(t) {
    var d = state.draft || readDraft();
    d.tags = d.tags.filter(function (x) { return x !== t; });
    state.draft = d;
    renderTagPills(); renderTagHistory(); writeDraft(true);
  }
  function insertMd(before, after, placeholder, atLineStart) {
    var ta = document.getElementById('f-body');
    if (!ta) return;
    var s = ta.selectionStart, e = ta.selectionEnd, v = ta.value;
    /* 先记下点击前的视角：改 value / 重新聚焦 / 移动光标都会让浏览器把长文滚到末尾 */
    var top = ta.scrollTop || 0;
    var pageY = window.pageYOffset ||
      (document.documentElement && document.documentElement.scrollTop) || 0;
    var caret;
    if (atLineStart) {
      /* 标题类工具插到当前行的行首，光标停在标记之后 */
      var ls = v.lastIndexOf('\n', s - 1) + 1;
      ta.value = v.slice(0, ls) + before + v.slice(ls);
      caret = s + before.length;
    } else {
      var sel = v.slice(s, e) || placeholder || '';
      ta.value = v.slice(0, s) + before + sel + (after || '') + v.slice(e);
      caret = s + before.length + sel.length;
    }
    try { ta.focus({ preventScroll: true }); }
    catch (err) { try { ta.focus(); } catch (e2) {} }
    if (ta.setSelectionRange) {
      try { ta.setSelectionRange(caret, caret); } catch (err2) {}
    }
    try { ta.scrollTop = top; } catch (err3) {}
    try { if (window.scrollTo) window.scrollTo(0, pageY); } catch (err4) {}
    syncFromForm(); refreshPreview(); scheduleSave();
  }
  /* 格式优化：把当前表单的正文交给 ZBMD.tidy 去多余空格与空行。
     代码块、公式与行内代码原样保留，整理前后预览一致；写作台顺手落盘草稿。 */
  function tidyForm() {
    var ids = ['f-body', 'f-ch-body', 'f-moment-text'], ta = null;
    for (var i = 0; i < ids.length; i++) {
      var el = document.getElementById(ids[i]);
      if (el) { ta = el; break; }
    }
    if (!ta || !window.ZBMD || !window.ZBMD.tidy) return say('当前没有可整理的正文。', 'warn');
    var loose = readTidyMode() === 'loose';
    var before = ta.value, after = window.ZBMD.tidy(before, { mode: readTidyMode(), indent: readIndent() });
    if (after === before) return say('格式已经很整齐，没有多余空格或空行。');
    ta.value = after;
    if (ta.id === 'f-body') { syncFromForm(); refreshPreview(); writeDraft(true); }
    say(loose ? '已按「舒展」方式整理：内容之间留空行、公式两侧各留一个空格，代码块缩进统一。'
              : '格式已整理：去掉 ' + (before.length - after.length) +
                ' 个多余字符、去掉公式两侧空格并统一代码块缩进。');
  }
  /* ---------- 工具栏：Markdown + 本站拓展 + LaTeX ----------
     两行：上行是 Markdown 与本站拓展（洛谷容器指令），下行是 LaTeX。
     组与组之间用一条细线隔开，按钮上直接画它插进去的东西——分式是上下两层、
     根号带根号线、上标是 x²、三线表是两道粗线——不写文字也一眼知道点了会得到什么。 */
  function mdIco(d, co) {
    return '<svg' + (co ? ' class="md-co-' + co + '"' : '') +
      ' viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>';
  }
  var MD_ICON = {
    vl: mdIco('<path d="M5.2 4.4v15.2"/><path d="M9.6 7.4h9.8M9.6 12h9.8M9.6 16.6h6.6"/>'),
    table: mdIco('<rect x="3.6" y="5.2" width="16.8" height="13.6" rx="2.2"/>' +
      '<path d="M3.6 9.8h16.8M3.6 14.4h16.8M9.2 5.2v13.6M14.8 5.2v13.6"/>'),
    truck: mdIco('<path d="M3.8 6.5h16.4M3.8 9.7h16.4"/><path d="M3.8 14.9h16.4M3.8 18.2h16.4"/>'),
    link: mdIco('<path d="M10.2 13.9a4.2 4.2 0 0 0 5.9 0l2.2-2.2a4.2 4.2 0 0 0-5.9-5.9l-1.4 1.3"/>' +
      '<path d="M13.8 10.1a4.2 4.2 0 0 0-5.9 0l-2.2 2.2a4.2 4.2 0 0 0 5.9 5.9l1.3-1.3"/>'),
    image: mdIco('<rect x="3.6" y="5.2" width="16.8" height="13.6" rx="2.4"/>' +
      '<circle cx="8.7" cy="10.3" r="1.4"/><path d="M3.9 17.5l5-4.9 3.4 3.2 3-2.6 4.8 4.3"/>'),
    toc: mdIco('<path d="M4.6 7.2h.02M9 7.2h10.4M4.6 12h.02M9 12h10.4M4.6 16.8h.02M9 16.8h10.4"/>'),
    epig: mdIco('<path d="M9.8 7.6C7.6 8.1 6.2 9.7 6.2 12c0 1.5.9 2.4 2.1 2.4 1.1 0 1.9-.8 1.9-1.9s-.7-1.8-1.7-1.8"/>' +
      '<path d="M17.9 7.6c-2.2.5-3.6 2.1-3.6 4.4 0 1.5.9 2.4 2.1 2.4 1.1 0 1.9-.8 1.9-1.9s-.7-1.8-1.7-1.8"/>'),
    fold: mdIco('<rect x="3.6" y="5.6" width="16.8" height="12.8" rx="2.4"/>' +
      '<path d="M10.3 9.6l3 2.4-3 2.4"/><path d="M7 12h.02"/>'),
    align: mdIco('<path d="M4.4 6.8h15.2M7.4 12h9.2M5.6 17.2h12.8"/>'),
    matrix: mdIco('<path d="M8.2 5.6H5.4v12.8h2.8M15.8 5.6h2.8v12.8h-2.8"/>' +
      '<circle cx="10.4" cy="9.4" r="1" fill="currentColor" stroke="none"/>' +
      '<circle cx="13.6" cy="9.4" r="1" fill="currentColor" stroke="none"/>' +
      '<circle cx="10.4" cy="14.6" r="1" fill="currentColor" stroke="none"/>' +
      '<circle cx="13.6" cy="14.6" r="1" fill="currentColor" stroke="none"/>'),
    cases: mdIco('<path d="M8.6 4.6c-2.2 0-3.4 1.2-3.4 3.4v8c0 2.2 1.2 3.4 3.4 3.4"/>' +
      '<path d="M10.6 8.6h7.6M10.6 12h5.4M10.6 15.4h7.6"/>'),
    codeblock: mdIco('<rect x="3.8" y="5.4" width="16.4" height="13.2" rx="2.2"/>' +
      '<path d="M9.8 10.2l-1.5 1.8 1.5 1.8M14.2 10.2l1.5 1.8-1.5 1.8"/>'),
    /* 标注（Obsidian Callout）：图标与正文里的 .zb-co 保持同一副面孔 */
    coNote: mdIco('<path d="M12.2 19.8h8.2"/><path d="M16.4 4.3a2 2 0 0 1 2.8 2.8L7.6 18.7l-3.4.9.9-3.4Z"/>', 'blue'),
    coInfo: mdIco('<circle cx="12" cy="12" r="8.6"/><path d="M12 15.8v-3.9M12 8.3h.02"/>', 'blue'),
    coTip: mdIco('<path d="M8.8 14.4a2.4 2.4 0 0 0 2.4-2.4c0-1.3-.5-1.9-1-2.9-1-2-.2-3.8 1.9-5.6.5 2.4 1.9 4.6 3.8 6.1 1.9 1.5 2.8 3.3 2.8 5.2a6.6 6.6 0 1 1-13.2 0c0-1.1.4-2.2.9-2.8a2.4 2.4 0 0 0 2.4 2.4Z"/>', 'teal'),
    coOk: mdIco('<path d="M19.6 6.4 9.6 16.4 5 11.8"/>', 'green'),
    coWarn: mdIco('<path d="M10.5 4.4 2.6 17.9a1.9 1.9 0 0 0 1.6 2.9h15.6a1.9 1.9 0 0 0 1.6-2.9L13.5 4.4a1.9 1.9 0 0 0-3 0Z"/>' +
      '<path d="M12 9.4v3.9M12 16.9h.02"/>', 'amber'),
    coDanger: mdIco('<path d="M13.2 2.8 4.1 13.6h6.5l-.9 7.6 9.2-11h-6.4l.7-7.4Z"/>', 'red'),
    coSample: mdIco('<path d="M8.8 6.4h11M8.8 12h11M8.8 17.6h11"/><path d="M4.4 6.4h.02M4.4 12h.02M4.4 17.6h.02"/>', 'purple'),
    coQuote: mdIco('<path d="M9.8 8.4H7.2a2 2 0 0 0-2 2v1.8a2 2 0 0 0 2 2h1.4v1.4a2.4 2.4 0 0 1-2.4 2.4"/>' +
      '<path d="M19.2 8.4h-2.6a2 2 0 0 0-2 2v1.8a2 2 0 0 0 2 2h1.4v1.4a2.4 2.4 0 0 1-2.4 2.4"/>', 'gray')
  };
  /* 公式图标用站点自带数学字体，跟正文公式同一副面孔 */
  function m(s) { return '<span class="md-m">' + s + '</span>'; }
  var MD_FRAC_ICO = '<span class="md-frac"><i>a</i><i class="md-frac-bar"></i><i>b</i></span>';
  /* 尖顶标注（向量 / 帽子）：上一行是箭头或帽子，下一行是字母 */
  function mdAcc(top, base) {
    return '<span class="md-acc"><i>' + top + '</i><i>' + base + '</i></span>';
  }
  /* 组：同一组的按钮紧挨，组间一条细线。结构 = [图标, 插入前, 插入后, 说明, 行首] */
  var TOOL_ROWS = [
    { cap: 'Markdown', groups: [
      [['H1', '# ', '', '一级标题', 1], ['H2', '## ', '', '二级标题', 1], ['H3', '### ', '', '三级标题', 1],
        ['<span class="md-vlbar" aria-hidden="true"></span><b class="md-lv">H</b>', '##| ', '', '渐变竖线标题（##| 标题）', 1]],
      [['<b>B</b>', '**', '**', '加粗'], ['<i>I</i>', '*', '*', '斜体'], ['<s>S</s>', '~~', '~~', '删除线'],
        ['<span class="md-code">&lt;/&gt;</span>', '`', '`', '行内代码'],
        [MD_ICON.codeblock, '\n```c\n', '\n```\n', '代码块（可写语言与 lnum / l=…）']],
      [['<span class="md-quote">❝</span>', '> ', '', '引用'], ['•', '- ', '', '无序列表'],
        ['1.', '1. ', '', '有序列表'], ['☑', '- [ ] ', '', '任务项']],
      [[MD_ICON.table, '\n| 列一 | 列二 |\n| :---: | :---: |\n| 内容 | 内容 |\n', '', '表格（^ 上并、< 左并）'],
        [MD_ICON.link, '[', '](https://)', '链接'], [MD_ICON.image, '![说明](/assets/photos/', ' =640x)', '图片（可写 =宽x高）'],
        ['<span class="md-rule"></span>', '\n---\n', '', '分隔线']]
    ] },
    { cap: '拓展', groups: [
      [[MD_ICON.toc, '\n:::cont:::\n', '', '目录卡片（:::cont::: / :::cont[2,3]{1}:::）'],
        [MD_ICON.vl, '\n:::|\n', '\n:::\n', '渐变竖线区块（:::| … :::，{1} 带底色）'],
        [MD_ICON.epig, '\n:::epig[——星梦Staream]\n', '\n:::\n', '引言与署名（:::epig[署名] … :::）'],
        [MD_ICON.fold, '\n:::succ[提示标题]{open}\n', '\n:::\n', '四色折叠框（info / succ / warn / err）'],
        [MD_ICON.align, '\n:::align{c}\n', '\n:::\n', '对齐容器（:::align{c} 居中 / {r} 靠右）'],
        [MD_ICON.truck, '\n:::truck\n| 测试点 | 说明 |\n| :-: | :-: |\n| 1 | 样例 |\n:::\n', '', '三线表（:::truck … :::）']]
    ] },
    /* Obsidian 标注卡片：与上面的 :::info 折叠框并存，两种写法互不干扰。
       类型名大小写不敏感，未知名字会退回 note；- 默认收起、+ 默认展开。 */
    { cap: '标注', groups: [
      [[MD_ICON.coNote, '\n\n> [!note] 标题\n> ', '', '笔记卡片；类型可换成 info / tip / success / warning / danger / example / quote，类型后加 - 默认收起、加 + 默认展开'],
        [MD_ICON.coInfo, '\n\n> [!info] 标题\n> ', '', '信息卡片（> [!info] 标题）'],
        [MD_ICON.coTip, '\n\n> [!tip] 标题\n> ', '', '提示卡片（> [!tip] 标题）'],
        [MD_ICON.coOk, '\n\n> [!success] 标题\n> ', '', '成功卡片（> [!success] 标题）'],
        [MD_ICON.coWarn, '\n\n> [!warning] 标题\n> ', '', '警告卡片（> [!warning] 标题）'],
        [MD_ICON.coDanger, '\n\n> [!danger] 标题\n> ', '', '危险卡片（> [!danger] 标题）'],
        [MD_ICON.coSample, '\n\n> [!example] 标题\n> ', '', '示例卡片（> [!example] 标题）'],
        [MD_ICON.coQuote, '\n\n> [!quote] 标题\n> ', '', '引用卡片（> [!quote] 标题）']]
    ] },
    /* Obsidian 双链：正文里写 [[#标题]] 就跳到本文那个标题，写 [[标题]] 找同名文章。
       浏览器的渲染器按标题文字认锚点，所以点一下按钮补好双方括号就行。 */
    { cap: '双链', groups: [
      [['<span class="md-m-s">[[#</span>', '[[#', ']]', '本文标题双链（[[#标题]]，点一下就跳到那个标题）'],
        ['<span class="md-m-s">[[</span>', '[[', ']]', '文章双链（[[文章标题]]，按标题自动找到那篇）'],
        ['<span class="md-m-s">|</span>', '[[', '|显示文字]]', '带显示文字的链接（[[标题|显示文字]]）']]
    ] },
    { cap: '公式', groups: [
      [['<span class="md-m-s">$</span>', '$', '$', '行内公式 $…$'],
        ['<span class="md-m-s">$$</span>', '\n$$\n', '\n$$\n', '块级公式 $$…$$'],
        [MD_FRAC_ICO, '\\frac{', '}{b}', '分式'],
        [m('√') + '<i class="md-deg">n</i>', '\\sqrt[n]{', '}', 'n 次根'], [m('√'), '\\sqrt{', '}', '根号'],
        [m('x<sup>2</sup>'), '^{', '}', '上标'], [m('x<sub>i</sub>'), '_{', '}', '下标']],
      [[m('∑'), '\\sum_{i=1}^{n} ', '', '求和（带上下限）'], [m('∏'), '\\prod_{i=1}^{n} ', '', '连乘'],
        [m('∫'), '\\int_{a}^{b} ', '', '定积分'], [m('lim'), '\\lim_{x \\to 0} ', '', '极限'],
        [m('∞'), '\\infty ', '', '无穷']],
      [[MD_ICON.matrix, '\n$$\n\\begin{pmatrix}\n a & b \\\\\n c & d\n\\end{pmatrix}\n$$\n', '', '矩阵'],
        [MD_ICON.cases, '\n$$\n\\begin{cases}\n x, & x > 0 \\\\\n 0, & x \\le 0\n\\end{cases}\n$$\n', '', '分段函数'],
        ['<span class="md-bin"><b>(</b><span class="md-bin-in"><i>n</i><i>k</i></span><b>)</b></span>', '\\binom{n}{k}', '', '组合数'],
        [mdAcc('→', 'x'), '\\vec{', '}', '向量'], [mdAcc('^', 'x'), '\\hat{', '}', '估计量 / 帽子']]
    ] },
    { cap: '符号', groups: [
      [[m('α'), '\\alpha ', '', '希腊字母 α'], [m('β'), '\\beta ', '', '希腊字母 β'],
        [m('θ'), '\\theta ', '', '希腊字母 θ'], [m('λ'), '\\lambda ', '', '希腊字母 λ'],
        [m('π'), '\\pi ', '', '希腊字母 π'], [m('Δ'), '\\Delta ', '', '希腊字母 Δ']],
      [[m('≤'), '\\le ', '', '小于等于'], [m('≥'), '\\ge ', '', '大于等于'],
        [m('≠'), '\\ne ', '', '不等于'], [m('≈'), '\\approx ', '', '约等于'],
        [m('→'), '\\to ', '', '箭头 →'], [m('∈'), '\\in ', '', '属于']],
      [[m('×'), '\\times ', '', '乘号 ×'], [m('·'), '\\cdot ', '', '点乘 ·'],
        [m('∂'), '\\partial ', '', '偏导 ∂'], [m('∇'), '\\nabla ', '', '梯度 ∇']]
    ] }
  ];
  /* 点一下就知道插哪一段：把组里的结构摊平成一张表，按钮只记下标 */
  var MD_TOOLS = [];
  TOOL_ROWS.forEach(function (row) {
    row.groups.forEach(function (g) {
      g.forEach(function (t) {
        MD_TOOLS.push({ i: t[0], b: t[1], a: t[2], t: t[3], s: !!t[4] });
      });
    });
  });
  var mdToolN = 0;
  function toolHtml() {
    mdToolN = 0;
    return TOOL_ROWS.map(function (row) {
      return '<div class="md-row"><span class="md-cap">' + row.cap + '</span>' +
        row.groups.map(function (g, gi) {
          var set = '<span class="md-set">' + g.map(function (t) {
            var n = mdToolN++;
            return '<button class="md-tool" type="button" data-md="' + n + '" title="' + esc(t[3]) +
              '" aria-label="' + esc(t[3]) + '">' + t[0] + '</button>';
          }).join('') + '</span>';
          return gi ? '<span class="md-sep" aria-hidden="true"></span>' + set : set;
        }).join('') + '</div>';
    }).join('');
  }
  function download(name, text) {
    try {
      var blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
    } catch (e) { say('下载失败，请改用导出内容手动复制。'); }
  }
  function dataFile() {
    return '/* 星梦Staream · 由工坊发布生成 */\nwindow.STUDIO_DATA = ' +
      JSON.stringify(DATA, null, 2) + ';\n';
  }
  function say(msg, kind) {
    state.msg = msg;
    var box = document.getElementById('studio-msg');
    if (box) { box.textContent = msg; box.className = 'studio-msg ' + (kind || 'ok'); }
  }
  /* 体验模式权限弹窗：居中玻璃卡 + 猫猫颜文字，自动淡出、点击即关；
     替代旧面包屑下的一行小字提示 */
  function expDenied() {
    if (!document.body || !document.createElement) return;
    var old = document.querySelector('.exp-modal');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var box = document.createElement('div');
    box.className = 'exp-modal';
    box.innerHTML = '<div class="exp-modal-card"><b>仅供体验 · 权限不足</b>' +
      '<span class="exp-modal-face">ฅ^•~•^ฅ</span></div>';
    document.body.appendChild(box);
    if (window.requestAnimationFrame) {
      window.requestAnimationFrame(function () { box.classList.add('show'); });
    }
    /* rAF 在个别环境（无头首帧前）可能不调度，40ms 定时兜底保证弹入动画必然开始 */
    window.setTimeout(function () { box.classList.add('show'); }, 40);
    var closed = false;
    var close = function () {
      if (closed) return;
      closed = true;
      box.classList.remove('show');
      window.setTimeout(function () {
        if (box.parentNode) box.parentNode.removeChild(box);
      }, 320);
    };
    box.addEventListener('click', close);
    window.setTimeout(close, 1700);
  }
  function reloadSoon(msg) {
    say(msg + ' · 正在刷新…');
    window.setTimeout(function () { location.reload(); }, 700);
  }
  /* 发布完成：清空工坊内容并整页回到首页。
     confirmed 为真（站点数据文件已确认更新）才清理本机副本，构建未完成时
     先留着，避免首页短暂看不到刚发布的内容；草稿与编辑态一律清空。
     带 ?published 强制整页导航，并给站点数据文件换一个会话内版本号绕开缓存。 */
  function goHome(confirmed) {
    /* 还有改动没写回仓库时先等同步落地，别让整页导航把请求掐断（最多等 10 秒） */
    if (!state.goHomeWaiting && autoEnabled() && syncToken() &&
        (sync.timer || sync.dirty || sync.running)) {
      state.goHomeWaiting = true;
      if (sync.timer) { window.clearTimeout(sync.timer); sync.timer = null; runSync(); }
      var waited = 0;
      (function waitSync() {
        if ((sync.dirty || sync.running) && waited < 20) {
          waited++;
          window.setTimeout(waitSync, 500);
        } else {
          state.goHomeWaiting = false;
          goHome(confirmed);
        }
      })();
      return;
    }
    delLs(DRAFT_KEY);
    /* 名片设置已随站点数据文件发布，本机覆盖层可以撤掉，避免以后另一台设备改了不生效 */
    if (confirmed) { delLs(LOCAL_KEY); delLs(SITE_KEY); delLs(TAGLIB_KEY); }
    state.draft = null;
    state.editing = null;
    state.files = [];
    state.fileNotes = [];
    state.momentImg = '';
    try {
      if (window.sessionStorage) window.sessionStorage.setItem('zb-data-v', String(Date.now()));
    } catch (e) {}
    var base = String(window.location.pathname || '/');
    window.location.replace(base + '?published=' + Date.now());
  }
  function homeSoon(confirmed, msg) {
    say(msg);
    window.setTimeout(function () { goHome(confirmed); }, 1100);
  }

  /* ---------- 解锁页 ---------- */
  function lockHtml() {
    /* 非站长设备看到的和访问任何不存在的路径完全一样：没有激活码、没有工坊、没有任何提示 */
    return '<div class="notfound glass">' +
      '<div class="lock-star"><svg viewBox="0 0 100 100"><use href="#puffy-star"/></svg></div>' +
      '<h1>页面不存在</h1>' +
      '<p>你要找的页面可能已被移动或删除。</p>' +
      '<p><a class="soft-btn" href="#/">回到首页</a></p></div>';
  }

  /* ---------- 工坊外壳 ---------- */
  /* 管理面板菜单（Pure-Admin 形式）：左侧分组导航 + 顶栏面包屑。
     data-tab 委托与旧的 .stab 完全一致，切换逻辑不变。 */
  var ADM_TABS = [
    { group: '内容创作', items: [
      ['post', '文章', 'M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z'],
      ['photo', '相册', 'M21 19V5c0-1.1-.9-2-2-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2zM8.5 12.5l2.5 3.01L14.5 12l4.5 6H5l3.5-5.5z'],
      ['moment', '说说', 'M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2z'],
      ['chatter', '杂谈', 'M21 6h-2v9H6v2c0 .55.45 1 1 1h11l4 4V7c0-.55-.45-1-1-1zm-4 6V3c0-.55-.45-1-1-1H3c-.55 0-1 .45-1 1v14l4-4h10c.55 0 1-.45 1-1z'],
      ['project', '项目', 'M10 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z'],
      ['friend', '友链', 'M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z']
    ] },
    { group: '内容', items: [
      ['manage', '内容', 'M3 13h8V3H3v10zm0 8h8v-6H3v6zm10 0h8V11h-8v10zm0-18v6h8V3h-8z'],
      ['taglib', '标签', 'M21.41 11.58l-9-9A2 2 0 0 0 11 2H4a2 2 0 0 0-2 2v7a2 2 0 0 0 .59 1.42l9 9A2 2 0 0 0 13 22a2 2 0 0 0 1.41-.59l7-7A2 2 0 0 0 22 13a2 2 0 0 0-.59-1.42zM6.5 8A1.5 1.5 0 1 1 8 6.5 1.5 1.5 0 0 1 6.5 8z']
    ] },
    { group: '站宠', items: [
      /* 「宠物」：花信的昵称 / 聊天接口 / SKILL 追加规范。这些只存本机，
         放在工坊里而不是公开设置页，API 与规范文件就不会摆在访客面前 */
      ['pet', '宠物', 'M4.5 15.5c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.5-4c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm5 0c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.5 4c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm-6 4.5c-2.5 0-4.5-1.4-4.5-3.2 0-1.2 1-2.1 2.2-1.8.8.2 1.5.5 2.3.5s1.5-.3 2.3-.5c1.2-.3 2.2.6 2.2 1.8 0 1.8-2 3.2-4.5 3.2z']
    ] },
    { group: '站点与发布', items: [
      ['settings', '设置', 'M19.14 12.94c.04-.3.06-.61.06-.94s-.02-.64-.07-.94l2.03-1.58c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54c-.04-.24-.24-.41-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58c-.18.14-.23.41-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z'],
      ['site', '名片', 'M20 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm-9 7H5V9h6v2zm0-4H5V5h6v2zm9 10h-8v-2h8v2zm0-4h-8v-2h8v2z'],
      ['about', '关于', 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z'],
      ['publish', '发布 / 同步', 'M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96zM14 13v4h-4v-4H7l5-5 5 5h-3z']
    ] }
  ];
  function admLabel(tab) {
    for (var g = 0; g < ADM_TABS.length; g++)
      for (var i = 0; i < ADM_TABS[g].items.length; i++)
        if (ADM_TABS[g].items[i][0] === tab) return ADM_TABS[g].items[i][1];
    return '文章';
  }
  function admMenu() {
    return ADM_TABS.map(function (g) {
      var items = g.items.filter(function (t) { return t[0] !== 'pet' || isOwner(); });
      if (!items.length) return '';
      return '<div class="adm-group">' + g.group + '</div>' + items.map(function (t) {
        return '<button class="adm-item' + (state.tab === t[0] ? ' on' : '') +
          '" type="button" data-tab="' + t[0] + '">' +
          '<span class="adm-ico"><svg viewBox="0 0 24 24"><path d="' + t[2] + '"/></svg></span>' +
          '<span>' + t[1] + '</span></button>';
      }).join('');
    }).join('');
  }
  function studioHtml(expMode) {
    var warn = sync.warn ? ' warn' : '';
    return '<div class="studio-wrap" id="studio-panel">' +
      '<div class="adm">' +
        '<aside class="adm-side glass">' +
          '<div class="adm-brand"><span class="adm-logo"><svg viewBox="0 0 24 24"><path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8L12 2z"/></svg></span>' +
          '<div><b>工坊</b><i>' + (expMode ? 'EXPERIENCE' : 'OWNER STUDIO') + '</i></div></div>' +
          '<nav class="adm-menu">' + admMenu() + '</nav>' +
          '<div class="adm-side-foot"><button class="soft-btn" type="button" data-act="' +
            (expMode ? 'exit-exp">退出体验' : 'lock">退出站长模式') + '</button></div>' +
        '</aside>' +
        '<div class="adm-main">' +
          '<header class="adm-top glass">' +
            '<div class="adm-crumb"><span>工坊</span><i>/</i><b>' + admLabel(state.tab) + '</b></div>' +
            '<div class="adm-top-right">' + (expMode ? '' :
              '<span id="sync-badge" class="sync-badge' + warn + '">' +
              (sync.warn ? '待同步' : '自动同步') + '</span>') +
              '<span class="adm-owner">' + (expMode ? '体验模式' : '站长模式') + '</span></div>' +
          '</header>' +
          '<div class="adm-body">' +
            '<div id="studio-msg" class="studio-msg">' + esc(state.msg) + '</div>' +
            formHtml() +
          '</div>' +
        '</div>' +
      '</div>' +
    '</div>';
  }
  function field(label, id, ph, type, value) {
    /* 每个字段包成一个 .f-cell：在 .f-row 两列网格里格子才是完整字段（标签在上、输入框在下），
       否则 label / input 各自成为网格项，会排成「左标签右输入」的半行，视觉上留白。
       第 5 个参数给重编辑表单回填原值，重绘后不会丢失。 */
    return '<span class="f-cell"><label class="f-label" for="' + id + '">' + label + '</label>' +
      '<input class="f-input" id="' + id + '" type="' + (type || 'text') + '" placeholder="' + (ph || '') +
      '" value="' + esc(value == null ? '' : value) + '"></span>';
  }
  function area(label, id, ph, rows) {
    return '<span class="f-cell"><label class="f-label" for="' + id + '">' + label + '</label>' +
      '<textarea class="f-input f-area" id="' + id + '" rows="' + (rows || 7) +
      '" placeholder="' + (ph || '') + '"></textarea></span>';
  }
  /* 写文章与其它分页同一套「玻璃卡片」美术框架：标题、工具栏、正文、
     属性字段（封面 / 标签 / 分类 / 摘要 / 日期）与发布动作按同样的
     f-label + f-input 体系纵向排布，比例与其它表单一致。 */
  function formPost() {
    var d = state.draft || readDraft();
    var editing = !!(state.editing && state.editing.kind === 'posts');
    var modes = [['write', '写作'], ['split', '并排'], ['preview', '预览']];
    return '<div class="studio-form glass post-form"><h2>文章</h2>' +
      editingBanner('文章', 'posts') +
      '<span class="f-cell"><label class="f-label" for="f-title">标题</label>' +
      '<input class="f-input post-title" id="f-title" type="text" placeholder="文章大标题…" ' +
        'value="' + esc(d.title) + '" aria-label="文章标题"></span>' +
      '<div class="desk-toolbar" role="toolbar" aria-label="Markdown 与 LaTeX 工具栏">' +
        '<div class="md-tools">' + toolHtml() + '</div>' +
        '<div class="mode-switch" role="group" aria-label="编辑视图">' + modes.map(function (m) {
          return '<button type="button" data-mode-btn="' + m[0] + '" aria-pressed="' +
            (state.mode === m[0] ? 'true' : 'false') + '" class="' +
            (state.mode === m[0] ? 'on' : '') + '">' + m[1] + '</button>';
        }).join('') + '</div>' +
        '<button class="md-tool tidy-btn" type="button" data-act="tidy" ' +
          'title="去掉多余空格与空行，预览效果不变">✦ 格式优化</button>' +
      '</div>' +
      '<div class="desk-body" id="desk-body" data-mode="' + state.mode + '">' +
        '<textarea id="f-body" class="desk-textarea" spellcheck="false" ' +
          'placeholder="用 Markdown 写正文，用 $…$ / $$…$$ 写 LaTeX 公式…">' +
          esc(d.markdown) + '</textarea>' +
        '<div id="post-preview" class="desk-preview article-body"></div>' +
      '</div>' +
      '<div class="desk-foot"><span>支持Markdown及本站拓展，与LaTeX · 自动保存在本机</span>' +
        '<span class="desk-saved" id="draft-saved">' + esc(savedLabel()) + '</span>' +
        '<span id="word-count">0 字</span></div>' +
      '<div class="f-row post-attr-row">' +
        '<span class="f-cell pc-cover"><label class="f-label" for="f-cover">封面图</label>' +
          '<input class="f-input" id="f-cover" type="text" placeholder="粘贴图片 URL，或点下方选本地图片…" ' +
            'value="' + esc(d.cover) + '" aria-label="封面图地址">' +
          '<div class="cover-box" id="cover-box" data-act="cover-pick" role="button" tabindex="0" ' +
            'title="点击选择本地图片"></div>' +
          '<input class="f-input f-file" id="f-cover-file" type="file" accept="image/*" aria-label="上传封面图">' +
        '</span>' +
        '<span class="f-cell pc-side"><label class="f-label" for="f-tag-input">标签</label>' +
          '<div class="tag-pills" id="tag-pills"></div>' +
          '<input class="f-input" id="f-tag-input" type="text" placeholder="+ 输入标签后按回车">' +
          '<div class="tag-history" id="tag-history"></div>' +
          '<p class="meta-note">下面列出标签库全部标签，点一下即可添加；A / B 是首页文章卡分区标签：选 A 只进首页上半栏、选 B 只进下半栏，都不选则只在「文章」页展示。</p>' +
          '<p class="meta-note home-pane-note" id="f-home-pane-note" aria-live="polite"></p>' +
        '</span>' +
      '</div>' +
      '<span class="f-cell"><label class="f-label" for="f-date">发布日期</label>' +
        '<input class="f-input" id="f-date" type="date" value="' + esc(d.date) + '">' +
      '</span>' +
      '<span class="f-cell"><label class="f-label" for="f-summary">摘要</label>' +
        '<textarea class="f-input f-area" id="f-summary" rows="4" ' +
          'placeholder="记录一下这篇内容的核心思绪…">' + esc(d.summary) + '</textarea>' +
        '<p class="meta-note">摘要会显示在首页卡片与搜索结果里；留空时自动截取正文前 200 字。</p>' +
      '</span>' +
      '<div class="f-actions">' +
        '<button class="soft-btn" type="button" data-act="draft-save">存为草稿</button>' +
        '<button class="primary-btn" type="button" data-act="publish-post">' +
        (editing ? '保存修改' : '正式发布') + '</button>' +
      '</div>' +
      '<p class="f-hint">发布先写入本机内容，开启自动同步后会立即写进网站；存为草稿只留在本机。' +
        '最近落盘：<b id="meta-saved">' + esc(d.savedAt || '尚未落盘') + '</b></p></div>';
  }
  function albumOptions() {
    var albums = DATA.albums || [];
    return '<option value="__new__">＋ 新建一个相册</option>' + albums.map(function (a) {
      return '<option value="' + esc(a.id) + '">' + esc(a.title) + '</option>';
    }).join('');
  }
  /* 待保存图片逐张配一个文字批注输入框，重绘后从 state.fileNotes 回填 */
  function renderFilePreview() {
    var box = document.getElementById('file-preview');
    if (!box) return;
    box.innerHTML = state.files.map(function (src, i) {
      return '<div class="fp-tile"><img src="' + esc(src) + '" alt="待保存的图片">' +
        '<input class="f-input" id="f-file-note-' + i + '" type="text" ' +
        'placeholder="这张照片的文字批注" value="' + esc(state.fileNotes[i] || '') + '"></div>';
    }).join('');
  }
  function formPhoto() {
    var ed = (state.editing && state.editing.kind === 'albums') ? findItem('albums', state.editing.id) : null;
    /* 标记「移除某张照片」会重绘表单，先把用户刚填的字段接住，避免输入被清空 */
    var f = (ed && state.editing && state.editing.form) || {};
    var edTitle = f.title != null ? f.title : (ed ? ed.title : '');
    var edDesc = f.desc != null ? f.desc : (ed ? ed.desc : '');
    var edDate = f.date || today();
    var edNote = f.note || '';
    var albumField = ed
      ? '<div class="f-row">' +
        field('相册标题', 'f-album-title', '例如：周末的光', 'text', edTitle) +
        field('相册说明', 'f-album-desc', '一句话', 'text', edDesc) + '</div>'
      : '<label class="f-label" for="f-album">归入相册</label>' +
        '<select class="f-input" id="f-album">' + albumOptions() + '</select>' +
        '<div id="new-album-box">' + field('新相册标题', 'f-album-title', '例如：周末的光') +
        field('新相册说明', 'f-album-desc', '一句话') + '</div>';
    var drops = (ed && state.editing && state.editing.drop) || [];
    var existing = ed
      ? '<div class="album-edit-photos"><label class="f-label">相册里共 ' +
        (ed.photos || []).length + ' 张照片 · 点「移除」标记，保存修改后生效</label>' +
        '<div class="aep-grid">' + (ed.photos || []).map(function (p, i) {
          var off = drops.indexOf(i) >= 0;
          return '<div class="aep-tile' + (off ? ' off' : '') + '">' +
            '<img src="' + esc(p.src) + '" alt="' + esc(p.title || '') + '" loading="lazy">' +
            '<input class="f-input f-aep-note" id="f-aep-note-' + i + '" type="text" ' +
            'placeholder="这张照片的文字批注" value="' +
            esc((f.notes && f.notes['f-aep-note-' + i] != null) ? f.notes['f-aep-note-' + i] : (p.note || '')) + '">' +
            '<button class="mini-btn" type="button" data-act="album-photo-toggle" data-i="' + i + '">' +
            (off ? '撤销移除' : '移除') + '</button></div>';
        }).join('') + '</div></div>'
      : '';
    var preview = '<div id="file-preview" class="file-preview"></div>';
    return '<div class="studio-form glass"><h2>' + (ed ? '编辑相册' : '相册') + '</h2>' +
      editingBanner('相册', 'albums') +
      '<p class="f-hint">' + (ed
        ? '可以改相册标题与说明、移除已有照片，也可以继续往这个相册补充图片；改完点「保存修改」。'
        : '图片会压到最长边 1200px 再存进本机，发布时一起写进站点数据文件。') + '</p>' +
      albumField +
      '<span class="f-cell"><label class="f-label" for="f-photo-date">拍摄 / 发布日期</label>' +
      '<input class="f-input" id="f-photo-date" type="date" value="' + esc(edDate) + '"></span>' +
      '<label class="file-zone" for="f-files"><svg viewBox="0 0 100 100" aria-hidden="true"><use href="#puffy-star"/></svg>点击选择图片 · 可多选，选好自动压缩<input class="f-input f-file" id="f-files" type="file" accept="image/*" multiple></label>' +
      field('默认文字批注', 'f-photo-note', '新照片没逐张写批注时用这句', 'text', edNote) +
      preview + existing +
      '<div class="f-actions"><button class="primary-btn" type="button" data-act="save-photo">' +
      (ed ? '保存修改' : '保存到本机') + '</button></div></div>';
  }
  /* 编辑中的条目在表单顶部给一条提示与退出按钮，保存按钮同步改字；
     只认当前表单对应的类型，避免编辑文章时切到说说页出现错误提示 */
  function editingBanner(kindLabel, kind) {
    if (!state.editing || (kind && state.editing.kind !== kind)) return '';
    return '<div class="edit-banner"><b>正在编辑这条' + kindLabel + '</b>' +
      '<button class="mini-btn" type="button" data-act="cancel-edit">退出编辑</button></div>';
  }
  function formMoment() {
    return '<div class="studio-form glass"><h2>说说</h2>' + editingBanner('说说', 'moments') +
      area('这一刻想说什么', 'f-moment-text', '…', 5) +
      '<div class="f-row">' + field('心情', 'f-mood', '') + field('地点', 'f-place', '') + '</div>' +
      '<span class="f-cell"><label class="f-label" for="f-moment-date">发布日期</label>' +
      '<input class="f-input" id="f-moment-date" type="date" value="' + today() + '"></span>' +
      '<label class="file-zone" for="f-moment-img"><svg viewBox="0 0 100 100" aria-hidden="true"><use href="#puffy-star"/></svg>点击选择配图 · 可选<input class="f-input f-file" id="f-moment-img" type="file" accept="image/*"></label>' +
      '<div id="moment-img-preview" class="file-preview"></div>' +
      '<div class="f-actions"><button class="soft-btn" type="button" data-act="tidy">✦ 格式优化</button>' +
      '<button class="primary-btn" type="button" data-act="save-moment">' +
      (state.editing ? '保存修改' : '保存到本机') + '</button></div></div>';
  }
  function formChatter() {
    return '<div class="studio-form glass"><h2>杂谈</h2>' + editingBanner('杂谈', 'chatter') +
      field('标题', 'f-ch-title', '比文章短一点的标题') +
      field('摘要', 'f-ch-summary', '一句话') +
      '<span class="f-cell"><label class="f-label" for="f-ch-tags">标签</label>' +
      '<input class="f-input" id="f-ch-tags" type="text" placeholder="点下面的标签库选择，也可逗号分隔手写">' +
      '<div class="tag-history ch-tag-picker" id="ch-tag-picker"></div></span>' +
      field('心情', 'f-ch-mood', '') +
      '<span class="f-cell"><label class="f-label" for="f-ch-date">发布日期</label>' +
      '<input class="f-input" id="f-ch-date" type="date" value="' + today() + '"></span>' +
      area('正文', 'f-ch-body', '想到哪写到哪…', 10) +
      '<div class="f-actions"><button class="soft-btn" type="button" data-act="tidy">✦ 格式优化</button>' +
      '<button class="primary-btn" type="button" data-act="save-chatter">' +
      (state.editing ? '保存修改' : '保存到本机') + '</button></div></div>';
  }
  function formProject() {
    var editing = !!(state.editing && state.editing.kind === 'projects');
    return '<div class="studio-form glass"><h2>' + (editing ? '编辑这个项目' : '添加一个项目') + '</h2>' +
      editingBanner('项目', 'projects') +
      field('名称', 'f-pj-name', '项目名') + area('描述', 'f-pj-desc', '做了什么', 4) +
      '<div class="f-row">' +
        '<span class="f-cell"><label class="f-label" for="f-pj-tags">技术标签</label>' +
        '<input class="f-input" id="f-pj-tags" type="text" readonly ' +
        'placeholder="从下面的标签库点选">' +
        '<div class="tag-history pj-tag-picker" id="pj-tag-picker"></div></span>' +
        field('状态', 'f-pj-status', '') + '</div>' +
      field('链接', 'f-pj-link', '#/about 或 https://…') +
      '<span class="f-cell"><label class="f-label" for="f-pj-date">发布日期</label>' +
      '<input class="f-input" id="f-pj-date" type="date" value="' + esc(today()) + '"></span>' +
      '<div class="f-actions"><button class="primary-btn" type="button" data-act="save-project">' +
      (editing ? '保存修改' : '保存到本机') + '</button></div></div>';
  }
  function formFriend() {
    var editing = !!(state.editing && state.editing.kind === 'friends');
    return '<div class="studio-form glass"><h2>' + (editing ? '编辑这个友链' : '添加一个友链') + '</h2>' +
      editingBanner('友链', 'friends') +
      field('名称', 'f-fr-name', '站点名') + area('描述', 'f-fr-desc', '一句话介绍', 3) +
      '<div class="f-row">' + field('地址', 'f-fr-url', 'https://…') + field('首字母标记', 'f-fr-initial', 'GH') + '</div>' +
      '<div class="f-actions"><button class="primary-btn" type="button" data-act="save-friend">' +
      (editing ? '保存修改' : '保存到本机') + '</button></div></div>';
  }
  /* 名片设置：改的是首页名片的头像与名字下面的签名。
     头像可上传（压到 320px 后转 data URL）或直接填图片地址；
     保存后立刻覆盖共享的 DATA.site，首页与导航头像即时换新。 */
  /* 关于页：编辑「关于」页面名片与正文的每一部分。
     intro 支持 Markdown（空行分段）；底部入口逐条增删。 */
  function formAbout() {
    var s = DATA.site || {};
    var social = Object.prototype.toString.call(s.social) === '[object Array]' ? s.social : [];
    var rows = social.map(function (so, i) {
      return '<div class="f-row about-so-row">' +
        field('名称', 'f-so-name-' + i, 'GitHub') +
        field('链接', 'f-so-url-' + i, 'https://… 或 #/about') +
        field('副标题', 'f-so-note-' + i, '一句话说明') +
        '<button class="soft-btn so-del" type="button" data-act="about-so-del" data-i="' + i +
        '" aria-label="删除这条入口">删除</button></div>';
    }).join('');
    return '<div class="studio-form glass"><h2>关于</h2>' +
      '<p class="f-hint">这里逐项编辑「关于」页面的内容：名片文字、简介正文（支持 Markdown 扩展语法）' +
      '与底部入口。保存后立即更新页面，并自动同步到网站与静态镜像。</p>' +
      area('签名（关于页名字下面的那行文字）', 'f-about-tagline', '记录一些想法，和把它们弄明白的过程。', 2) +
      area('简介正文（Markdown，空行分段）', 'f-about-intro',
        '喜欢把事情拆开看清楚，再慢慢写下来。', 8) +
      field('技能标签（用逗号分隔）', 'f-about-skills', '算法, Python, 折腾') +
      '<h3 class="f-sub">底部入口（每条：名称 + 链接 + 副标题）</h3>' +
      (rows || '<p class="f-hint">还没有入口，点下面添加。</p>') +
      '<div class="f-actions"><button class="soft-btn" type="button" data-act="about-so-add">添加一条入口</button>' +
      '<button class="primary-btn" type="button" data-act="save-about">保存关于页</button>' +
      '<button class="soft-btn" type="button" data-act="about-reset">恢复线上版本</button></div></div>';
  }
  function formSite() {
    var s = DATA.site || {};
    return '<div class="studio-form glass"><h2>名片</h2>' +
      '<p class="f-hint">这里改的是首页上方名片的头像，以及名字下面的那行签名。' +
      '先保存在这台设备，开启自动同步后会立即写进网站，对所有访客生效。</p>' +
      '<div class="site-avatar-row">' +
        '<div class="site-avatar-box">' +
          '<img id="site-avatar-preview" src="' + esc(s.avatar || 'assets/avatar.jpg') +
          '" alt="当前名片头像"></div>' +
        '<label class="file-zone" for="f-site-avatar-file">' +
          '<svg viewBox="0 0 100 100" aria-hidden="true"><use href="#puffy-star"/></svg>' +
          '点击更换头像 · 自动压到 320px' +
          '<input class="f-input f-file" id="f-site-avatar-file" type="file" accept="image/*"></label>' +
      '</div>' +
      field('头像地址（也可以直接粘贴图片 URL）', 'f-site-avatar', 'assets/avatar.jpg') +
      area('签名（首页名片名字下面的文字）', 'f-site-bio', '写一句想放在这里的话…', 3) +
      '<div class="f-actions"><button class="primary-btn" type="button" data-act="save-site">保存名片</button>' +
      '<button class="soft-btn" type="button" data-act="site-reset">恢复当前线上头像与签名</button>' +
      '<button class="soft-btn" type="button" data-act="clear-home-views">清空首页浏览量</button></div></div>';
  }
  /* 内容管理：列出全部内容（线上数据 + 本机 + posts.js 基础文章），
     文章 / 说说 / 杂谈可载回表单重编辑，全部条目可删除；
     已发布内容的删除要再次「发布上线」才对访客生效。 */
  function allPosts() {
    /* DATA.posts（站点数据层）优先覆盖 posts.js 同 slug 条目；
       最后按 deleted.posts 过滤：本机墓碑（readDead）与线上文件自带的
       墓碑（BUILTIN_DEAD）都已由 mergeLocal 汇总进 DATA.deleted.posts，
       这里不过滤的话，被删除的 posts.js 基础文章会在内容管理里反复复活。 */
    var out = (window.POSTS || []).slice();
    /* 版本日志文章（build 从 博客版本日志.md 生成）同样进管理列表，可编辑可删除；
       DATA.posts 里站长改过的同名条目会在下面的合并中覆盖生成版 */
    if (window.CHANGELOG_POST && window.CHANGELOG_POST.slug) {
      var cp = window.CHANGELOG_POST, hitCp = false;
      for (var ci = 0; ci < out.length; ci++) {
        if (out[ci].slug === cp.slug) { out[ci] = cp; hitCp = true; break; }
      }
      if (!hitCp) out.push(cp);
    }
    (DATA.posts || []).forEach(function (p) {
      var hit = false;
      for (var i = 0; i < out.length; i++) {
        if (out[i].slug === p.slug) { out[i] = p; hit = true; break; }
      }
      if (!hit) out.push(p);
    });
    var dead = (DATA.deleted && DATA.deleted.posts) || [];
    if (dead.length) out = out.filter(function (p) { return dead.indexOf(p.slug) < 0; });
    return out;
  }
  function findItem(kind, id) {
    if (kind === 'posts') return allPosts().filter(function (x) { return x.slug === id; })[0] || null;
    return (DATA[kind] || []).filter(function (x) { return keyOf(x, kind) === id; })[0] || null;
  }
  /* 内容管理检索：关键词匹配标题 / 正文 / 标签 / ID，时间按内容所属月份，标签按标签库。
     只切换行的 display，不重绘表单，输入焦点与已展开的编辑状态都不会丢。 */
  function manageHay(x, k, name, id, label) {
    var parts = [name, id, k, label, x.title, x.name, x.text, x.summary, x.desc,
      (x.tags || []).join(' '), x.status, x.mood, x.place, x.link, x.url,
      x.markdown, x.body];
    return String(parts.filter(Boolean).join(' '))
      .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 4000).toLowerCase();
  }
  function applyManageFilter() {
    var qEl = document.getElementById('f-manage-q');
    var tEl = document.getElementById('f-manage-time');
    var gEl = document.getElementById('f-manage-tag');
    if (!qEl && !tEl && !gEl) return 0;
    var q = (qEl ? String(qEl.value || '') : state.manage.q).trim().toLowerCase();
    var tm = tEl ? String(tEl.value || '') : state.manage.time;
    var tg = gEl ? String(gEl.value || '') : state.manage.tag;
    state.manage = { q: q, time: tm, tag: tg };
    var rows = document.querySelectorAll ? document.querySelectorAll('.manage-list .manage-row') : [];
    var shown = 0;
    Array.prototype.forEach.call(rows, function (row) {
      var hay = String(row.getAttribute('data-q') || '');
      var date = String(row.getAttribute('data-date') || '');
      var tags = String(row.getAttribute('data-tags') || '').split(',');
      var hit = (!q || hay.indexOf(q) >= 0) && (!tm || date.slice(0, 7) === tm) &&
        (!tg || tags.indexOf(tg) >= 0);
      if (row.style) row.style.display = hit ? '' : 'none';
      if (hit) shown++;
    });
    var info = document.getElementById('manage-filter-info');
    if (info) info.textContent = '筛选结果：' + shown + ' / ' + rows.length + ' 条';
    return shown;
  }
  function formManage() {
    var local = readLocal();
    var labels = { posts: '文章', moments: '说说', chatter: '杂谈', albums: '相册', projects: '项目', friends: '友链' };
    var rows = [], months = {};
    KINDS.forEach(function (k) {
      var list = k === 'posts' ? allPosts() : (DATA[k] || []);
      list.forEach(function (x) {
        var id = keyOf(x, k);
        var name = k === 'posts' ? x.title : (x.title || x.name || (x.text || '').slice(0, 22));
        var src = local[k].some(function (y) { return keyOf(y, k) === id; }) ? '本机'
          : (window.POSTS || []).some(function (p) { return p.slug === id; }) ? '基础' : '线上';
        var date = String(x.date || '');
        if (/^\d{4}-\d{2}/.test(date)) months[date.slice(0, 7)] = 1;
        rows.push('<div class="manage-row" data-q="' + esc(manageHay(x, k, name, id, labels[k])) +
          '" data-date="' + esc(date) + '" data-tags="' + esc((x.tags || []).join(',')) +
          '" data-kind="' + k + '"><span class="mr-kind">' + labels[k] + '</span>' +
          '<b>' + esc(name || '(未命名)') + '</b><span class="mr-src">' + src + '</span>' +
          '<span class="mr-id">' + esc(id) + '</span>' +
          '<button class="mini-btn" type="button" data-edit="' + esc(k + '::' + id) + '">编辑</button>' +
          '<button class="mini-btn" type="button" data-del="' + esc(k + '::' + id) + '">删除</button></div>');
      });
    });
    var monthList = Object.keys(months).sort().reverse();
    var size = 0;
    try { size = (ls(LOCAL_KEY) || '').length; } catch (e) {}
    return '<div class="studio-form glass"><h2>内容</h2>' +
      '<p class="f-hint">文章、说说、杂谈、相册、项目、友链都能载回对应表单重新编辑，也都能删除；' +
      '相册可改名、补充图片或移除单张照片。改动先保存在本机，开启自动同步后立即写进网站，' +
      '访客看到的就是最新状态；已发布内容删除后可在仓库提交历史找回。</p>' +
      '<div class="manage-filter">' +
        '<span class="f-cell"><label class="f-label" for="f-manage-q">搜索内容</label>' +
        '<input class="f-input" id="f-manage-q" type="search" placeholder="标题、正文、标签或 ID…" value="' +
        esc(state.manage.q) + '"></span>' +
        '<span class="f-cell"><label class="f-label" for="f-manage-time">时间</label>' +
        '<select class="f-input" id="f-manage-time"><option value="">全部时间</option>' +
        monthList.map(function (m) {
          return '<option value="' + m + '"' + (state.manage.time === m ? ' selected' : '') + '>' +
            m.slice(0, 4) + ' 年 ' + Number(m.slice(5, 7)) + ' 月</option>';
        }).join('') + '</select></span>' +
        '<span class="f-cell"><label class="f-label" for="f-manage-tag">标签</label>' +
        '<select class="f-input" id="f-manage-tag"><option value="">全部标签</option>' +
        tagLibChoices().map(function (t) {
          return '<option value="' + esc(t) + '"' + (state.manage.tag === t ? ' selected' : '') +
            '>#' + esc(t) + '</option>';
        }).join('') + '</select></span>' +
      '</div>' +
      '<p class="f-hint" id="manage-filter-info">筛选结果：' + rows.length + ' / ' + rows.length + ' 条</p>' +
      '<div class="manage-list">' + (rows.length ? rows.join('') : '<p class="page-note">还没有任何内容。</p>') + '</div>' +
      '<p class="f-hint">本机占用约 ' + (size / 1024).toFixed(0) + ' KB。发布成功后可清空本机副本与草稿，避免浏览器存储被图片占满。</p>' +
      '<div class="f-actions"><button class="soft-btn" type="button" data-act="clear-local">清空本机内容与草稿</button></div></div>';
  }
  /* 标签管理：增删标签库、拖拽调整顺序；A / B 是首页分区标签，恒排在最后不可删 */
  /* 标签检索：输入关键词即时筛掉不匹配的行；只影响这一屏的显示，
     标签库本身与顺序不动，清空输入就全部回来 */
  function applyTaglibFilter() {
    var q = String(state.tagQ || '').trim().toLowerCase();
    var box = document.querySelector('.taglib-list');
    if (!box) return;
    var rows = box.querySelectorAll('.taglib-row'), shown = 0;
    for (var i = 0; i < rows.length; i++) {
      var nm = rows[i].querySelector('.taglib-name');
      var txt = (nm ? nm.textContent : '').replace(/^#/, '').toLowerCase();
      var hit = !q || txt.indexOf(q) >= 0;
      rows[i].hidden = !hit;
      if (hit) shown++;
    }
    var none = document.getElementById('taglib-q-none');
    if (none) none.hidden = !q || shown > 0;
  }
  function formTagLib() {
    var list = tagLib();
    return '<div class="studio-form glass"><h2>标签</h2>' +
      '<p class="f-hint">标签库里的标签按顺序显示在文章、标签页、筛选条与写作表单里；' +
      '写文章和写杂谈时可直接点选。按住一行拖动即可调整顺序。⭐ 是置顶标签（固定在最前，' +
      '带它的内容排在其它内容前面），A / B 两个分区标签恒排在最后；写文章时选 A 只进首页上半栏、' +
      '选 B 只进下半栏，都不选则只在「文章」页展示。</p>' +
      '<span class="f-cell taglib-q"><label class="f-label" for="f-taglib-q">搜索标签</label>' +
      '<input class="f-input" id="f-taglib-q" type="search" placeholder="输入关键词，快速筛选下面的标签" ' +
      'value="' + esc(state.tagQ || '') + '"></span>' +
      '<div class="taglib-list">' + (list.length ? list.map(function (t, i) {
        var fixed = t === '⭐' || t === 'A' || t === 'B';
        var fixNote = t === '⭐' ? '置顶标签 · 固定在最前'
          : (t === 'A' || t === 'B') ? '分区标签 · 固定在最后' : '';
        return '<div class="taglib-row' + (fixed ? ' is-fixed' : '') + '" data-taglib-row="' + i + '"' +
          (fixed ? '' : ' draggable="true"') + '>' +
          '<span class="taglib-grip" aria-hidden="true">⠿</span>' +
          '<span class="taglib-name">#' + esc(t) + '</span>' +
          (fixed ? '<span class="taglib-fixed">' + fixNote + '</span>' : '') +
          (fixed ? '' : '<button class="mini-btn" type="button" data-act="taglib-del" data-i="' + i +
            '">删除</button>') + '</div>';
      }).join('') : '<p class="page-note">标签库还是空的，先添加一个。</p>') + '</div>' +
      '<p class="page-note" id="taglib-q-none" hidden>没有匹配的标签。</p>' +
      '<span class="f-cell"><label class="f-label" for="f-taglib-new">新增标签</label>' +
      '<input class="f-input" id="f-taglib-new" type="text" placeholder="输入标签名，点下面添加" ' +
      'value="' + esc(state.tagDraft) + '"></span>' +
      '<div class="f-actions"><button class="primary-btn" type="button" data-act="taglib-add">添加标签</button></div></div>';
  }
  /* 工坊设置：格式优化方式（紧凑默认 / 舒展）与代码块缩进长度（默认 4）。
     都只保存在本机浏览器；游客体验模式下同样可以改，但不影响线上任何内容。 */
  var TIDY_KEY = 'zb-studio-tidy-mode';
  var INDENT_KEY = 'zb-studio-indent';
  function readTidyMode() { return ls(TIDY_KEY) === 'loose' ? 'loose' : 'compact'; }
  function readIndent() {
    var n = parseInt(ls(INDENT_KEY), 10);
    return (n === 2 || n === 4 || n === 8) ? n : 4;
  }
  function formSettings() {
    var mode = readTidyMode(), ind = readIndent();
    function radio(name, v, cur, label, desc) {
      return '<label class="opt-item"><input type="radio" name="' + name +
        '" value="' + v + '"' + (cur === v ? ' checked' : '') + ' data-studio-set="' + name + '">' +
        '<span><b>' + esc(label) + '</b>' + (desc ? '<i>' + esc(desc) + '</i>' : '') + '</span></label>';
    }
    return '<div class="studio-form glass"><h2>设置</h2>' +
      '<p class="f-hint">工坊的编辑偏好，只保存在本机浏览器；换设备需要重新设置。</p>' +
      '<div class="settings-block"><h3>格式优化方式</h3>' +
      '<div class="opt-group" role="radiogroup" aria-label="格式优化方式">' +
      radio('zb-tidy', 'compact', mode, '紧凑', '在保证预览效果不变的前提下去除所有能去除的换行') +
      radio('zb-tidy', 'loose', mode, '舒展', '不同内容之间留一个空行，便于阅读和编辑文本') +
      '</div>' +
      '<p class="f-hint">点击编辑器上方的「格式优化」按钮时，会按这里选择的方式整理正文。</p></div>' +
      '<div class="settings-block"><h3>代码块缩进长度</h3>' +
      '<div class="opt-group" role="radiogroup" aria-label="代码块缩进长度">' +
      [2, 4, 8].map(function (n) {
        return radio('zb-indent', String(n), String(ind), n + ' 空格',
          n === 4 ? '默认' : '');
      }).join('') +
      '</div>' +
      '<p class="f-hint">粘贴代码时自动识别原来的缩进层级并换算成这里选择的长度；点击「格式优化」也会把代码块缩进统一成该长度。格式优化还会按上面的方式整理公式两侧的空格。</p></div>' +
      '</div>';
  }
  /* 宠物（花信）：昵称 / 聊天接口 / SKILL 追加规范。
     全部走 window.ZB_NEKO_CFG（app.js 暴露），落本机 localStorage，
     绝不写进 site-data.js；所以这些设置不会随网站发布给任何访客。 */
  function petCfg() {
    var api = window.ZB_NEKO_CFG;
    return (api && api.get) ? api.get() : { name: '花信', api: '', skill: '' };
  }
  function petNote(kind, v) {
    var api = window.ZB_NEKO_CFG;
    if (!api) return '';
    return kind === 'api' ? api.apiNote(v) : api.skillNote(v);
  }
  function formPet() {
    var c = petCfg(), has = !!(c.skill && c.skill.trim());
    var def = (window.ZB_NEKO_CFG && window.ZB_NEKO_CFG.nameDefault) || '花信';
    return '<div class="studio-form glass"><h2>宠物</h2>' +
      '<p class="f-hint">右下角的站宠「' + esc(c.name || def) + '」。昵称、聊天接口与 SKILL 规范都只保存在这台设备的浏览器里，' +
      '<b>不会写进 site-data.js，也不会出现在任何访客的页面上</b>；设置页只留一个「显示小猫」开关。</p>' +
      '<div class="settings-block"><h3>宠物昵称</h3>' +
      '<p class="f-hint">聊天提示、气泡称呼与无障碍文案都会跟着改；留空恢复默认「' + esc(def) + '」。</p>' +
      '<input class="f-input" id="f-pet-name" data-pet-name type="text" maxlength="24" ' +
      'placeholder="' + esc(def) + '" value="' + esc(c.name || '') + '" autocomplete="off">' +
      '<p class="f-hint" id="pet-name-note">当前昵称：<b>' + esc(c.name || def) + '</b></p></div>' +
      '<div class="settings-block"><h3>聊天接口</h3>' +
      '<p class="f-hint">留空即使用站内预置的智谱线路，所有访客开箱就能聊天，页面不会显示密钥。' +
      '要换成自己的 OpenAI 兼容接口，按 <code>接口地址|密钥|模型名</code> 填写（模型可省略，默认 gpt-4o-mini）；' +
      '请求由浏览器直发该接口，接口必须允许跨域。密钥只存这台设备的 localStorage，不进 site-data.js。' +
      '若之后部署了自己的中转代理（如 Cloudflare Worker），可只填地址、密钥留空。</p>' +
      '<input class="f-input" id="f-pet-api" data-pet-api type="text" ' +
      'placeholder="留空 = 站内预置线路；自填请按上方格式填写，密钥不会回显在页面上" ' +
      'value="' + esc(c.api || '') + '" autocomplete="off" spellcheck="false">' +
      '<p class="f-hint" id="pet-api-note">' + esc(petNote('api', c.api)) + '</p></div>' +
      '<div class="settings-block"><h3>宠物 SKILL</h3>' +
      '<p class="f-hint">站内已内置由 <code>花信-SKILL.md</code> 生成的功能与性格规范；这里上传的是「站长追加规范」，' +
      '会接在内置规范之后，冲突时以它为准（.txt / .md，128KB 以内）。</p>' +
      '<div class="pet-skill-row">' +
      '<label class="file-zone"><input class="f-file" id="f-pet-skill" data-pet-skill type="file" ' +
      'accept=".txt,.md,.markdown,text/plain,text/markdown"><span>选择 SKILL 文件上传</span></label>' +
      '<button class="soft-btn" type="button" data-act="pet-skill-clear"' +
      (has ? '' : ' hidden') + '>清空追加规范</button>' +
      '<p class="f-hint pet-skill-note" id="pet-skill-note">' + esc(petNote('skill', c.skill)) + '</p>' +
      '</div>' +
      '</div>' +
      '</div>';
  }
  function formPublish() {
    var auto = autoEnabled(), has = !!syncToken();
    return '<div class="studio-form glass"><h2>发布上线 / 自动同步</h2>' +
      '<p class="f-hint">静态博客没有服务器，「让所有访客看到」必须把数据文件写回 GitHub 仓库。' +
      '<b>开启自动同步后，文章、项目、照片、说说、友链、杂谈与名片的每次新增、修改、删除都会自动写进网站</b>，' +
      '其它设备刷新 https://zxy-blog.top 即可看到最新状态。</p>' +
      '<p class="f-hint" id="sync-state">' + esc(sync.status ||
        (has ? (auto ? '自动同步已开启：本机改动会自动写进网站。' : '自动同步已关闭：改动只保存在这台设备。')
             : '尚未配置发布凭证：改动只保存在这台设备。')) + '</p>' +
      '<h3>办法一 · 一次配置，之后全自动（推荐）</h3>' +
      '<div class="f-actions"><a class="soft-btn token-new" href="' + TOKEN_NEW_URL.replace(/&/g, '&amp;') +
      '" target="_blank" rel="noopener noreferrer">① 点这里直接生成 GitHub 令牌（已填好权限）</a></div>' +
      '<p class="f-hint">不用去 GitHub 找 Settings，链接直达创建页。打开后在 <b>Repository access</b> 选 ' +
      '「Only select repositories」并勾选 <code>ZXY-cc/zxy-cc.github.io</code>，拉到底点 <b>Generate token</b>；' +
      '复制 <code>github_pat_…</code> 粘到下方。若提示不允许永不过期，把 Expiration 改成 90 天即可。' +
      '令牌只存在这台设备、只发往 api.github.com，不会写进导出文件。</p>' +
      field('GitHub 细粒度令牌', 'f-pat', 'github_pat_…', 'password') +
      '<label class="f-check"><input type="checkbox" id="f-autosync"' + (auto ? ' checked' : '') +
      '> 自动同步每次改动到网站</label>' +
      '<label class="f-check"><input type="checkbox" id="f-remember"' + (has ? ' checked' : '') +
      '> 在这台设备记住令牌（自动同步必需）</label>' +
      '<div class="f-actions"><button class="primary-btn" type="button" data-act="publish">保存设置并发布当前内容</button>' +
      '<button class="soft-btn" type="button" data-act="sync-now">立即同步当前内容</button>' +
      '<button class="soft-btn" type="button" data-act="sync-off">关闭自动同步并清除令牌</button></div>' +
      '<h3>办法二 · 导出文件交给助手</h3>' +
      '<p class="f-hint">不想在浏览器里放令牌时，下载 <code>site-data.js</code> 发给我，我用仓库部署密钥推送。</p>' +
      '<div class="f-actions"><button class="soft-btn" type="button" data-act="export-js">下载 site-data.js</button>' +
      '<button class="soft-btn" type="button" data-act="export-json">下载备份 JSON</button></div>' +
      '<p class="f-hint">提交后 GitHub Pages 通常 1 分钟内完成构建；站点数据地址每 10 秒轮换，访客不会读到旧缓存。</p></div>';
  }
  function formHtml() {
    /* 宠物页只给站长：游客连菜单项都看不到，这里再兜一层，防止手改 state.tab 翻出来 */
    var tab = (state.tab === 'pet' && !isOwner()) ? 'post' : state.tab;
    return {
      post: formPost, photo: formPhoto, moment: formMoment, chatter: formChatter,
      project: formProject, friend: formFriend, site: formSite, about: formAbout,
      manage: formManage, taglib: formTagLib, publish: formPublish,
      settings: formSettings, pet: formPet
    }[tab]();
  }

  /* ---------- 图片压缩 ---------- */
  function compress(file, done, maxSide, quality) {
    try {
      var reader = new FileReader();
      reader.onload = function (ev) {
        var img = new Image();
        img.onload = function () {
          var max = maxSide || 1200, w = img.width, h = img.height;
          var s = Math.min(1, max / Math.max(w, h));
          var c = document.createElement('canvas');
          c.width = Math.round(w * s); c.height = Math.round(h * s);
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          done(c.toDataURL('image/jpeg', quality || .82));
        };
        img.onerror = function () { done(''); };
        img.src = ev.target.result;
      };
      reader.onerror = function () { done(''); };
      reader.readAsDataURL(file);
    } catch (e) { done(''); }
  }

  /* ---------- 保存动作 ---------- */
  /* 保存时同时留下 Markdown / LaTeX 原文与渲染后的 HTML：
     原文供再次编辑，HTML 供前台与静态阅读版直接显示；时间统一只留日期。 */
  function savePost(asDraft) {
    var d = syncFromForm();
    if (!d.title) return say('请先写标题。', 'warn');
    if (!d.markdown) return say('正文还是空的。', 'warn');
    writeDraft(true);
    if (asDraft) return say('草稿已保存到本机，下次打开工坊会继续这一篇。');
    var editing = (state.editing && state.editing.kind === 'posts') ? state.editing : null;
    var item = {
      /* 重编辑保留原来的 slug；日期一律以表单为准（编辑载入时默认当日，可随时改） */
      slug: editing ? editing.id : (d.slug || uid('p')), title: d.title,
      date: d.date || today(),
      tags: d.tags.slice(), cover: d.cover || '',
      summary: d.summary || clipSummary(window.ZBMD ? window.ZBMD.plain(d.markdown) : '', 200) || d.title,
      markdown: d.markdown, body: mdRender(d.markdown),
      format: 'markdown', status: 'published'
    };
    if (!upsert('posts', item)) return say('本机存储空间不足，请先到「发布上线」导出并清理。', 'warn');
    if (editing) {
      /* 编辑已有文章：按钮是「保存修改」，存完留在写作台，不跳首页也不清空本机内容 */
      state.editing = null;
      state.draft = blankDraft();
      delLs(DRAFT_KEY);
      render(document.getElementById('app'));
      say('文章已保存修改，并已自动同步到网站。');
      return;
    }
    d.slug = item.slug; d.status = 'published';
    writeDraft(true);
    /* 正式发布即离开写作台：草稿清空、整页回首页（自动同步会先把改动写回仓库） */
    homeSoon(false, '文章已发布 · 正在回到首页…');
  }
  function saveMoment() {
    var text = val('f-moment-text');
    if (!text) return say('说点什么再保存吧。', 'warn');
    var src = state.momentImg || '';
    var old = (state.editing && state.editing.kind === 'moments')
      ? findItem('moments', state.editing.id) : null;
    var item = {
      id: old ? old.id : uid('m'), date: val('f-moment-date') || (old ? old.date : today()), text: text,
      mood: val('f-mood'), place: val('f-place'),
      /* 重编辑保留原有配图；选了新图才整组替换 */
      images: (old && old.images && old.images.length && !src) ? old.images.slice() : (src ? [src] : []),
      likes: old ? (old.likes || 0) : 0
    };
    if (!upsert('moments', item)) return say('本机存储空间不足，请先发布并清理。', 'warn');
    state.momentImg = '';
    state.editing = null;
    reloadSoon(old ? '说说已更新' : '说说已保存');
  }
  function saveChatter() {
    var title = val('f-ch-title'), body = val('f-ch-body');
    if (!title || !body) return say('标题和正文都要填。', 'warn');
    var old = (state.editing && state.editing.kind === 'chatter')
      ? findItem('chatter', state.editing.id) : null;
    var item = {
      id: old ? old.id : uid('c'), date: val('f-ch-date') || (old ? old.date : today()), title: title,
      summary: val('f-ch-summary') || clipSummary(title, 24), tags: splitTags(val('f-ch-tags')),
      mood: val('f-ch-mood'),
      markdown: body, body: htmlOfBody(body), format: 'markdown'
    };
    if (!upsert('chatter', item)) return say('本机存储空间不足，请先发布并清理。', 'warn');
    state.editing = null;
    reloadSoon(old ? '杂谈已更新' : '杂谈已保存');
  }
  function saveProject() {
    var name = val('f-pj-name');
    if (!name) return say('项目名不能为空。', 'warn');
    /* 重编辑保留原 id；日期以表单为准（编辑载入时默认当日，可随时改） */
    var old = (state.editing && state.editing.kind === 'projects')
      ? findItem('projects', state.editing.id) : null;
    var item = {
      id: old ? old.id : uid('pj'), name: name, desc: val('f-pj-desc'), tags: splitTags(val('f-pj-tags')),
      status: val('f-pj-status'), date: val('f-pj-date') || (old ? old.date : today()), link: val('f-pj-link')
    };
    if (!upsert('projects', item)) return say('保存失败。', 'warn');
    state.editing = null;
    reloadSoon(old ? '项目已更新' : '项目已保存');
  }
  function saveFriend() {
    var name = val('f-fr-name'), url = val('f-fr-url');
    if (!name || !url) return say('名称和地址都要填。', 'warn');
    /* 重编辑保留原 id，避免变成一条新友链 */
    var old = (state.editing && state.editing.kind === 'friends')
      ? findItem('friends', state.editing.id) : null;
    var item = {
      name: name, desc: val('f-fr-desc'), url: url,
      status: old ? (old.status || 'Online') : 'Online',
      initial: val('f-fr-initial') || name.slice(0, 2)
    };
    item.id = old ? old.id : uid('fr');
    if (!upsert('friends', item)) return say('保存失败。', 'warn');
    state.editing = null;
    reloadSoon(old ? '友链已更新' : '友链已保存');
  }
  /* 前台与工坊共享同一个 DATA.site 对象，改完通知页面把导航头像一起换掉 */
  function notifySite() {
    try { document.dispatchEvent(new CustomEvent('zb:site-change')); } catch (e) {}
  }
  /* DATA.site 的本机覆盖层：名片与关于页共用一份，发布后随站点数据文件落库 */
  function persistSiteLocal() {
    if (!DATA.site || typeof DATA.site !== 'object') return false;
    return setLs(SITE_KEY, JSON.stringify({
      avatar: DATA.site.avatar, bio: DATA.site.bio,
      tagline: DATA.site.tagline, intro: DATA.site.intro,
      skills: DATA.site.skills, social: DATA.site.social,
      homeViewsVer: DATA.site.homeViewsVer
    }));
  }
  /* 把关于页表单当前值写回 DATA.site（不落盘不通知，供增删入口行前暂存） */
  function collectAbout() {
    var s = DATA.site;
    if (!s || typeof s !== 'object') return;
    var tagEl = document.getElementById('f-about-tagline');
    var intEl = document.getElementById('f-about-intro');
    var skEl = document.getElementById('f-about-skills');
    if (tagEl) s.tagline = String(tagEl.value || '').replace(/\s+$/, '');
    if (intEl) s.intro = String(intEl.value || '').replace(/\s+$/, '');
    if (skEl) s.skills = splitTags(skEl.value);
    var social = [], i = 0;
    while (document.getElementById('f-so-name-' + i)) {
      var name = val('f-so-name-' + i);
      var url = val('f-so-url-' + i);
      if (name || url) {
        var old = (s.social || [])[i] || {};
        var item = { name: name, url: url, note: val('f-so-note-' + i) };
        if (old.icon) item.icon = old.icon;
        if (old.accent) item.accent = true;
        social.push(item);
      }
      i++;
    }
    s.social = social;
  }
  function saveAbout() {
    collectAbout();
    if (!persistSiteLocal()) return say('本机存储空间不足，保存失败。', 'warn');
    notifySite();
    queueSync();
    say('关于页已保存：页面立即更新，并已自动同步到网站。');
  }
  function resetAbout() {
    ['tagline', 'intro', 'skills', 'social'].forEach(function (k) {
      DATA.site[k] = JSON.parse(JSON.stringify(RAW_SITE[k] !== undefined ? RAW_SITE[k] : (k === 'social' ? [] : '')));
    });
    persistSiteLocal();
    notifySite();
    queueSync();
    render(document.getElementById('app'));
    say('已恢复站点数据文件里的关于页内容，并已自动同步到网站。');
  }
  function saveSite() {
    var avatar = val('f-site-avatar') || RAW_SITE.avatar || 'assets/avatar.jpg';
    var bioEl = document.getElementById('f-site-bio');
    var bio = bioEl ? String(bioEl.value || '') : '';
    if (!DATA.site || typeof DATA.site !== 'object') DATA.site = {};
    DATA.site.avatar = avatar;
    DATA.site.bio = bio;
    if (!persistSiteLocal()) {
      return say('本机存储空间不足，换一张小一点的头像再试。', 'warn');
    }
    notifySite();
    queueSync();
    say('名片已保存：首页头像与签名立即更新，并已自动同步到网站。');
  }
  function resetSite() {
    delLs(SITE_KEY);
    DATA.site.avatar = RAW_SITE.avatar || 'assets/avatar.jpg';
    DATA.site.bio = RAW_SITE.bio || '';
    notifySite();
    setText('f-site-avatar', DATA.site.avatar);
    setText('f-site-bio', DATA.site.bio);
    var img = document.getElementById('site-avatar-preview');
    if (img) img.src = DATA.site.avatar;
    queueSync();
    say('已恢复站点数据文件里的头像与签名，并已自动同步到网站。');
  }
  /* 清空首页浏览量：Abacus 匿名键没有服务端清零入口，改用键位版本轮换——
     homeViewsVer 加一后，访客端改读 site-home-vN 新键，旧计数自然不再出现，
     并随站点数据自动同步，对所有设备的访客生效。 */
  function clearHomeViews() {
    if (!DATA.site || typeof DATA.site !== 'object') DATA.site = {};
    if (!window.confirm('确定清空首页浏览量吗？所有访客名片上的浏览数都会从零重新统计。')) return;
    DATA.site.homeViewsVer = (Number(DATA.site.homeViewsVer) || 1) + 1;
    persistSiteLocal();
    queueSync();
    notifySite();
    say('首页浏览量已清零：浏览键已轮换到新版本，自动同步落地后对所有访客生效。');
  }
  function savePhoto() {
    var ed = (state.editing && state.editing.kind === 'albums') ? findItem('albums', state.editing.id) : null;
    var pdate = val('f-photo-date') || today();
    var note = val('f-photo-note');
    var formNotes = (state.editing && state.editing.form && state.editing.form.notes) || {};
    var album = null, i;
    if (ed) {
      /* 重编辑：保留原 id 与相册创建日期，按标记移除旧照片，再补上新选的图片 */
      album = JSON.parse(JSON.stringify(ed));
      var at = val('f-album-title'), ad = val('f-album-desc');
      if (at) album.title = at;
      if (ad) album.desc = ad;
      var drops = (state.editing && state.editing.drop) || [];
      album.photos = (album.photos || []).filter(function (p, idx) { return drops.indexOf(idx) < 0; });
      /* 已存在照片的批注按原行号逐一写回，留空则保留原批注 */
      (ed.photos || []).forEach(function (p, idx) {
        var key = 'f-aep-note-' + idx;
        if (drops.indexOf(idx) >= 0 || !Object.prototype.hasOwnProperty.call(formNotes, key)) return;
        var k = 0;
        for (var j = 0; j < idx; j++) if (drops.indexOf(j) < 0) k++;
        if (album.photos[k]) album.photos[k].note = String(formNotes[key] || '').trim() || album.photos[k].note;
      });
      if (!album.photos.length && !state.files.length) {
        return say('相册至少要留一张照片；要删整个相册请到「内容管理」。', 'warn');
      }
    } else {
      if (!state.files.length) return say('还没有选图片。', 'warn');
      var sel = val('f-album');
      var albums = DATA.albums || [];
      if (sel && sel !== '__new__') {
        for (i = 0; i < albums.length; i++) if (albums[i].id === sel) album = albums[i];
      }
      if (!album) {
        var t = val('f-album-title');
        if (!t) return say('新建相册要写个标题。', 'warn');
        album = { id: uid('a'), title: t, date: pdate, desc: val('f-album-desc') || t, cover: '', photos: [] };
      } else {
        album = JSON.parse(JSON.stringify(album));
      }
    }
    var fi = 0;
    state.files.forEach(function (src) {
      /* 新照片不再自动生成「相册名 · 序号」标题：标题留空，展示层只显示文字批注 */
      var cap = state.fileNotes[fi] || note || '';
      fi++;
      album.photos.push({
        src: src, title: note || '', note: cap, date: pdate
      });
    });
    album.cover = album.photos.length ? album.photos[0].src : '';
    if (!upsert('albums', album)) return say('图片太大，本机存不下；请先发布已保存的内容并清理。', 'warn');
    state.files = [];
    state.fileNotes = [];
    state.editing = null;
    reloadSoon((ed ? '相册已更新' : '已加入新照片') + '，现在共 ' + album.photos.length + ' 张照片');
  }

  /* ---------- 发布上线 / 自动同步 ----------
     每次新增、修改、删除内容后，把整份站点数据写回仓库的 assets/site-data.js，
     其它设备刷新就能看到最新状态。写权限仍由 GitHub 细粒度令牌决定；
     改动始终先落本机，网络失败保留本机内容并自动重试，不会丢数据。 */
  function b64utf8(str) {
    return btoa(unescape(encodeURIComponent(str)));
  }
  /* ---------- 照片出库 ----------
     data URI 的图片（相册 / 说说 / 头像 / 封面）不进数据文件：同步前先把它们
     按内容哈希上传成仓库真实文件 assets/photos/p-<hash>.<ext>，DATA 原地换成
     /assets/photos/... URL。同一张图哈希相同 → 文件名相同 → 已存在且内容一致就
     跳过上传，天然去重、重试幂等；数据文件从 MB 级回到 KB 级，访客首屏不再拉大 JSON。 */
  function walkImages(node, fn) {
    if (typeof node === 'string') {
      if (/^data:image\/[a-z0-9.+-]+;base64,/.test(node)) fn(node);
      return;
    }
    if (Array.isArray(node)) { node.forEach(function (v) { walkImages(v, fn); }); return; }
    if (node && typeof node === 'object') {
      Object.keys(node).forEach(function (k) { walkImages(node[k], fn); });
    }
  }
  function imageHash(bytes) {
    var c = window.crypto || window.msCrypto;
    if (c && c.subtle && c.subtle.digest) {
      return c.subtle.digest('SHA-256', bytes).then(function (buf) {
        var hex = '';
        new Uint8Array(buf).forEach(function (b) {
          hex += (b < 16 ? '0' : '') + b.toString(16);
        });
        return hex.slice(0, 12);
      });
    }
    /* 无 crypto.subtle 的回落：FNV-1a + 长度，仍能稳定命名（冲突概率可忽略） */
    var h = 0x811c9dc5;
    for (var i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = (h * 0x01000193) >>> 0; }
    return Promise.resolve(('00000000' + h.toString(16)).slice(-8) +
      ('0000' + (bytes.length % 65536).toString(16)).slice(-4));
  }
  function toImageNode(dataUri) {
    var m = String(dataUri).match(/^data:image\/([a-z0-9.+-]+);base64,([\s\S]*)$/);
    if (!m) return null;
    var ext = m[1] === 'jpeg' ? 'jpg' : m[1];
    var bin;
    try { bin = atob(m[2]); } catch (e) { return null; }
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return imageHash(bytes).then(function (hash) {
      var name = 'p-' + hash + '.' + ext;
      return { path: 'assets/photos/' + name, url: '/assets/photos/' + name, b64: m[2],
        stem: 'p-' + hash };
    });
  }
  /* 缩略图上传前先在浏览器里做出来：最宽 640、WebP q0.72，
     与 scripts/make-thumbs.py 同一套参数。首页相册堆叠、相册网格、说说配图
     都只认 assets/thumbs/<同名>.webp，缺了就会空白——所以必须跟原图一起提交。
     浏览器不支持 WebP 编码（老 Safari）时返回 null，展示层再回落到原图。 */
  function makeThumb(dataUri, stem) {
    return new Promise(function (res) {
      if (!window.Image || !window.document) return res(null);
      var im = new window.Image();
      var done = false;
      var finish = function (v) { if (!done) { done = true; res(v); } };
      im.onload = function () {
        try {
          var srcW = im.naturalWidth || 0, srcH = im.naturalHeight || 0;
          if (!srcW || !srcH) return finish(null);
          var nw = Math.min(640, srcW);
          var nh = Math.max(1, Math.round(srcH * nw / srcW));
          var cv = window.document.createElement('canvas');
          cv.width = nw; cv.height = nh;
          var ctx = cv.getContext('2d');
          if (!ctx) return finish(null);
          ctx.drawImage(im, 0, 0, nw, nh);
          if (typeof cv.toBlob !== 'function') return finish(null);
          cv.toBlob(function (blob) {
            if (!blob || !/^image\/webp/i.test(blob.type || '')) return finish(null);
            var fr = new window.FileReader();
            fr.onload = function () {
              var raw = String(fr.result || ''), cut = raw.indexOf('base64,');
              finish(cut < 0 ? null : { path: 'assets/thumbs/' + stem + '.webp', b64: raw.slice(cut + 7) });
            };
            fr.onerror = function () { finish(null); };
            fr.readAsDataURL(blob);
          }, 'image/webp', 0.72);
        } catch (e) { finish(null); }
      };
      im.onerror = function () { finish(null); };
      window.setTimeout(function () { finish(null); }, 8000);
      im.src = dataUri;
    });
  }
  function ghPut(path, b64, message, pat) {
    var url = 'https://api.github.com/repos/' + REPO + '/contents/' + path;
    var headers = {
      'Accept': 'application/vnd.github+json',
      'Authorization': 'Bearer ' + pat,
      'Content-Type': 'application/json'
    };
    return ghFetch(url + '?ref=' + BRANCH, { method: 'GET', headers: headers })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        /* 文件已存在且内容一致：跳过，不制造空提交 */
        if (d && d.sha && d.content && String(d.content).replace(/\n/g, '') === b64) return;
        return ghFetch(url, {
          method: 'PUT', headers: headers,
          body: JSON.stringify({
            message: message, content: b64,
            sha: d && d.sha, branch: BRANCH
          })
        }).then(function (r) {
          if (!r.ok) throw new Error('图片上传失败 ' + path + '（HTTP ' + r.status + '）');
        });
      });
  }
  /* 量一张图的真实宽高：失败或超时都返回 null，不阻塞同步主流程 */
  function measureDims(uri) {
    return new Promise(function (res) {
      if (!window.Image) return res(null);
      var im = new window.Image();
      var done = false;
      var finish = function (dim) { if (!done) { done = true; res(dim); } };
      im.onload = function () { finish(im.naturalWidth ? { w: im.naturalWidth, h: im.naturalHeight } : null); };
      im.onerror = function () { finish(null); };
      window.setTimeout(function () { finish(null); }, 4000);
      im.src = uri;
    });
  }
  function extractPhotos(pat, message) {
    var found = [];
    walkImages(DATA, function (uri) { if (found.indexOf(uri) < 0) found.push(uri); });
    if (!found.length) return Promise.resolve(0);
    syncStatus('正在把 ' + found.length + ' 张内嵌图片转成仓库文件并生成缩略图…');
    var map = {};
    var dims = {}; /* 新图 url → { w, h }，写回照片对象供首页横竖分卡 */
    var chain = Promise.resolve();
    found.forEach(function (uri) {
      chain = chain.then(function () {
        return measureDims(uri).then(function (dim) {
          return toImageNode(uri).then(function (node) {
            if (!node) return;
            map[uri] = node.url;
            if (dim) dims[node.url] = dim;
            return ghPut(node.path, node.b64, message, pat).then(function () {
              /* 缩略图跟原图成对提交：先算尺寸再编码，失败就只传原图（展示层回落到原图） */
              return makeThumb(uri, node.stem).then(function (th) {
                if (!th) return;
                return ghPut(th.path, th.b64, message, pat);
              });
            });
          });
        });
      });
    });
    return chain.then(function () {
      (function swap(node) {
        if (typeof node === 'string') return map[node] !== undefined ? map[node] : node;
        if (Array.isArray(node)) { node.forEach(function (v, i) { node[i] = swap(v); }); return node; }
        if (node && typeof node === 'object') {
          Object.keys(node).forEach(function (k) { node[k] = swap(node[k]); });
          return node;
        }
        return node;
      })(DATA);
      /* 把量到的宽高写回 { src, … } 形状的照片对象；其余字符串（头像、封面）不挂字段 */
      (function markDims(node) {
        if (typeof node === 'string') return;
        if (Array.isArray(node)) { node.forEach(markDims); return; }
        if (node && typeof node === 'object') {
          Object.keys(node).forEach(function (k) {
            var v = node[k];
            if (typeof v === 'string') {
              if (k === 'src' && dims[v]) { node.w = dims[v].w; node.h = dims[v].h; }
              return;
            }
            markDims(v);
          });
        }
      })(DATA);
      return Object.keys(map).length;
    });
  }
  function ghFetch(url, opts) {
    var f = window.fetch;
    if (!f) return Promise.reject(new Error('当前浏览器不支持 fetch'));
    return f.call(window, url, opts);
  }
  function pushData(payload, pat, message) {
    var url = 'https://api.github.com/repos/' + REPO + '/contents/' + FILE;
    var headers = {
      'Accept': 'application/vnd.github+json',
      'Authorization': 'Bearer ' + pat,
      'Content-Type': 'application/json'
    };
    return ghFetch(url + '?ref=' + BRANCH, { method: 'GET', headers: headers })
      .then(function (r) {
        if (!r.ok) throw new Error('读取仓库失败（HTTP ' + r.status + '），请检查令牌权限。');
        return r.json();
      })
      .then(function (d) {
        return ghFetch(url, {
          method: 'PUT', headers: headers,
          body: JSON.stringify({
            message: message || ('content: publish from owner studio ' + today()),
            content: b64utf8(payload), sha: d.sha, branch: BRANCH
          })
        });
      })
      .then(function (r) {
        if (!r.ok) throw new Error('提交失败（HTTP ' + r.status + '），请检查令牌是否有 Contents 写权限。');
        return r.json();
      });
  }
  function autoEnabled() { return ls(AUTO_KEY) !== '0'; }
  function syncToken() { return patDecode(state.pat || ls(PAT_KEY) || '').trim(); }
  function markPending() { setLs(PENDING_KEY, '1'); }
  function stamp() {
    try { return new Date().toTimeString().slice(0, 5); } catch (e) { return ''; }
  }
  function syncStatus(msg, warn) {
    sync.status = String(msg || '');
    sync.warn = !!warn;
    var box = document.getElementById('sync-state');
    if (box) box.textContent = sync.status;
    var badge = document.getElementById('sync-badge');
    if (badge) {
      badge.textContent = sync.warn ? '待同步' : '自动同步';
      badge.className = 'sync-badge' + (sync.warn ? ' warn' : '');
    }
  }
  function queueSync() {
    if (!isOwner()) return;
    if (!autoEnabled()) { syncStatus('自动同步已关闭：改动只保存在这台设备', true); return; }
    if (!syncToken()) { syncStatus('待同步：本机已保存，到「发布上线」填一次令牌即可自动同步', true); return; }
    markPending();
    sync.dirty = true;
    if (sync.timer) window.clearTimeout(sync.timer);
    sync.timer = window.setTimeout(runSync, 1200);
    syncStatus('改动已保存，正在同步到网站…');
  }
  /* 发布成功且 Pages 换上新文件后，把内置快照刷新成刚发布的内容再清本机副本：
     以后任何设备（含这台）合并或清空都不会把旧内容带回来。 */
  function refreshBuiltin() {
    KINDS.forEach(function (k) {
      BUILTIN[k] = JSON.parse(JSON.stringify(DATA[k] || []));
    });
    BUILTIN_DEAD.posts = ((DATA.deleted && DATA.deleted.posts) || []).slice();
    if (DATA.site) { RAW_SITE.avatar = DATA.site.avatar; RAW_SITE.bio = DATA.site.bio; }
  }
  function waitLive(payload) {
    var tries = 0;
    function check() {
      tries++;
      ghFetch('assets/site-data.js?t=' + Date.now(), { cache: 'no-store' })
        .then(function (r) { return r.ok ? r.text() : ''; }, function () { return ''; })
        .then(function (txt) {
          if (String(txt).replace(/\r\n/g, '\n') === payload) {
            if (!sync.dirty && !sync.running &&
                dataFile().replace(/\r\n/g, '\n') === payload) {
              refreshBuiltin();
              delLs(LOCAL_KEY); delLs(SITE_KEY); delLs(TAGLIB_KEY); delLs(PENDING_KEY);
              try {
                if (window.sessionStorage) window.sessionStorage.setItem('zb-data-v', String(Date.now()));
              } catch (e) {}
            }
            syncStatus('已同步到网站 · 所有访客可见 · ' + stamp());
          } else if (tries < 20) {
            window.setTimeout(check, 4000);
          } else {
            syncStatus('已提交到仓库，站点构建稍慢；稍后刷新即可看到最新内容');
          }
        }, function () { syncStatus('已提交到仓库，站点构建中…'); });
    }
    window.setTimeout(check, 2000);
  }
  function runSync() {
    if (sync.running || !sync.dirty) return;
    var pat = syncToken();
    if (!pat) { syncStatus('待同步：本机已保存，到「发布上线」填一次令牌即可自动同步', true); return; }
    sync.dirty = false;
    sync.running = true;
    var payload = '';
    extractPhotos(pat, 'content: photo files from owner studio ' + today())
      .then(function () {
        payload = dataFile().replace(/\r\n/g, '\n');
        return pushData(payload, pat,
          'content: auto sync from owner studio ' + today());
      })
      .then(function () {
        sync.running = false;
        sync.fails = 0;
        syncStatus('已提交到仓库，等待站点构建…');
        waitLive(payload);
        if (sync.dirty) window.setTimeout(runSync, 400);
      })
      .catch(function (e) {
        sync.running = false;
        sync.fails++;
        var why = String((e && e.message) || e);
        if (sync.fails <= 3) {
          sync.dirty = true;
          syncStatus('同步失败（' + why + '），' + (sync.fails * 10) + ' 秒后自动重试', true);
          window.setTimeout(runSync, sync.fails * 10000);
        } else {
          syncStatus('同步失败：' + why + '；改动仍安全保存在本机，可到「发布上线」重试', true);
        }
      });
  }
  function syncNow() {
    /* 体验模式一律不读令牌、不同步；同步函数不再挂到 window 上，控制台无从直呼 */
    if (!isOwner()) return expDenied();
    if (!syncToken()) return say('先在「发布上线」填入令牌并勾选记住，或点「保存设置并发布当前内容」。', 'warn');
    sync.fails = 0;
    markPending();
    sync.dirty = true;
    if (sync.timer) window.clearTimeout(sync.timer);
    say('正在同步当前内容到网站…');
    runSync();
  }
  function syncOff() {
    setLs(AUTO_KEY, '0');
    delLs(PAT_KEY);
    state.pat = '';
    syncStatus('自动同步已关闭，令牌已从本机移除', true);
    render(document.getElementById('app'));
    say('自动同步已关闭；改动仍会保存在这台设备。');
  }
  function publish() {
    if (state.busy || sync.running) return;
    var pat = val('f-pat') || ls(PAT_KEY) || state.pat || '';
    if (!pat) return say('先填入 GitHub 细粒度令牌，或者用「办法二」导出文件发给我。', 'warn');
    state.pat = pat;
    var autoBox = document.getElementById('f-autosync');
    var remember = document.getElementById('f-remember');
    var wantAuto = autoBox ? autoBox.checked : autoEnabled();
    setLs(AUTO_KEY, wantAuto ? '1' : '0');
    if (wantAuto || (remember && remember.checked)) setLs(PAT_KEY, patEncode(pat));
    else delLs(PAT_KEY);
    sync.fails = 0;
    if (sync.timer) window.clearTimeout(sync.timer);
    sync.dirty = false;
    state.busy = true;
    say('正在提交到仓库…');
    syncStatus('正在同步到网站…');
    var payload = '';
    extractPhotos(pat, 'content: photo files from owner studio ' + today())
      .then(function () {
        payload = dataFile().replace(/\r\n/g, '\n');
        return pushData(payload, pat, 'content: publish from owner studio ' + today());
      })
      .then(function () {
        state.busy = false;
        delLs(PENDING_KEY);
        syncStatus('已提交到仓库，等待站点构建…');
        /* 提交成功后不立刻跳走：等 Pages 真的换上新内容再清本机副本并回首页 */
        var tries = 0;
        function checkLive() {
          tries++;
          ghFetch('assets/site-data.js?t=' + Date.now(), { cache: 'no-store' })
            .then(function (r) { return r.ok ? r.text() : ''; }, function () { return ''; })
            .then(function (txt) {
              if (String(txt).replace(/\r\n/g, '\n') === payload) {
                homeSoon(true, '站点已更新 · 工坊内容已清空，正在回到首页…');
              } else if (tries >= 20) {
                homeSoon(false, '已提交到仓库，构建稍慢；稍后刷新首页即可看到，正在回到首页…');
              } else {
                say('已提交到仓库，等待站点构建…（' + tries + '/20）');
                window.setTimeout(checkLive, 4000);
              }
            }, function () { homeSoon(false, '已提交到仓库，正在回到首页…'); });
        }
        say('已提交到仓库，等待站点构建…');
        window.setTimeout(checkLive, 2000);
      })
      .catch(function (e) {
        state.busy = false;
        var why = String((e && e.message) || e);
        say(why, 'warn');
        syncStatus('同步失败：' + why, true);
      });
  }

  /* ---------- 事件 ---------- */
  function onClick(e) {
    var t = e.target;
    if (!t || !t.closest) return;
    var panel = t.closest('#studio-panel') || t.closest('.studio-lock');
    var door = t.closest('#owner-door');
    if (!panel && !door) return;

    /* Markdown 内链接：以 / 开头，点击时把链接文本接在当前站点网址后面 */
    var innerA = t.closest('a[data-md-link="inner"]');
    if (innerA) {
      if (e.preventDefault) e.preventDefault();
      location.href = location.origin + (innerA.getAttribute('href') || '/');
      return;
    }

    /* 体验模式（游客）：浏览、切换页面、预览都不受限；
       一切会改动网站内容的按钮（编辑 / 删除 / 发布 / 保存 / 同步…）统一拦截 */
    if (!isOwner() && panel) {
      var deny = t.closest('[data-del], [data-edit], [data-act]');
      if (deny) {
        var da = deny.getAttribute('data-act');
        if (da !== 'exit-exp' && da !== 'preview-post' &&
            da !== 'export-js' && da !== 'export-json') {
          expDenied();
          return;
        }
      }
    }

    /* 写作工作台：工具栏插入、视图切换、标签 / 分类 */
    var mdBtn = t.closest('[data-md]');
    if (mdBtn) {
      var tool = MD_TOOLS[Number(mdBtn.getAttribute('data-md'))];
      if (tool) insertMd(tool.b, tool.a, '', tool.s);
      return;
    }
    var modeBtn = t.closest('[data-mode-btn]');
    if (modeBtn) { setMode(modeBtn.getAttribute('data-mode-btn')); return; }
    var tagDel = t.closest('[data-tag-del]');
    if (tagDel) { delTag(tagDel.getAttribute('data-tag-del')); return; }
    var tagAdd = t.closest('[data-tag-add]');
    if (tagAdd) { addTag(tagAdd.getAttribute('data-tag-add')); return; }
    var chTag = t.closest('[data-ch-tag]');
    if (chTag) {
      var ct = chTag.getAttribute('data-ch-tag'), cbox = document.getElementById('f-ch-tags');
      if (cbox) {
        var cur = splitTags(cbox.value), ci = cur.indexOf(ct);
        if (ci >= 0) cur.splice(ci, 1); else cur.push(ct);
        cbox.value = cur.join(', ');
        renderChPicker();
      }
      return;
    }
    var pjTag = t.closest('[data-pj-tag]');
    if (pjTag) {
      var pt = pjTag.getAttribute('data-pj-tag'), pbox = document.getElementById('f-pj-tags');
      if (pbox) {
        var pcur = splitTags(pbox.value), pi = pcur.indexOf(pt);
        if (pi >= 0) pcur.splice(pi, 1); else pcur.push(pt);
        pbox.value = pcur.join(', ');
        renderPjPicker();
      }
      return;
    }
    var edit = t.closest('[data-edit]');
    if (edit) {
      var ep = edit.getAttribute('data-edit').split('::');
      var target = findItem(ep[0], ep[1]);
      if (!target) return;
      if (ep[0] === 'posts') {
        var d = blankDraft();
        d.slug = target.slug || ''; d.title = target.title || '';
        d.markdown = target.markdown || htmlToMd(target.body);
        d.tags = (target.tags || []).slice(); d.cover = target.cover || '';
        d.summary = target.summary || '';
        /* 编辑载入时日期默认当日，不再是原发布日期；改完保存即以表单日期为准 */
        d.date = today(); d.status = target.status || 'published';
        state.draft = d;
        state.editing = { kind: 'posts', id: target.slug };
        state.tab = 'post';
        /* 先重绘出写作表单，再落盘，避免旧页面的空表单把刚载入的标题覆盖掉 */
        render(document.getElementById('app'));
        writeDraft(true);
        say('已载入这篇文章，改完点「保存修改」。');
      } else if (ep[0] === 'moments') {
        state.editing = { kind: 'moments', id: target.id };
        state.momentImg = '';
        state.tab = 'moment';
        render(document.getElementById('app'));
        setText('f-moment-text', target.text);
        setText('f-mood', target.mood);
        setText('f-place', target.place);
        setText('f-moment-date', today());
        var mp = document.getElementById('moment-img-preview');
        if (mp && target.images && target.images.length) {
          mp.innerHTML = target.images.map(function (s) {
            return '<img src="' + esc(s) + '" alt="说说现有配图">';
          }).join('');
        }
        say('已载入这条说说，改完点「保存修改」。');
      } else if (ep[0] === 'chatter') {
        state.editing = { kind: 'chatter', id: target.id };
        state.tab = 'chatter';
        render(document.getElementById('app'));
        setText('f-ch-title', target.title);
        setText('f-ch-summary', target.summary);
        setText('f-ch-tags', (target.tags || []).join(', '));
        renderChPicker();
        setText('f-ch-mood', target.mood);
        setText('f-ch-date', today());
        setText('f-ch-body', target.markdown || htmlToMd(target.body));
        say('已载入这则杂谈，改完点「保存修改」。');
      } else if (ep[0] === 'projects') {
        state.editing = { kind: 'projects', id: target.id };
        state.tab = 'project';
        render(document.getElementById('app'));
        setText('f-pj-name', target.name);
        setText('f-pj-desc', target.desc);
        setText('f-pj-tags', (target.tags || []).join(', '));
        renderPjPicker();
        setText('f-pj-status', target.status);
        setText('f-pj-link', target.link);
        setText('f-pj-date', today());
        say('已载入这个项目，改完点「保存修改」。');
      } else if (ep[0] === 'friends') {
        state.editing = { kind: 'friends', id: target.id };
        state.tab = 'friend';
        render(document.getElementById('app'));
        setText('f-fr-name', target.name);
        setText('f-fr-desc', target.desc);
        setText('f-fr-url', target.url);
        setText('f-fr-initial', target.initial);
        say('已载入这个友链，改完点「保存修改」。');
      } else if (ep[0] === 'albums') {
        state.editing = { kind: 'albums', id: target.id, drop: [] };
        state.files = [];
        state.tab = 'photo';
        render(document.getElementById('app'));
        say('已载入这个相册：可改名、补充图片或移除已有照片，改完点「保存修改」。');
      }
      return;
    }

    if (t.closest('[data-act="lock"]')) { revoke(); syncNav(); render(document.getElementById('app')); return; }
    if (t.closest('[data-act="exit-exp"]')) { state.exp = false; location.hash = '#/'; return; }
    var tab = t.closest('[data-tab]');
    if (tab) {
      state.tab = tab.getAttribute('data-tab');
      render(document.getElementById('app'));
      return;
    }
    var del = t.closest('[data-del]');
    if (del) {
      var parts = del.getAttribute('data-del').split('::');
      var name = '';
      var victim = findItem(parts[0], parts[1]);
      if (victim) name = victim.title || victim.name || (victim.text || '').slice(0, 18);
      if (!window.confirm('确定删除「' + (name || parts[1]) + '」吗？删除也会自动同步到网站。')) return;
      remove(parts[0], parts[1]);
      if (state.editing && state.editing.kind === parts[0] && state.editing.id === parts[1]) state.editing = null;
      render(document.getElementById('app'));
      say('已删除并自动同步到网站；已发布内容可在仓库提交历史找回。');
      return;
    }
    var act = t.closest('[data-act]');
    if (!act) return;
    var a = act.getAttribute('data-act');
    if (a === 'lock') { revoke(); syncNav(); render(document.getElementById('app')); return; }
    if (a === 'pet-skill-clear') {
      if (window.ZB_NEKO_CFG) window.ZB_NEKO_CFG.save({ skill: '' });
      var skn = document.getElementById('pet-skill-note');
      if (skn) skn.textContent = petNote('skill', '');
      act.hidden = true;
      say('追加规范已清空，她回到站内内置的规范。');
      return;
    }
    if (a === 'cancel-edit') {
      var wasPost = !!(state.editing && state.editing.kind === 'posts');
      var wasAlbum = !!(state.editing && state.editing.kind === 'albums');
      state.editing = null;
      state.momentImg = '';
      if (wasAlbum) state.files = [];
      if (wasPost) { state.draft = blankDraft(); delLs(DRAFT_KEY); }
      render(document.getElementById('app'));
      say('已退出编辑，表单已清空。');
      return;
    }
    if (a === 'album-photo-toggle') {
      if (!state.editing || state.editing.kind !== 'albums') return;
      var pi = parseInt(act.getAttribute('data-i'), 10);
      if (isNaN(pi) || pi < 0) return;
      /* 重绘前接住刚填的字段，移除标记与待保存的新图片都留在 state 里 */
      var kept = findItem('albums', state.editing.id) || {}, pnotes = {};
      for (var ni = 0; ni < (kept.photos || []).length; ni++) {
        var ne = document.getElementById('f-aep-note-' + ni);
        pnotes['f-aep-note-' + ni] = ne ? String(ne.value || '') : ((kept.photos[ni] || {}).note || '');
      }
      state.editing.form = {
        title: val('f-album-title'), desc: val('f-album-desc'),
        date: val('f-photo-date'), note: val('f-photo-note'), notes: pnotes
      };
      if (!state.editing.drop) state.editing.drop = [];
      var di = state.editing.drop.indexOf(pi);
      if (di >= 0) state.editing.drop.splice(di, 1); else state.editing.drop.push(pi);
      render(document.getElementById('app'));
      return;
    }
    if (a === 'taglib-add') {
      var nv = val('f-taglib-new').replace(/^#/, '');
      if (!nv) return say('先写标签名。', 'warn');
      var tl = tagLib();
      if (tl.indexOf(nv) >= 0) return say('这个标签已经在标签库里了。', 'warn');
      state.tagDraft = '';
      saveTagLib(tl.concat([nv]));
      say('已添加标签 #' + nv + '，并自动同步到网站。');
      return;
    }
    if (a === 'taglib-del') {
      var ti = parseInt(act.getAttribute('data-i'), 10), td = tagLib();
      if (isNaN(ti) || ti < 0 || ti >= td.length) return;
      if (td[ti] === 'A' || td[ti] === 'B') return say('A / B 是首页分区标签，不能删。', 'warn');
      state.tagDraft = val('f-taglib-new');
      var gone = td[ti];
      saveTagLib(td.filter(function (_, i) { return i !== ti; }));
      say('已删除标签 #' + gone + '，并自动同步到网站。');
      return;
    }
    if (a === 'tidy') return tidyForm();
    if (a === 'draft-save') return savePost(true);
    if (a === 'publish-post') return savePost(false);
    if (a === 'cover-pick') {
      var cf = document.getElementById('f-cover-file');
      if (cf && cf.click) cf.click();
      return;
    }
    if (a === 'save-photo') return savePhoto();
    if (a === 'save-moment') return saveMoment();
    if (a === 'save-chatter') return saveChatter();
    if (a === 'save-project') return saveProject();
    if (a === 'save-friend') return saveFriend();
    if (a === 'save-site') return saveSite();
    if (a === 'save-about') return saveAbout();
    if (a === 'about-reset') return resetAbout();
    if (a === 'about-so-add') {
      collectAbout();
      if (!DATA.site.social || Object.prototype.toString.call(DATA.site.social) !== '[object Array]') {
        DATA.site.social = [];
      }
      DATA.site.social.push({ name: '', url: '', note: '' });
      render(document.getElementById('app'));
      return;
    }
    if (a === 'about-so-del') {
      collectAbout();
      var di = parseInt(t.getAttribute('data-i'), 10);
      if (DATA.site.social && di >= 0 && di < DATA.site.social.length) {
        DATA.site.social.splice(di, 1);
        render(document.getElementById('app'));
      }
      return;
    }
    if (a === 'site-reset') return resetSite();
    if (a === 'clear-home-views') return clearHomeViews();
    if (a === 'preview-post') { setMode('preview'); return; }
    if (a === 'export-js') return download('site-data.js', dataFile());
    if (a === 'export-json') return download('studio-backup.json', JSON.stringify(DATA, null, 2));
    if (a === 'sync-now') return syncNow();
    if (a === 'sync-off') return syncOff();
    if (a === 'publish') return publish();
    if (a === 'clear-local') {
      if (!window.confirm('清空保存在这台设备上的全部本机内容与草稿？已发布上线的内容不受影响。')) return;
      delLs(LOCAL_KEY); delLs(DRAFT_KEY);
      state.draft = blankDraft(); state.editing = null; state.momentImg = '';
      mergeLocal();
      render(document.getElementById('app'));
      say('本机内容与草稿已清空；已发布上线的内容不受影响。');
      return;
    }
  }
  function onChange(e) {
    var t = e.target;
    /* 设置页单选：格式优化方式 / 代码块缩进长度，落 localStorage 即刻生效 */
    var sk = t && t.getAttribute ? t.getAttribute('data-studio-set') : null;
    if (sk === 'zb-tidy') { setLs(TIDY_KEY, t.value === 'loose' ? 'loose' : 'compact'); say('格式优化方式已设为「' + (t.value === 'loose' ? '舒展' : '紧凑') + '」。'); return; }
    if (sk === 'zb-indent') { setLs(INDENT_KEY, t.value); say('代码缩进已设为 ' + t.value + ' 空格。'); return; }
    /* 宠物页：昵称 / 接口 / SKILL 追加规范，全部只落本机 */
    if (t && t.getAttribute && t.getAttribute('data-pet-name') !== null) {
      if (window.ZB_NEKO_CFG) window.ZB_NEKO_CFG.save({ name: t.value });
      var nm = petCfg().name;
      var pn = document.getElementById('pet-name-note');
      if (pn) pn.innerHTML = '当前昵称：<b>' + esc(nm) + '</b>';
      say('昵称已保存为「' + nm + '」，右下角与聊天气泡立即生效。');
      return;
    }
    if (t && t.getAttribute && t.getAttribute('data-pet-api') !== null) {
      if (window.ZB_NEKO_CFG) window.ZB_NEKO_CFG.save({ api: t.value });
      var pa = document.getElementById('pet-api-note');
      if (pa) pa.textContent = petNote('api', t.value);
      say('聊天接口已保存到这台设备（不会发布到网站）。');
      return;
    }
    if (t && t.getAttribute && t.getAttribute('data-pet-skill') !== null) {
      var pf = t.files && t.files[0];
      if (!pf) return;
      var max = (window.ZB_NEKO_CFG && window.ZB_NEKO_CFG.maxSkill) || 131072;
      var ps = document.getElementById('pet-skill-note');
      if (pf.size > max) {
        if (ps) ps.textContent = '文件太大（超过 128KB），请换一份更小的 SKILL 文件。';
        return;
      }
      var fr = new FileReader();
      fr.onload = function () {
        if (window.ZB_NEKO_CFG) window.ZB_NEKO_CFG.save({ skill: String(fr.result || '') });
        var now = petCfg();
        var note = document.getElementById('pet-skill-note');
        if (note) note.textContent = petNote('skill', now.skill);
        var clr = document.querySelector('[data-act="pet-skill-clear"]');
        if (clr) clr.hidden = !(now.skill && now.skill.trim());
        say('追加规范已载入：' + String(fr.result || '').length + ' 字，聊天时接在内置规范之后。');
      };
      fr.readAsText(pf);
      return;
    }
    if (!t || !t.id) return;
    if (t.id === 'f-manage-time' || t.id === 'f-manage-tag') { applyManageFilter(); return; }
    if (t.id === 'f-files' && t.files && t.files.length) {
      state.files = [];
      state.fileNotes = [];
      var box = document.getElementById('file-preview');
      if (box) box.innerHTML = '<span>正在处理图片…</span>';
      var files = Array.prototype.slice.call(t.files);
      var left = files.length;
      files.forEach(function (f) {
        compress(f, function (src) {
          if (src) state.files.push(src);
          left--;
          if (!left) renderFilePreview();
        });
      });
    }
    if (t.id === 'f-moment-img' && t.files && t.files.length) {
      compress(t.files[0], function (src) { state.momentImg = src || ''; });
    }
    if (t.id === 'f-cover-file' && t.files && t.files.length) {
      compress(t.files[0], function (src) {
        if (!src) return say('图片读取失败。', 'warn');
        var f = document.getElementById('f-cover');
        if (f) f.value = src;
        renderCover(); writeDraft(true);
      }, 900, .72);
    }
    if (t.id === 'f-site-avatar-file' && t.files && t.files.length) {
      compress(t.files[0], function (src) {
        if (!src) return say('图片读取失败。', 'warn');
        setText('f-site-avatar', src);
        var img = document.getElementById('site-avatar-preview');
        if (img) img.src = src;
      }, 320, .82);
    }
    if (t.id === 'f-album') {
      var nb = document.getElementById('new-album-box');
      if (nb) nb.style.display = t.value === '__new__' ? '' : 'none';
    }
  }
  /* 输入即自动落盘；并排 / 预览模式下实时重渲染 Markdown 与公式 */
  function onInput(e) {
    var t = e.target;
    if (!t || !t.id) return;
    if (t.id === 'f-manage-q') { applyManageFilter(); return; }
    if (t.id === 'f-body' || t.id === 'f-title' || t.id === 'f-summary') {
      syncFromForm();
      if (state.mode !== 'write') refreshPreview();
      scheduleSave();
    } else if (t.id === 'f-cover') {
      renderCover(); scheduleSave();
    } else if (t.id === 'f-site-avatar') {
      var img = document.getElementById('site-avatar-preview');
      if (img) img.src = t.value;
    } else if (t.id === 'f-date') {
      /* 日期改动立刻写回草稿，避免「改了日期但保存仍是旧时间」 */
      syncFromForm();
      scheduleSave();
    } else if (t.id === 'f-taglib-q') {
      state.tagQ = t.value;
      applyTaglibFilter();
      return;
    } else if (t.id === 'f-taglib-new') {
      state.tagDraft = t.value;
    } else if (t.id.indexOf('f-file-note-') === 0) {
      var fi = parseInt(t.id.slice('f-file-note-'.length), 10);
      if (!isNaN(fi)) state.fileNotes[fi] = t.value;
    } else if (t.id.indexOf('f-aep-note-') === 0 && state.editing && state.editing.form) {
      if (!state.editing.form.notes) state.editing.form.notes = {};
      state.editing.form.notes[t.id] = t.value;
    }
  }
  /* Tab / Shift+Tab：选区所跨行整体缩进或反缩进工坊设置的缩进长度 */
  var EDITABLE_AREAS = ['f-body', 'f-ch-body', 'f-moment-text'];
  function shiftIndent(ta, back) {
    var unit = readIndent(), pad = ' '.repeat(unit);
    var v = ta.value, s = ta.selectionStart, e2 = ta.selectionEnd;
    var top = ta.scrollTop || 0;
    var ls = v.lastIndexOf('\n', s - 1) + 1;
    var le = v.indexOf('\n', e2); if (le < 0) le = v.length;
    var delta = 0;
    var lines = v.slice(ls, le).split('\n').map(function (l) {
      if (back) {
        var cut = l.match(new RegExp('^(\\t| {1,' + unit + '})'));
        if (cut) { delta -= cut[0].length; return l.slice(cut[0].length); }
        return l;
      }
      delta += unit;
      return pad + l;
    });
    ta.value = v.slice(0, ls) + lines.join('\n') + v.slice(le);
    try { ta.setSelectionRange(Math.max(ls, s + delta), Math.max(ls, e2 + delta)); } catch (err) {}
    try { ta.scrollTop = top; } catch (err2) {}
    try { ta.dispatchEvent(new Event('input', { bubbles: true })); } catch (err3) {}
  }
  function onKeydown(e) {
    var t = e.target;
    if (!t || !t.id) return;
    if (t.id === 'f-tag-input' && (e.key === 'Enter' || e.keyCode === 13)) {
      if (e.preventDefault) e.preventDefault();
      addTag(t.value);
      t.value = '';
    }
    if (EDITABLE_AREAS.indexOf(t.id) >= 0 && (e.key === 'Tab' || e.keyCode === 9)) {
      if (e.preventDefault) e.preventDefault();
      shiftIndent(t, !!(e.shiftKey));
      return;
    }
    if (t.id === 'f-body' && (e.ctrlKey || e.metaKey) && (e.key === 'b' || e.key === 'B')) {
      if (e.preventDefault) e.preventDefault();
      insertMd('**', '**', '');
    }
  }
  /* 粘贴纯链接自动转成 Markdown 链接：选中文字作锚文本，未选中则用链接本身 */
  var PASTE_AREAS = ['f-body', 'f-ch-body', 'f-moment-text', 'f-about-intro'];
  function onPaste(e) {
    var t = e.target;
    if (!t || !t.id || PASTE_AREAS.indexOf(t.id) < 0) return;
    var cd = e.clipboardData || window.clipboardData;
    if (!cd || !cd.getData) return;
    var txt = String(cd.getData('text/plain') || '');
    var url = txt.trim();
    /* 粘贴纯网址自动转 Markdown 链接 */
    if (/^https?:\/\/\S+$/i.test(url)) {
      if (e.preventDefault) e.preventDefault();
      var st0 = t.selectionStart, en0 = t.selectionEnd, v0 = t.value;
      var sel = String(v0.slice(st0, en0) || '').trim();
      var link = '[' + (sel && sel !== url ? sel : url) + '](' + url + ')';
      t.value = v0.slice(0, st0) + link + v0.slice(en0);
      var caret0 = st0 + link.length;
      try { t.setSelectionRange(caret0, caret0); } catch (err) {}
      try { t.dispatchEvent(new Event('input', { bubbles: true })); } catch (err2) {}
      return;
    }
    /* 粘贴多行代码（光标在 ``` 围栏内）：自动识别原缩进层级，
       整段换算成工坊设置的缩进长度；2 / 4 / 8 空格与 Tab 都按一层算。 */
    if (txt.indexOf('\n') < 0 || !window.ZBMD || !window.ZBMD.normalizeIndent) return;
    var st = t.selectionStart;
    /* 围栏判断交给渲染器同一套规则：带语言的围栏是「换段」不是收块，
       多语言组的第二段、第三段同样算在围栏里，粘贴时也会自动换算缩进 */
    if (window.ZBMD.inFence && !window.ZBMD.inFence(t.value, st)) return;
    if (e.preventDefault) e.preventDefault();
    var out = window.ZBMD.normalizeIndent(txt, readIndent());
    var s0 = t.selectionStart, s1 = t.selectionEnd, v = t.value;
    t.value = v.slice(0, s0) + out + v.slice(s1);
    var caret = s0 + out.length;
    try { t.setSelectionRange(caret, caret); } catch (err3) {}
    try { t.dispatchEvent(new Event('input', { bubbles: true })); } catch (err4) {}
  }
  /* 标签管理：HTML5 原生拖拽调整顺序，落点行与源行互换位置后整体规范化 */
  function tagDragRow(e) {
    var t = e.target;
    return t && t.closest ? t.closest('[data-taglib-row]') : null;
  }
  function onTagDragStart(e) {
    var row = tagDragRow(e);
    if (!row) return;
    state.dragTag = parseInt(row.getAttribute('data-taglib-row'), 10);
    if (row.classList) row.classList.add('dragging');
    if (e.dataTransfer) {
      try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(state.dragTag)); }
      catch (err) {}
    }
  }
  function onTagDragOver(e) {
    var row = tagDragRow(e);
    if (!row || state.dragTag < 0) return;
    if (e.preventDefault) e.preventDefault();
    if (row.classList) row.classList.add('drag-over');
  }
  function onTagDragLeave(e) {
    var row = tagDragRow(e);
    if (row && row.classList) row.classList.remove('drag-over');
  }
  function onTagDrop(e) {
    var row = tagDragRow(e), from = state.dragTag;
    state.dragTag = -1;
    if (!row || from < 0) return;
    if (e.preventDefault) e.preventDefault();
    var to = parseInt(row.getAttribute('data-taglib-row'), 10), list = tagLib();
    if (isNaN(to) || from >= list.length || to >= list.length || from === to) {
      render(document.getElementById('app')); return;
    }
    var item = list.splice(from, 1)[0];
    list.splice(to, 0, item);
    state.tagDraft = val('f-taglib-new');
    saveTagLib(list);
    say('标签顺序已调整，并自动同步到网站。');
  }
  function onTagDragEnd() {
    state.dragTag = -1;
    var rows = document.querySelectorAll ? document.querySelectorAll('.taglib-row') : [];
    Array.prototype.forEach.call(rows, function (r) {
      if (r.classList) { r.classList.remove('dragging'); r.classList.remove('drag-over'); }
    });
  }
  function bindDoor() {
    var door = document.getElementById('owner-door');
    if (!door || !door.addEventListener) return;
    var taps = 0, timer = null;
    door.addEventListener('click', function () {
      /* 只有已授权设备才能通过小门进入工坊；其它设备点了没有任何反应 */
      if (!isOwner()) return;
      location.hash = '#/studio';
    });
  }

  function render(el, exp) {
    if (!el) return;
    /* 体验标记挂在 state 上：内部切 tab / 重绘时保持体验态；
       只有入口显式传参才改变它（工坊正门 = false，体验入口 = true） */
    if (exp === true) state.exp = true;
    var owner = isOwner();
    var expMode = !!state.exp && !owner;
    var isPost = (owner || expMode) && state.tab === 'post';
    if (owner && !state.draft) state.draft = readDraft();
    if (expMode && !state.draft) state.draft = blankDraft();
    el.innerHTML = (owner || expMode) ? studioHtml(expMode) : lockHtml();
    /* 标签页的搜索词在重绘后继续生效：新增 / 删除标签不会把筛选清掉 */
    applyTaglibFilter();
    var nb = document.getElementById('new-album-box');
    var sel = document.getElementById('f-album');
    if (nb && sel && sel.value !== '__new__') nb.style.display = 'none';
    var dt = document.getElementById('f-date');
    if (dt && !dt.value) dt.value = today();
    var pat = isOwner() ? patDecode(ls(PAT_KEY)) : '';
    var f = document.getElementById('f-pat');
    if (pat && f) f.value = pat;
    /* 体验模式：发布凭证区整体不可用——不预填、禁用输入框，防止在站长设备的
       浏览器里通过表单或 F12 读到令牌 */
    if (!isOwner() && f) {
      f.value = '';
      f.disabled = true;
      f.setAttribute('placeholder', '体验模式 · 无需发布凭证');
    }
    if (isOwner() && state.tab === 'site') {
      setText('f-site-avatar', (DATA.site || {}).avatar || 'assets/avatar.jpg');
      setText('f-site-bio', (DATA.site || {}).bio || '');
    }
    if (isOwner() && state.tab === 'about') {
      var sa = DATA.site || {};
      setText('f-about-tagline', sa.tagline || '');
      setText('f-about-intro', sa.intro || '');
      setText('f-about-skills', (sa.skills || []).join(', '));
      (sa.social || []).forEach(function (so, i) {
        setText('f-so-name-' + i, so.name || '');
        setText('f-so-url-' + i, so.url || '');
        setText('f-so-note-' + i, so.note || '');
      });
    }
    if (isOwner() && state.tab === 'chatter') renderChPicker();
    if (state.tab === 'project') renderPjPicker();
    if (isOwner() && state.tab === 'photo') renderFilePreview();
    if (state.tab === 'manage') applyManageFilter();
    if (isPost) {
      renderTagPills(); renderTagHistory(); renderCover();
      syncFromForm(); setMode(state.mode); paintSaveLabel();
    }
  }

  gateBoot();
  applyContentReset();
  mergeLocal();

  /* 自动同步状态：没配置令牌就明确标「待同步」；有令牌且本机留有未发布改动时，
     一打开工坊就补一次同步（上次离线 / 失败的改动不会一直停在这台设备）。 */
  if (!autoEnabled() || !syncToken()) {
    syncStatus('尚未配置自动同步：改动只保存在这台设备，到「发布上线」配置一次即可。', true);
  } else {
    syncStatus('自动同步已开启：每次改动都会写进网站。');
    var hasLocal = !!ls(SITE_KEY) || !!ls(TAGLIB_KEY);
    if (!hasLocal) {
      var bootLocal = readLocal(), bootDead = readDead();
      KINDS.forEach(function (k) {
        if ((bootLocal[k] || []).length || (bootDead[k] || []).length) hasLocal = true;
      });
    }
    if (hasLocal || ls(PENDING_KEY) === '1') {
      markPending();
      sync.dirty = true;
      sync.timer = window.setTimeout(runSync, 1500);
      syncStatus('检测到本机有未同步的改动，正在补同步…');
    }
  }

  /* 安全检查：只暴露界面与发布所需的最小接口。门禁盐值、摘要、SHA 实现
     一律不挂到 window 上，控制台里翻不到任何可用于推导密钥的材料。 */
  window.STUDIO = {
    /* 正门：直接访问 #/studio 时清掉可能残留的体验标记 */
    render: function (el) { state.exp = false; render(el); },
    renderExperience: function (el) { state.exp = true; render(el); },
    isOwner: isOwner,
    /* 缩略图生成对外露一手：自检脚本要验证「上传时同批产出 640 宽 WebP」 */
    makeThumb: makeThumb
  };
  syncNav();
  bindDoor();
  var appEl = document.getElementById('app');
  if (appEl && appEl.addEventListener) {
    appEl.addEventListener('click', onClick);
    appEl.addEventListener('change', onChange);
    appEl.addEventListener('input', onInput);
    appEl.addEventListener('keydown', onKeydown);
    appEl.addEventListener('paste', onPaste);
    appEl.addEventListener('dragstart', onTagDragStart);
    appEl.addEventListener('dragover', onTagDragOver);
    appEl.addEventListener('dragleave', onTagDragLeave);
    appEl.addEventListener('drop', onTagDrop);
    appEl.addEventListener('dragend', onTagDragEnd);
  }
})();
