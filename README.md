# Ivan Blog（动态版）

Node 24 + MySQL，单容器。文章/作品/相册/站点设置/管理员账号存 MySQL，
图片存 `DATA_DIR/uploads`，后台保存立即生效，无需构建、无需重新部署。
后台遵循 IBM Carbon Design System（Gray 100 深色主题、方角、Blue 60、
IBM Plex Sans 字体栈、UI Shell 顶栏 + 侧边导航、Data Table / Tag / Inline Notification）。

## 后台（隐藏路径 + 账号密码）

- 后台路径：默认 `/ivan-6809d03d63aa`（随机后缀，可用 `ADMIN_PATH` 环境变量改，
  改完重启生效；不要把路径公开到页面/robots 里）
- `/admin`、旧 `/api/*` 一律 404；前台无后台入口
- 后台页带 `noindex`（meta + `X-Robots-Tag` 头）；`robots.txt` 故意不写隐藏路径，避免泄露
- 登录：账号 + 密码。密码以 scrypt 哈希存 `users` 表，不存明文
- 防爆破：同一 IP + 账号 15 分钟内错 5 次锁定 15 分钟（429 + Retry-After），
  错账号/错密码统一提示；会话 cookie HttpOnly + SameSite=Strict，写操作需 CSRF 自定义头
- 后台可改密码（账户安全页）；首次启动用 `ADMIN_USERNAME`/`ADMIN_PASSWORD` 种账号，
  之后以数据库为准，改环境变量不会覆盖已改的密码

## 环境变量

| 变量 | 说明 |
|---|---|
| `MYSQL_HOST` / `MYSQL_PORT` / `MYSQL_USER` / `MYSQL_PASSWORD` / `MYSQL_DATABASE` | MySQL 连接（Altare 免费 MySQL 额度，部署时注入） |
| `DATABASE_URL` | 或用 `mysql://user:pass@host:3306/dbname` 一条搞定 |
| `MYSQL_SSL=1` | MySQL 需要 TLS 时开启 |
| `ADMIN_USERNAME` | 首次种账号的用户名，默认 `ivan` |
| `ADMIN_PASSWORD` | 首次种账号的密码（必填，仅首次；之后后台改） |
| `ADMIN_PATH` | 隐藏后台路径，默认 `/ivan-6809d03d63aa` |
| `SESSION_SECRET` | 会话签名密钥，建议设置随机长串 |
| `PORT` | 默认 3000，容器内 80 |
| `DATA_DIR` | 上传图片目录，容器内 `/data`（需持久卷） |
| `TRUST_PROXY=1` | 在 Cloudflare 等反代后开启，才能按真实 IP 限流 |
| `LOGIN_MAX_FAILS` / `LOGIN_WINDOW_MS` / `LOGIN_LOCK_MS` | 限流参数，默认 5 次 / 15 分钟 / 锁 15 分钟 |

未设置 `MYSQL_HOST`/`DATABASE_URL` 时自动用 SQLite 兼容层（仅本地开发验证，
启动日志会警告，后台概览显示「SQLite 开发模式」；接上 MySQL 显示「MySQL」）。
设置了 MySQL 但连不上会直接退出报错，不会悄悄降级。

## 本地运行与测试

```bash
npm install
ADMIN_PASSWORD=<首次密码> node server.js
node tests/smoke.js   # 37 项冒烟：隐藏路径、登录、限流、改大字、发文章/草稿、上传、改密码
```

## Altare 部署

- 镜像：`docker build -t ivan-blog .`
- 先在 Altare 开免费 MySQL，把连接信息注入上述环境变量（不要写进代码/仓库）
- `DATA_DIR=/data` 必须挂持久卷，否则容器重建后上传图片丢失（文章等在 MySQL 里不受影响）
- 当前是 HTTP + 高位端口：登录密码传输不加密。绑域名 + Cloudflare HTTPS 后解决，
  届时设 `TRUST_PROXY=1`；HTTPS 下会话 cookie 自动加 `Secure`

## 功能

- 前台：首页大字/随机极光特效（极光/星云/深海）、博客、作品、相册、关于（视觉与静态版一致）
- 后台：概览统计、站点设置、文章（公开/草稿、Markdown、封面上传）、作品、相册、改密码
