'use strict';
/* 本地冒烟测试：SQLite 兼容层（无 MYSQL_* 环境时）。用法 node tests/smoke.js */
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net');

const ADMIN = '/ivan-6809d03d63aa';
const USER = 'ivan', PW = 'test-password-123', PW2 = 'new-password-456';
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' ' + extra : ''));
  cond ? pass++ : fail++;
};
const freePort = () => new Promise(r => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });

(async () => {
  const port = await freePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ivan-blog-test-'));
  const base = `http://127.0.0.1:${port}`;
  const env = { ...process.env, PORT: String(port), DATA_DIR: dataDir,
    ADMIN_USERNAME: USER, ADMIN_PASSWORD: PW, SESSION_SECRET: 'smoke-secret' };
  delete env.MYSQL_HOST; delete env.DATABASE_URL; delete env.ADMIN_PATH;
  const proc = spawn('node', [path.join(__dirname, '..', 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  proc.stdout.on('data', d => log += d); proc.stderr.on('data', d => log += d);
  const cleanup = () => { proc.kill(); fs.rmSync(dataDir, { recursive: true, force: true }); };
  try {
    for (let i = 0; i < 50; i++) {
      try { const r = await fetch(base + '/'); if (r.ok) break; } catch {}
      await new Promise(r => setTimeout(r, 200));
    }
    const get = async p => { const r = await fetch(base + p); return { status: r.status, headers: r.headers, text: await r.text() }; };

    // 前台与隐藏
    let r = await get('/');
    check('首页 200 含大字', r.status === 200 && r.text.includes('好好睡觉') && r.text.includes('Sleep well'));
    check('首页无后台入口', !r.text.includes(ADMIN) && !r.text.includes('/admin'));
    r = await get('/admin'); check('/admin 404', r.status === 404);
    r = await get('/admin/'); check('/admin/ 404', r.status === 404);
    let rr = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    check('旧 /api/login 404', rr.status === 404);
    r = await get('/robots.txt');
    check('robots 不泄露隐藏路径', r.status === 200 && !r.text.includes(ADMIN));
    r = await get(ADMIN);
    check('隐藏后台 200 Carbon 登录页', r.status === 200 && r.text.includes('Ivan Console') && r.text.includes('账号'));
    check('后台 noindex 头', (r.headers.get('x-robots-tag') || '').includes('noindex') && r.text.includes('noindex'));
    check('后台 Carbon 色板/字体栈', r.text.includes('#0f62fe') && r.text.includes('IBM Plex Sans') && r.text.includes('#161616'));

    // 未登录 API 拒绝
    rr = await fetch(base + ADMIN + '/api/me');
    check('未登录 /me 401', rr.status === 401);

    // 登录（错账号/错密码统一提示）
    const login = async (u, p) => {
      const res = await fetch(base + ADMIN + '/api/login', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) });
      return { status: res.status, cookie: (res.headers.get('set-cookie') || '').split(';')[0],
        body: await res.json().catch(() => ({})) };
    };
    let l = await login(USER, 'wrong');
    check('错密码 401 通用提示', l.status === 401 && l.body.error === '账号或密码错误');
    l = await login('nobody', PW);
    check('错账号 401 通用提示', l.status === 401 && l.body.error === '账号或密码错误');
    l = await login(USER, PW);
    check('账号密码登录成功', l.status === 200 && l.cookie.startsWith('ivan_session='));
    const cookie = l.cookie;
    const api = async (p, opt = {}) => {
      const res = await fetch(base + ADMIN + '/api' + p, { ...opt,
        headers: { 'Content-Type': 'application/json', 'X-Ivan-Admin': '1', Cookie: cookie, ...(opt.headers || {}) } });
      return { status: res.status, body: await res.json().catch(() => ({})) };
    };
    let a = await api('/me');
    check('/me 返回用户与数据库类型', a.status === 200 && a.body.username === USER && a.body.db === 'sqlite-dev', JSON.stringify(a.body));

    // CSRF：无自定义头写操作拒绝
    rr = await fetch(base + ADMIN + '/api/settings', { method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: '{}' });
    check('无 CSRF 头写操作 403', rr.status === 403);

    // 改大字立即生效
    a = await api('/settings');
    const settings = { ...a.body, heroLine1: '今晚早点睡' };
    a = await api('/settings', { method: 'PUT', body: JSON.stringify(settings) });
    check('保存设置', a.status === 200);
    r = await get('/');
    check('改大字首页立即生效', r.text.includes('今晚早点睡'));

    // 发公开文章 + 草稿
    a = await api('/posts', { method: 'POST', body: JSON.stringify({ title: '测试公开文章', category: '技术', tags: 'test', excerpt: '摘要', body: '# 标题\n正文 **粗体**', draft: false }) });
    check('发公开文章', a.status === 200 && a.body.slug);
    const slug = a.body.slug;
    a = await api('/posts', { method: 'POST', body: JSON.stringify({ title: '测试草稿文章', body: '秘密', draft: true }) });
    check('发草稿', a.status === 200);
    r = await get('/blog');
    check('博客列表含公开不含草稿', r.text.includes('测试公开文章') && !r.text.includes('测试草稿文章'));
    r = await get('/blog/' + encodeURIComponent(slug));
    check('文章页 Markdown 渲染', r.status === 200 && r.text.includes('<strong>粗体</strong>'));

    // 作品 / 相册 / 上传
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
    a = await api('/upload', { method: 'POST', body: JSON.stringify({ dataUrl: png }) });
    check('图片上传', a.status === 200 && a.body.url.startsWith('/uploads/'));
    const imgUrl = a.body.url;
    r = await get(imgUrl); check('上传图片可访问', r.status === 200);
    a = await api('/upload', { method: 'POST', body: JSON.stringify({ dataUrl: 'data:image/png;base64,aGVsbG8=' }) });
    check('伪造图片拒绝', a.status === 400);
    a = await api('/works', { method: 'POST', body: JSON.stringify({ title: '测试作品', description: '介绍', cover: imgUrl, link: 'https://example.com' }) });
    check('保存作品', a.status === 200);
    a = await api('/photos', { method: 'POST', body: JSON.stringify({ url: imgUrl, title: '测试照片', caption: '说明' }) });
    check('保存照片', a.status === 200);
    r = await get('/works'); check('作品页立即生效', r.text.includes('测试作品'));
    r = await get('/gallery'); check('相册页立即生效', r.text.includes('测试照片'));
    r = await get('/about'); check('关于页', r.status === 200 && r.text.includes('AI 时代的程序员'));

    // 改密码
    a = await api('/change-password', { method: 'POST', body: JSON.stringify({ currentPassword: 'wrong', newPassword: PW2 }) });
    check('改密码验当前密码', a.status === 401);
    a = await api('/change-password', { method: 'POST', body: JSON.stringify({ currentPassword: PW, newPassword: 'short' }) });
    check('新密码长度校验', a.status === 400);
    a = await api('/change-password', { method: 'POST', body: JSON.stringify({ currentPassword: PW, newPassword: PW2 }) });
    check('改密码成功', a.status === 200);

    // 退出 + 旧密码失效 + 新密码登录
    rr = await fetch(base + ADMIN + '/api/logout', { method: 'POST', headers: { Cookie: cookie } });
    check('退出登录', rr.status === 200);
    l = await login(USER, PW); check('旧密码失效', l.status === 401);
    l = await login(USER, PW2); check('新密码登录', l.status === 200);

    // 登录限流：连续错 5 次锁定
    let statuses = [];
    for (let i = 0; i < 5; i++) statuses.push((await login(USER, 'brute-' + i)).status);
    check('连续错密码触发限流 429', statuses[4] === 429, statuses.join(','));
    l = await login(USER, PW2);
    check('锁定期间正确密码也 429', l.status === 429);

    console.log(`\n${pass} passed, ${fail} failed`);
    if (fail) console.log('--- server log ---\n' + log);
    process.exitCode = fail ? 1 : 0;
  } finally { cleanup(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
