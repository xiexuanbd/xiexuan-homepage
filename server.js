'use strict';
/*
 * Ivan Blog（动态版）
 * 数据库：MySQL（生产，Altare 免费 MySQL，环境变量注入连接信息）
 *         未设置 MYSQL_HOST/DATABASE_URL 时自动用 SQLite 兼容层（仅本地开发验证）
 * 后台：隐藏随机路径 + 账号密码登录（scrypt 哈希）+ 登录限流防爆破
 */
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');

const PORT = +(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// ---------- 隐藏后台路径 ----------
const RESERVED = new Set(['/admin', '/api', '/blog', '/works', '/gallery', '/about', '/guestbook', '/uploads', '/robots.txt']);
function normalizeAdminPath(p) {
  p = String(p || '').trim().replace(/\/+$/, '');
  if (!p.startsWith('/')) p = '/' + p;
  if (!/^\/[a-z0-9][a-z0-9\-_]{7,}$/i.test(p) || RESERVED.has(p.toLowerCase())) {
    console.error('ADMIN_PATH 不合法（需 / 开头、至少 8 位字母数字-，且不能是保留路径），已退出');
    process.exit(1);
  }
  return p;
}
const ADMIN_PATH = normalizeAdminPath(process.env.ADMIN_PATH || '/ivan-6809d03d63aa');
const ADMIN_API = ADMIN_PATH + '/api';

// ---------- 数据库层 ----------
function mysqlConfig() {
  if (process.env.DATABASE_URL) {
    const u = new URL(process.env.DATABASE_URL);
    return { host: u.hostname, port: +(u.port || 3306), user: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password), database: u.pathname.replace(/^\//, '') };
  }
  if (process.env.MYSQL_HOST) return { host: process.env.MYSQL_HOST, port: +(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER || '', password: process.env.MYSQL_PASSWORD || '',
    database: process.env.MYSQL_DATABASE || '' };
  return null;
}
const MYSQL = mysqlConfig();
const DB_KIND = MYSQL ? 'mysql' : 'sqlite-dev';
let pool = null, sqlite = null;
if (MYSQL) {
  const mysql = require('mysql2/promise');
  pool = mysql.createPool({ ...MYSQL, waitForConnections: true, connectionLimit: 5,
    charset: 'utf8mb4', dateStrings: true,
    ...(process.env.MYSQL_SSL === '1' ? { ssl: { rejectUnauthorized: false } } : {}) });
} else {
  const { DatabaseSync } = require('node:sqlite');
  sqlite = new DatabaseSync(path.join(DATA_DIR, 'ivan-blog.db'));
  sqlite.exec('PRAGMA journal_mode=WAL;');
  console.warn('[ivan-blog] 未设置 MYSQL_HOST/DATABASE_URL，使用 SQLite 兼容层（仅本地开发，生产请接 MySQL）');
}
async function q(sql, params = []) {
  if (pool) { const [rows] = await pool.execute(sql, params); return rows; }
  const stmt = sqlite.prepare(sql);
  if (/^\s*select/i.test(sql)) return stmt.all(...params);
  const r = stmt.run(...params);
  return { insertId: Number(r.lastInsertRowid), affectedRows: Number(r.changes) };
}
const all = (sql, p) => q(sql, p);
const one = async (sql, p) => (await q(sql, p))[0] || null;

const SCHEMA_MYSQL = [
  "CREATE TABLE IF NOT EXISTS settings (`key` VARCHAR(100) PRIMARY KEY, value TEXT NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
  "CREATE TABLE IF NOT EXISTS posts (id INT AUTO_INCREMENT PRIMARY KEY, slug VARCHAR(255) UNIQUE NOT NULL, title VARCHAR(500) NOT NULL, excerpt TEXT, category VARCHAR(100) DEFAULT '', tags VARCHAR(255) DEFAULT '', cover TEXT, body MEDIUMTEXT, draft TINYINT DEFAULT 0, views INT DEFAULT 0, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
  "CREATE TABLE IF NOT EXISTS works (id INT AUTO_INCREMENT PRIMARY KEY, title VARCHAR(500) NOT NULL, description TEXT, cover TEXT, link TEXT, sort INT DEFAULT 0, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
  "CREATE TABLE IF NOT EXISTS photos (id INT AUTO_INCREMENT PRIMARY KEY, title VARCHAR(500) DEFAULT '', caption TEXT, url TEXT NOT NULL, sort INT DEFAULT 0, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
  "CREATE TABLE IF NOT EXISTS users (id INT AUTO_INCREMENT PRIMARY KEY, username VARCHAR(100) UNIQUE NOT NULL, password_hash VARCHAR(255) NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
  "CREATE TABLE IF NOT EXISTS messages (id INT AUTO_INCREMENT PRIMARY KEY, nickname VARCHAR(60) NOT NULL DEFAULT '游客', content TEXT NOT NULL, ip_hash CHAR(64) NOT NULL, subnet_hash CHAR(64) DEFAULT '', post_slug VARCHAR(255) DEFAULT '', status TINYINT DEFAULT 1, created_ts BIGINT NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, INDEX idx_msg_ip (ip_hash, created_ts), INDEX idx_msg_status (status, id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
  "CREATE TABLE IF NOT EXISTS login_attempts (id INT AUTO_INCREMENT PRIMARY KEY, ip VARCHAR(64) NOT NULL, username VARCHAR(100) NOT NULL, fail_count INT DEFAULT 0, window_start BIGINT NOT NULL, locked_until BIGINT DEFAULT 0, UNIQUE KEY uq_ip_user (ip, username)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
];
const SCHEMA_SQLITE = [
  "CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS posts (id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT UNIQUE NOT NULL, title TEXT NOT NULL, excerpt TEXT DEFAULT '', category TEXT DEFAULT '', tags TEXT DEFAULT '', cover TEXT DEFAULT '', body TEXT DEFAULT '', draft INTEGER DEFAULT 0, views INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)",
  "CREATE TABLE IF NOT EXISTS works (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, description TEXT DEFAULT '', cover TEXT DEFAULT '', link TEXT DEFAULT '', sort INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP)",
  "CREATE TABLE IF NOT EXISTS photos (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT DEFAULT '', caption TEXT DEFAULT '', url TEXT NOT NULL, sort INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP)",
  "CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)",
  "CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, nickname TEXT NOT NULL DEFAULT '游客', content TEXT NOT NULL, ip_hash TEXT NOT NULL, subnet_hash TEXT DEFAULT '', post_slug TEXT DEFAULT '', status INTEGER DEFAULT 1, created_ts INTEGER NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP)",
  "CREATE TABLE IF NOT EXISTS login_attempts (id INTEGER PRIMARY KEY AUTOINCREMENT, ip TEXT NOT NULL, username TEXT NOT NULL, fail_count INTEGER DEFAULT 0, window_start INTEGER NOT NULL, locked_until INTEGER DEFAULT 0, UNIQUE(ip, username))",
];

const DEFAULTS = { heroEyebrow: 'IvanXie · Personal Blog', heroLine1: '好好睡觉', heroLine2: '是目前世界的', heroHighlight: '真理',
  heroSubtitleEn: 'Sleep well — the one truth that still holds.', blogIntro: '技术记录与生活感悟，慢慢写，慢慢更新。',
  aboutTitle: 'IvanXie', aboutSubtitle: 'AI 时代的程序员。',
  aboutBody: '以前写代码，靠的是手速和经验；现在身边多了一群 AI 搭档，活儿的干法全变了。工具在变，好奇心没变——新东西出来，我总想先上手试试，看看它到底能干什么、边界在哪。\n\n我喜欢探索新奇事物：没用过的工具、没玩过的玩法、没想通的问题。试错不可怕，可怕的是停在原地，假装世界没变。\n\n这个博客就是我的记录本：学到的、踩过的坑、想通的事、拍下的照片、做出来的作品。乐于分享，也乐于向路过的人学习——你有更好的想法，欢迎来聊。',
  footerNote: '晚安，IvanXie · © 2026 IvanXie' };

// ---------- 密码哈希（scrypt） ----------
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pw), salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${salt.toString('base64')}$${hash.toString('base64')}`;
}
function verifyPassword(pw, stored) {
  try {
    const [, N, r, p, saltB64, hashB64] = String(stored).split('$');
    const expected = Buffer.from(hashB64, 'base64');
    const actual = crypto.scryptSync(String(pw), Buffer.from(saltB64, 'base64'), expected.length,
      { N: +N, r: +r, p: +p });
    return crypto.timingSafeEqual(actual, expected);
  } catch { return false; }
}
const DUMMY_HASH = hashPassword(crypto.randomBytes(18).toString('hex'));

async function initDb() {
  for (const sql of (MYSQL ? SCHEMA_MYSQL : SCHEMA_SQLITE)) await q(sql);
  try { await q(MYSQL ? "ALTER TABLE messages ADD COLUMN subnet_hash CHAR(64) DEFAULT ''" : "ALTER TABLE messages ADD COLUMN subnet_hash TEXT DEFAULT ''"); } catch {}
  try { await q(MYSQL ? "ALTER TABLE posts ADD COLUMN views INT DEFAULT 0" : "ALTER TABLE posts ADD COLUMN views INTEGER DEFAULT 0"); } catch {}
  try { await q(MYSQL ? "ALTER TABLE messages ADD COLUMN post_slug VARCHAR(255) DEFAULT ''" : "ALTER TABLE messages ADD COLUMN post_slug TEXT DEFAULT ''"); } catch {}
  const existing = new Set((await all('SELECT `key` FROM settings')).map(r => r.key));
  for (const [k, v] of Object.entries(DEFAULTS))
    if (!existing.has(k)) await q('INSERT INTO settings (`key`, value) VALUES (?, ?)', [k, v]);
  // 首次启动用环境变量种管理员账号；之后以数据库为准（改密码在后台改）
  const username = (process.env.ADMIN_USERNAME || 'ivan').trim().toLowerCase();
  const user = await one('SELECT id FROM users WHERE username = ?', [username]);
  if (!user) {
    if (!process.env.ADMIN_PASSWORD) {
      console.error('[ivan-blog] 数据库无管理员账号且未设置 ADMIN_PASSWORD，无法登录后台');
    } else {
      await q('INSERT INTO users (username, password_hash) VALUES (?, ?)',
        [username, hashPassword(process.env.ADMIN_PASSWORD)]);
      console.log(`[ivan-blog] 已创建管理员账号 ${username}（密码为 ADMIN_PASSWORD 的哈希）`);
    }
  }
}

const getSettings = async () =>
  Object.fromEntries((await all('SELECT `key`, value FROM settings')).map(r => [r.key, r.value]));

// ---------- 会话 ----------
const SECRET = process.env.SESSION_SECRET ||
  crypto.createHash('sha256').update('ivan-blog:' + (process.env.ADMIN_PASSWORD || ADMIN_PATH)).digest('hex');
const sign = v => crypto.createHmac('sha256', SECRET).update(v).digest('hex');
function sessionUser(req) {
  const c = Object.fromEntries((req.headers.cookie || '').split(';')
    .map(x => { const i = x.indexOf('='); return i < 0 ? [x.trim(), ''] : [x.slice(0, i).trim(), decodeURIComponent(x.slice(i + 1).trim())]; })
    .filter(x => x[0]));
  const [userB64, exp, sig] = (c.ivan_session || '').split('.');
  if (!userB64 || !exp || !sig || +exp < Date.now()) return null;
  const expect = sign(userB64 + '.' + exp);
  if (sig.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
  try { return Buffer.from(userB64, 'base64url').toString(); } catch { return null; }
}
async function authedUser(req) {
  const username = sessionUser(req);
  if (!username) return null;
  return one('SELECT id, username FROM users WHERE username = ?', [username]);
}
function clientIp(req) {
  if (process.env.TRUST_PROXY === '1') {
    // Cloudflare/反代下优先取真实访客 IP 头，XFF 首段可能轮换导致限流失效
    const real = req.headers['cf-connecting-ip'] || req.headers['x-real-ip'];
    if (real) return String(real).split(',')[0].trim().slice(0, 64);
    if (req.headers['x-forwarded-for'])
      return String(req.headers['x-forwarded-for']).split(',')[0].trim().slice(0, 64);
  }
  return (req.socket.remoteAddress || '').slice(0, 64);
}

// ---------- 登录限流 ----------
const LOGIN_MAX_FAILS = +(process.env.LOGIN_MAX_FAILS || 5);
const LOGIN_WINDOW_MS = +(process.env.LOGIN_WINDOW_MS || 15 * 60 * 1000);
const LOGIN_LOCK_MS = +(process.env.LOGIN_LOCK_MS || 15 * 60 * 1000);
async function loginLock(ip, username) {
  const row = await one('SELECT * FROM login_attempts WHERE ip = ? AND username = ?', [ip, username]);
  if (row && +row.locked_until > Date.now()) return Math.ceil((+row.locked_until - Date.now()) / 1000);
  return 0;
}
async function recordFail(ip, username) {
  const now = Date.now();
  const row = await one('SELECT * FROM login_attempts WHERE ip = ? AND username = ?', [ip, username]);
  let count = 1, windowStart = now;
  if (row && now - +row.window_start < LOGIN_WINDOW_MS) { count = +row.fail_count + 1; windowStart = +row.window_start; }
  const lockedUntil = count >= LOGIN_MAX_FAILS ? now + LOGIN_LOCK_MS : 0;
  if (row) await q('UPDATE login_attempts SET fail_count = ?, window_start = ?, locked_until = ? WHERE id = ?',
    [count, windowStart, lockedUntil, row.id]);
  else await q('INSERT INTO login_attempts (ip, username, fail_count, window_start, locked_until) VALUES (?, ?, ?, ?, ?)',
    [ip, username, count, windowStart, lockedUntil]);
  return lockedUntil ? Math.ceil(LOGIN_LOCK_MS / 1000) : 0;
}

// ---------- 前台渲染（保留原视觉） ----------
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function md(src) {
  let h = esc(src || '');
  h = h.replace(/```([\s\S]*?)```/g, (m, c) => '<pre><code>' + c + '</code></pre>');
  h = h.replace(/^### (.*)$/gm, '<h3>$1</h3>').replace(/^## (.*)$/gm, '<h2>$1</h2>').replace(/^# (.*)$/gm, '<h1>$1</h1>');
  h = h.replace(/!\[([^\]]*)\]\((https?:[^)\s]+|\/[^)\s]+)\)/g, '<img alt="$1" src="$2">');
  h = h.replace(/\[([^\]]+)\]\((https?:[^)\s]+|\/[^)\s]+)\)/g, '<a href="$2">$1</a>');
  h = h.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '<code>$1</code>');
  h = h.replace(/^- (.*)$/gm, '<li>$1</li>');
  h = h.replace(/(<li>.*<\/li>\n?)+/g, m => '<ul>' + m + '</ul>');
  return h.split(/\n{2,}/).map(p => /^<(h\d|pre|ul)/.test(p.trim()) ? p : '<p>' + p.replace(/\n/g, '<br>') + '</p>').join('\n');
}
async function layout(title, body) {
  const s = await getSettings();
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><meta name="description" content="好好睡觉是目前世界的真理。IvanXie 的个人博客。"><link rel="stylesheet" href="/style.css?v=cm1"></head><body>
<header class="nav"><a class="logo" href="/">IvanXie</a><nav><a href="/">首页</a><a href="/blog">博客</a><a href="/works">作品</a><a href="/gallery">相册</a><a href="/guestbook">留言板</a><a href="/about">关于</a></nav></header>
<main>${body}</main><footer>${esc(s.footerNote)}</footer></body></html>`;
}
const dateStr = v => String(v || '').slice(0, 10);
const postCard = p => `<article class="card"><a href="/blog/${encodeURIComponent(p.slug)}">${p.cover ? `<img src="${esc(p.cover)}" alt="">` : ''}<h3>${esc(p.title)}</h3><p>${esc(p.excerpt || '')}</p><small>${esc(dateStr(p.created_at))} ${esc(p.category || '')} ${esc(p.tags || '')} <span class="views">👁 ${Number(p.views) || 0}</span></small></a></article>`;
async function home() {
  const s = await getSettings();
  const posts = await all('SELECT * FROM posts WHERE draft = 0 ORDER BY id DESC LIMIT 6');
  return layout('IvanXie', `<section class="hero"><div class="aurora" data-fx="aurora" aria-hidden="true"><span class="blob a"></span><span class="blob b"></span><span class="blob c"></span><span class="stars"></span></div>
<script>(function(){var fx=['aurora','nebula','deepsea'];var el=document.querySelector('.aurora');if(el)el.dataset.fx=fx[Math.floor(Math.random()*fx.length)];})();</script>
<div class="hero-in"><p class="eyebrow">${esc(s.heroEyebrow)}</p><h1>${esc(s.heroLine1)}<br>${esc(s.heroLine2)}<span class="accent">${esc(s.heroHighlight)}</span></h1>
<p class="en">“${esc(s.heroSubtitleEn)}”</p><div class="cta"><a class="btn" href="/blog">读博客</a><a class="btn ghost" href="/works">看作品</a></div></div></section>
<section class="wrap"><h2>最新文章</h2><p class="muted">${esc(s.blogIntro)}</p>${posts.length ? `<div class="grid">${posts.map(postCard).join('')}</div>` : '<p class="empty">还没有文章，敬请期待。</p>'}</section>`);
}

// ---------- 留言板 ----------
const ipHash = req => crypto.createHash('sha256')
  .update(clientIp(req) + '|' + (req.headers['user-agent'] || '')).digest('hex');
const subnetHash = req => {
  // 出口 IP 可能在同一网段内轮换，网段+UA 做第二道限流
  let ip = clientIp(req);
  const m = ip.match(/^(\d+\.\d+\.\d+)\.\d+$/);
  if (m) ip = m[1] + '.0/24';
  return crypto.createHash('sha256').update(ip + '|' + (req.headers['user-agent'] || '')).digest('hex');
};
const charLen = s => [...String(s)].length;
async function guestbookList(postSlug = '') {
  return all('SELECT id, nickname, content, post_slug, created_at FROM messages WHERE status = 1 AND post_slug = ? ORDER BY id DESC LIMIT 100',
    [postSlug || '']);
}
async function guestbookApi(req, res, url) {
  if (req.method === 'GET')
    return json(res, 200, await guestbookList(url ? (url.searchParams.get('post') || '') : ''));
  if (req.method !== 'POST') return json(res, 405, { error: '方法不允许' });
  const b = await readBody(req).catch(() => null);
  if (!b) return json(res, 400, { error: '请求不合法' });
  if (String(b.website || '').trim()) return json(res, 400, { error: '请求不合法' }); // 蜜罐
  const nickname = String(b.nickname || '').trim() || '游客';
  const content = String(b.content || '').trim();
  if (charLen(nickname) > 20) return json(res, 400, { error: '昵称不能超过 20 字' });
  if (charLen(content) < 1 || charLen(content) > 500) return json(res, 400, { error: '留言需 1-500 字' });
  if ((content.match(/https?:\/\/|www\./gi) || []).length > 2) return json(res, 400, { error: '留言里链接太多了' });
  const postSlug = String(b.post_slug || '').trim().slice(0, 255);
  if (postSlug && !(await one('SELECT id FROM posts WHERE slug = ? AND draft = 0', [postSlug])))
    return json(res, 400, { error: '文章不存在' });
  const hash = ipHash(req), now = Date.now();
  const recent = await all('SELECT content, created_ts FROM messages WHERE ip_hash = ? AND created_ts > ? ORDER BY id DESC',
    [hash, now - 10 * 60 * 1000]);
  if (recent.some(m => m.content === content)) return json(res, 409, { error: '这条留言刚发过啦' });
  if (recent.length && now - Number(recent[0].created_ts) < 10 * 1000)
    return json(res, 429, { error: '发得太快啦，歇 10 秒再来' }, { 'Retry-After': '10' });
  if (recent.filter(m => now - Number(m.created_ts) < 60 * 1000).length >= 5)
    return json(res, 429, { error: '一分钟最多留 5 条，歇一会儿吧' }, { 'Retry-After': '60' });
  const sub = subnetHash(req);
  const subRecent = await all('SELECT created_ts FROM messages WHERE subnet_hash = ? AND created_ts > ?',
    [sub, now - 60 * 1000]);
  if (subRecent.length >= 8)
    return json(res, 429, { error: '留言太频繁啦，歇一会儿吧' }, { 'Retry-After': '60' });
  const r = await q('INSERT INTO messages (nickname, content, ip_hash, subnet_hash, post_slug, status, created_ts) VALUES (?, ?, ?, ?, ?, 1, ?)',
    [nickname, content, hash, sub, postSlug, now]);
  const row = await one('SELECT id, nickname, content, post_slug, created_at FROM messages WHERE id = ?', [r.insertId]);
  return json(res, 200, { ok: true, message: row });
}
const GB_EMOJIS = ['😀','😂','🥰','😎','🤔','👍','❤️','🎉','🌙','⭐','🍵','🐱'];
const msgItem = m => `<article class="msg"><div class="msg-head"><b>${esc(m.nickname)}</b><small>${esc(String(m.created_at || '').slice(0, 16))}</small></div><p>${esc(m.content).replace(/\n/g, '<br>')}</p></article>`;
// 留言板与文章评论共用：postSlug 为空=留言板，非空=该文章评论
async function messageSection(postSlug = '') {
  const msgs = await guestbookList(postSlug);
  const isComment = !!postSlug;
  return `<form class="gb-form" id="gbForm">
  <input id="gbNick" type="text" maxlength="20" placeholder="昵称（可选，不填就是游客）" autocomplete="nickname">
  <textarea id="gbContent" maxlength="500" rows="4" placeholder="${isComment ? '看完想说什么，写下来…' : '写点什么…'}（1-500 字）" required></textarea>
  <input id="gbWebsite" type="text" name="website" tabindex="-1" autocomplete="off" aria-hidden="true" style="position:absolute;left:-9999px;opacity:0;height:0">
  <div class="gb-bar"><div class="gb-emoji">${GB_EMOJIS.map(e => `<button type="button" class="emoji" data-e="${e}">${e}</button>`).join('')}</div>
  <span class="gb-count" id="gbCount">0/500</span><button class="btn gb-submit" type="submit">${isComment ? '评论' : '留言'}</button></div>
  <p class="gb-tip" id="gbTip"></p>
</form>
<div class="msg-list" id="msgList">${msgs.length ? msgs.map(msgItem).join('') : `<p class="empty">${isComment ? '还没有评论，来坐第一排。' : '还没有留言，来坐第一排。'}</p>`}</div>
<script>
(function(){
  var POST_SLUG=${JSON.stringify(postSlug)};
  var ta=document.getElementById('gbContent'),tip=document.getElementById('gbTip'),count=document.getElementById('gbCount');
  ta.addEventListener('input',function(){count.textContent=[...ta.value].length+'/500';});
  document.querySelectorAll('.emoji').forEach(function(b){b.addEventListener('click',function(){
    var s=ta.selectionStart||ta.value.length,e=ta.selectionEnd||s;
    ta.value=ta.value.slice(0,s)+b.dataset.e+ta.value.slice(e);
    ta.focus();ta.selectionStart=ta.selectionEnd=s+b.dataset.e.length;
    count.textContent=[...ta.value].length+'/500';});});
  function escHtml(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
  document.getElementById('gbForm').addEventListener('submit',async function(ev){
    ev.preventDefault();tip.textContent='';
    try{
      var r=await fetch('/api/guestbook',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({nickname:document.getElementById('gbNick').value,content:ta.value,
          post_slug:POST_SLUG,website:document.getElementById('gbWebsite').value})});
      var d=await r.json().catch(function(){return{};});
      if(!r.ok)throw new Error(d.error||'发送失败');
      ta.value='';count.textContent='0/500';tip.textContent=(POST_SLUG?'评论':'留言')+'成功 🎉';
      var list=await (await fetch('/api/guestbook'+(POST_SLUG?'?post='+encodeURIComponent(POST_SLUG):''))).json();
      document.getElementById('msgList').innerHTML=list.map(function(m){
        return '<article class="msg"><div class="msg-head"><b>'+escHtml(m.nickname)+'</b><small>'+
          escHtml(String(m.created_at||'').slice(0,16))+'</small></div><p>'+
          escHtml(m.content).replace(/\\n/g,'<br>')+'</p></article>';}).join('');
    }catch(e){tip.textContent=e.message;}
  });
})();
</script>`;
}
async function guestbookPage() {
  return layout('留言板 · IvanXie', `<section class="wrap page guestbook"><h1>留言板</h1>
<p class="muted">路过打个招呼吧，不用登录。好好说话，晚安好梦 🌙</p>
${await messageSection('')}</section>`);
}

// ---------- HTTP 基础 ----------
const BASE_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()' };
function send(res, code, type, body, extra = {}) {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', ...BASE_HEADERS, ...extra });
  res.end(body);
}
const json = (res, code, obj, extra) => send(res, code, 'application/json; charset=utf-8', JSON.stringify(obj), extra);
const ADMIN_HEADERS = { 'X-Robots-Tag': 'noindex, nofollow', 'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" };
function readBody(req) {
  return new Promise((resolve, reject) => {
    let n = 0; const chunks = [];
    req.on('data', c => { n += c.length; if (n > 12 * 1024 * 1024) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
const slugify = t => String(t || 'post').trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || ('post-' + Date.now());
const safeUrl = u => { u = String(u || '').trim(); return /^(https?:\/\/|\/uploads\/)/.test(u) ? u : ''; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- 后台 API（挂在隐藏路径下） ----------
async function adminApi(req, res, url) {
  const route = url.pathname.slice(ADMIN_API.length); // /login /me /settings ...
  if (route === '/login' && req.method === 'POST') {
    const b = await readBody(req).catch(() => ({}));
    const username = String(b.username || '').trim().toLowerCase().slice(0, 100);
    const ip = clientIp(req);
    const locked = await loginLock(ip, username);
    if (locked) return json(res, 429, { error: `尝试次数过多，请 ${Math.ceil(locked / 60)} 分钟后再试` },
      { ...ADMIN_HEADERS, 'Retry-After': String(locked) });
    const user = username ? await one('SELECT * FROM users WHERE username = ?', [username]) : null;
    const ok = verifyPassword(b.password || '', user ? user.password_hash : DUMMY_HASH) && !!user;
    if (!ok) {
      const lockSec = await recordFail(ip, username);
      await sleep(300);
      if (lockSec) return json(res, 429, { error: `尝试次数过多，请 ${Math.ceil(lockSec / 60)} 分钟后再试` },
        { ...ADMIN_HEADERS, 'Retry-After': String(lockSec) });
      return json(res, 401, { error: '账号或密码错误' }, ADMIN_HEADERS);
    }
    await q('DELETE FROM login_attempts WHERE ip = ? AND username = ?', [ip, username]);
    const exp = String(Date.now() + 7 * 864e5);
    const userB64 = Buffer.from(username).toString('base64url');
    const secure = (req.headers['x-forwarded-proto'] === 'https') ? '; Secure' : '';
    res.writeHead(200, { 'Content-Type': 'application/json', ...BASE_HEADERS, ...ADMIN_HEADERS,
      'Set-Cookie': `ivan_session=${userB64}.${exp}.${sign(userB64 + '.' + exp)}; HttpOnly; Path=${ADMIN_PATH}; SameSite=Strict; Max-Age=604800${secure}` });
    return res.end(JSON.stringify({ ok: true, username }));
  }
  if (route === '/logout' && req.method === 'POST') {
    res.writeHead(200, { 'Content-Type': 'application/json', ...BASE_HEADERS, ...ADMIN_HEADERS,
      'Set-Cookie': `ivan_session=; HttpOnly; Path=${ADMIN_PATH}; SameSite=Strict; Max-Age=0` });
    return res.end('{"ok":true}');
  }
  const user = await authedUser(req);
  if (!user) return json(res, 401, { error: '未登录' }, ADMIN_HEADERS);
  // CSRF：写操作必须带自定义头（跨站表单带不了）+ Origin 同源校验
  if (['POST', 'PUT', 'DELETE'].includes(req.method)) {
    if (req.headers['x-ivan-admin'] !== '1') return json(res, 403, { error: '请求不合法' }, ADMIN_HEADERS);
    const origin = req.headers.origin;
    if (origin) {
      // 反代（Altare/Cloudflare）后 Host 可能是内网地址，公开域名在 X-Forwarded-Host
      const hosts = [req.headers.host];
      if (process.env.TRUST_PROXY === '1' && req.headers['x-forwarded-host'])
        hosts.push(String(req.headers['x-forwarded-host']).split(',')[0].trim());
      let originHost = '';
      try { originHost = new URL(origin).host; } catch {}
      if (!hosts.includes(originHost)) return json(res, 403, { error: '请求不合法' }, ADMIN_HEADERS);
    }
  }
  const b = ['POST', 'PUT', 'DELETE'].includes(req.method) ? await readBody(req).catch(() => ({})) : {};
  const J = (code, obj) => json(res, code, obj, ADMIN_HEADERS);

  if (route === '/me') {
    const c = async sql => Number((await one(sql)).n);
    return J(200, { ok: true, username: user.username, db: DB_KIND, counts: {
      posts: await c('SELECT COUNT(*) AS n FROM posts WHERE draft = 0'),
      drafts: await c('SELECT COUNT(*) AS n FROM posts WHERE draft = 1'),
      works: await c('SELECT COUNT(*) AS n FROM works'),
      photos: await c('SELECT COUNT(*) AS n FROM photos'),
      messages: await c('SELECT COUNT(*) AS n FROM messages') } });
  }
  if (route === '/change-password' && req.method === 'POST') {
    const row = await one('SELECT * FROM users WHERE id = ?', [user.id]);
    if (!verifyPassword(b.currentPassword || '', row.password_hash)) return J(401, { error: '当前密码错误' });
    if (String(b.newPassword || '').length < 10) return J(400, { error: '新密码至少 10 位' });
    await q('UPDATE users SET password_hash = ? WHERE id = ?', [hashPassword(b.newPassword), user.id]);
    return J(200, { ok: true });
  }
  if (route === '/settings' && req.method === 'GET') return J(200, await getSettings());
  if (route === '/settings' && req.method === 'PUT') {
    for (const k of Object.keys(DEFAULTS)) if (k in b) {
      if (MYSQL) await q('INSERT INTO settings (`key`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)', [k, String(b[k])]);
      else await q('INSERT INTO settings (`key`, value) VALUES (?, ?) ON CONFLICT(`key`) DO UPDATE SET value = excluded.value', [k, String(b[k])]);
    }
    return J(200, await getSettings());
  }
  if (route === '/posts' && req.method === 'GET') return J(200, await all('SELECT * FROM posts ORDER BY id DESC'));
  if (route === '/posts' && req.method === 'POST') {
    if (!String(b.title || '').trim()) return J(400, { error: '标题不能为空' });
    let slug = slugify(b.slug || b.title); const base = slug; let i = 2;
    while (await one('SELECT id FROM posts WHERE slug = ? AND id <> ?', [slug, b.id || 0])) slug = base + '-' + (i++);
    const vals = [slug, String(b.title), b.excerpt || '', b.category || '', b.tags || '', safeUrl(b.cover), b.body || '', b.draft ? 1 : 0];
    if (b.id) { await q('UPDATE posts SET slug=?,title=?,excerpt=?,category=?,tags=?,cover=?,body=?,draft=? WHERE id=?', [...vals, b.id]); return J(200, { id: b.id, slug }); }
    const r = await q('INSERT INTO posts (slug,title,excerpt,category,tags,cover,body,draft) VALUES (?,?,?,?,?,?,?,?)', vals);
    return J(200, { id: r.insertId, slug });
  }
  if (route === '/posts' && req.method === 'DELETE') { await q('DELETE FROM posts WHERE id = ?', [b.id]); return J(200, { ok: true }); }
  for (const table of ['works', 'photos']) {
    if (route === '/' + table && req.method === 'GET') return J(200, await all(`SELECT * FROM ${table} ORDER BY sort, id DESC`));
    if (route === '/' + table && req.method === 'POST') {
      if (table === 'works') {
        if (!String(b.title || '').trim()) return J(400, { error: '名称不能为空' });
        if (b.id) await q('UPDATE works SET title=?,description=?,cover=?,link=? WHERE id=?', [b.title, b.description || '', safeUrl(b.cover), safeUrl(b.link), b.id]);
        else await q('INSERT INTO works (title,description,cover,link) VALUES (?,?,?,?)', [b.title, b.description || '', safeUrl(b.cover), safeUrl(b.link)]);
      } else {
        if (!safeUrl(b.url)) return J(400, { error: '照片地址不合法' });
        if (b.id) await q('UPDATE photos SET title=?,caption=?,url=? WHERE id=?', [b.title || '', b.caption || '', safeUrl(b.url), b.id]);
        else await q('INSERT INTO photos (title,caption,url) VALUES (?,?,?)', [b.title || '', b.caption || '', safeUrl(b.url)]);
      }
      return J(200, { ok: true });
    }
    if (route === '/' + table && req.method === 'DELETE') { await q(`DELETE FROM ${table} WHERE id = ?`, [b.id]); return J(200, { ok: true }); }
  }
  if (route === '/messages' && req.method === 'GET')
    return J(200, await all('SELECT id, nickname, content, post_slug, status, created_at FROM messages ORDER BY id DESC LIMIT 200'));
  if (route === '/messages' && req.method === 'DELETE') { await q('DELETE FROM messages WHERE id = ?', [b.id]); return J(200, { ok: true }); }
  if (route === '/upload' && req.method === 'POST') {
    const m = /^data:image\/(png|jpe?g|webp|gif);base64,(.+)$/.exec(b.dataUrl || '');
    if (!m) return J(400, { error: '只支持图片' });
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > 8 * 1024 * 1024) return J(400, { error: '图片不能超过 8MB' });
    const magic = { png: [0x89, 0x50, 0x4e, 0x47], jpg: [0xff, 0xd8, 0xff], gif: [0x47, 0x49, 0x46] };
    const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
    if (magic[ext] && !magic[ext].every((v, idx) => buf[idx] === v)) return J(400, { error: '图片格式不正确' });
    if (ext === 'webp' && buf.toString('ascii', 0, 4) !== 'RIFF') return J(400, { error: '图片格式不正确' });
    const name = Date.now() + '-' + crypto.randomBytes(6).toString('hex') + '.' + ext;
    fs.writeFileSync(path.join(UPLOAD_DIR, name), buf);
    return J(200, { url: '/uploads/' + name });
  }
  return J(404, { error: 'not found' });
}

const MIME = { '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const notFound = async res => send(res, 404, 'text/html; charset=utf-8',
  await layout('404', '<section class="wrap page"><h1>404</h1></section>'));

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const p = decodeURIComponent(url.pathname);
    // 隐藏后台（页面 + API 都在随机路径下；/admin、/api 一律 404，不暴露）
    if (p === ADMIN_PATH || p === ADMIN_PATH + '/')
      return send(res, 200, 'text/html; charset=utf-8',
        fs.readFileSync(path.join(__dirname, 'public', 'admin.html')), ADMIN_HEADERS);
    if (p.startsWith(ADMIN_API + '/')) return await adminApi(req, res, url);
    if (p === '/robots.txt') return send(res, 200, 'text/plain', 'User-agent: *\nAllow: /\n');
    if (p === '/') return send(res, 200, 'text/html; charset=utf-8', await home());
    if (p === '/blog') {
      const posts = await all('SELECT * FROM posts WHERE draft = 0 ORDER BY id DESC');
      const s = await getSettings();
      return send(res, 200, 'text/html; charset=utf-8', await layout('博客 · IvanXie',
        `<section class="wrap page"><h1>博客</h1><p class="muted">${esc(s.blogIntro)}</p>${posts.length ? `<div class="grid">${posts.map(postCard).join('')}</div>` : '<p class="empty">还没有文章，敬请期待。</p>'}</section>`));
    }
    if (p.startsWith('/blog/')) {
      const post = await one('SELECT * FROM posts WHERE slug = ? AND draft = 0', [p.slice(6)]);
      if (!post) return notFound(res);
      await q('UPDATE posts SET views = COALESCE(views, 0) + 1 WHERE id = ?', [post.id]);
      post.views = (Number(post.views) || 0) + 1;
      return send(res, 200, 'text/html; charset=utf-8', await layout(post.title + ' · IvanXie',
        `<article class="wrap page article"><h1>${esc(post.title)}</h1><p class="muted">${esc(dateStr(post.created_at))} ${esc(post.category || '')} ${esc(post.tags || '')} <span class="views">👁 ${post.views}</span></p>${post.cover ? `<img class="cover" src="${esc(post.cover)}">` : ''}${md(post.body)}
<section class="comments"><h2>评论</h2><p class="muted">不用登录，看完想说什么就写下来。</p>${await messageSection(post.slug)}</section></article>`));
    }
    if (p === '/works') {
      const w = await all('SELECT * FROM works ORDER BY sort, id DESC');
      return send(res, 200, 'text/html; charset=utf-8', await layout('作品 · IvanXie',
        `<section class="wrap page"><h1>作品</h1>${w.length ? `<div class="grid">${w.map(x => `<article class="card">${x.cover ? `<img src="${esc(x.cover)}">` : ''}<h3>${esc(x.title)}</h3><p>${esc(x.description)}</p>${x.link ? `<a href="${esc(x.link)}">查看 →</a>` : ''}</article>`).join('')}</div>` : '<p class="empty">还没有作品，敬请期待。</p>'}</section>`));
    }
    if (p === '/gallery') {
      const w = await all('SELECT * FROM photos ORDER BY sort, id DESC');
      return send(res, 200, 'text/html; charset=utf-8', await layout('相册 · IvanXie',
        `<section class="wrap page"><h1>相册</h1>${w.length ? `<div class="grid photos">${w.map(x => `<figure class="card"><img src="${esc(x.url)}"><figcaption>${esc(x.title)} ${esc(x.caption)}</figcaption></figure>`).join('')}</div>` : '<p class="empty">还没有照片，敬请期待。</p>'}</section>`));
    }
    if (p === '/guestbook') return send(res, 200, 'text/html; charset=utf-8', await guestbookPage());
    if (p === '/api/guestbook') return await guestbookApi(req, res, url);
    if (p === '/about') {
      const s = await getSettings();
      return send(res, 200, 'text/html; charset=utf-8', await layout('关于 · IvanXie',
        `<section class="wrap page article"><h1>${esc(s.aboutTitle)}</h1><p class="subtitle">${esc(s.aboutSubtitle)}</p>${md(s.aboutBody)}<p class="en">“${esc(s.heroSubtitleEn)}”</p></section>`));
    }
    if (p.startsWith('/uploads/')) {
      const f = path.join(UPLOAD_DIR, path.basename(p));
      if (!fs.existsSync(f)) return send(res, 404, 'text/plain', '404');
      res.writeHead(200, { 'Content-Type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'public,max-age=31536000,immutable', ...BASE_HEADERS });
      return fs.createReadStream(f).pipe(res);
    }
    if (p === '/style.css') {
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', ...BASE_HEADERS });
      return fs.createReadStream(path.join(__dirname, 'public', 'style.css')).pipe(res);
    }
    return notFound(res);
  } catch (e) {
    console.error(e);
    return json(res, 500, { error: '服务器错误' });
  }
});

initDb()
  .then(() => server.listen(PORT, () =>
    console.log(`[ivan-blog] listening on ${PORT}, db=${DB_KIND}, admin=${ADMIN_PATH}, data=${DATA_DIR}`)))
  .catch(e => { console.error('[ivan-blog] 数据库初始化失败:', e.message); process.exit(1); });
