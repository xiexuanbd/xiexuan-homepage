# Ivan 博客后台登录安全方案

> 角色：出木杉（技术顾问）｜适用：动态博客后台（Node + MySQL，Altare 部署）
> 原则：隐藏路径只防扫描，不当安全边界；真正防线是 HTTPS + 强密码哈希 + 限流 + 会话 + CSRF。没有 HTTPS，不开放正式后台公网登录。

## 1. 威胁模型

| 威胁 | 对策（本文对应章节） |
|---|---|
| 扫描器猜 `/admin`、`/login` | 隐藏随机路径、统一 404（§6） |
| 密码爆破 / 撞库 | scrypt 哈希、IP+账号限流锁定、强密码（§2、§4） |
| 数据库泄露后离线破解 | 独立盐 + 慢哈希、参数化查询（§2） |
| 会话劫持 / 伪造 | HMAC 签名、HttpOnly/Secure/SameSite、过期（§3） |
| CSRF 跨站写操作 | 自定义头 + Origin 校验 + SameSite=Strict（§5） |
| 中间人窃听账号密码 | 强制 HTTPS，HTTP 下不登录（§7） |
| 账号枚举（试探账号是否存在） | 统一错误提示 + dummy 哈希等时校验（§2、§4） |

## 2. 账号与密码哈希

- **账号**：`users` 表（`username` 唯一、`password_hash`），账号名不用 `admin`/`root` 等常见名；默认 `ivan`，可由 `ADMIN_USERNAME` 改。单管理员，不开放注册。
- **哈希算法**：Node 内置 `crypto.scrypt`（零依赖，Altare 单容器友好），参数 `N=16384, r=8, p=1`，16 字节随机盐，64 字节输出。存储格式自描述，便于将来升级参数：
  `scrypt$16384$8$1$<salt-b64>$<hash-b64>`
  - 禁止明文、禁止普通 SHA-256/MD5（太快，可 GPU 离线爆破）。
  - 后续可升 `N=32768` 或换 Argon2id；校验时按存储串里的参数算，登录成功后顺带用新参数重哈希（渐进升级）。
- **校验**：`crypto.timingSafeEqual` 常量时间比较；账号不存在时也对固定 dummy 哈希做一次完整 scrypt 校验，响应时间与错误文案一致（统一「账号或密码错误」），防账号枚举与时序侧信道。
- **初始管理员**：首次启动、库中无账号时，用环境变量 `ADMIN_USERNAME` / `ADMIN_PASSWORD` 种入（只存哈希）。种入后**立即从部署环境删除 `ADMIN_PASSWORD` 明文**；无账号且未设变量时拒绝登录并打错误日志，禁止默认密码。
- **改密码**：后台内改密必须先验当前密码；新密码至少 10 位（建议 14 位以上口令短语）。改密后应使其他会话失效（见 §3 待补项）。
- **密码传输**：只走 HTTPS POST body；不进 URL、不进日志、不进仓库、不在聊天里传。部署时由用户在安全入口填写。

## 3. 会话

- **令牌格式**：`base64url(username).<过期毫秒>.<HMAC-SHA256 签名>`，密钥 `SESSION_SECRET` 环境变量注入（至少 32 字节随机串，生成后只存部署环境）。
  - ⚠️ 现实现有兜底：未设 `SESSION_SECRET` 时由 `ADMIN_PASSWORD`/后台路径派生。**正式部署必须显式设置强随机 `SESSION_SECRET`**，否则知道路径/弱密码即可伪造签名。建议改成未设置直接拒绝启动。
- **Cookie 属性**：`ivan_session`，`HttpOnly`（JS 读不到，防 XSS 窃取）、`SameSite=Strict`、`Path=<隐藏后台路径>`（前台页面不携带）、`Max-Age=7 天`；HTTPS 下加 `Secure`（现实现按 `x-forwarded-proto=https` 判断，部署在 Cloudflare/反代后须确认该头可信，见 §7）。
- **过期**：签名内含绝对过期时间，服务端校验；过期即未登录。建议再加空闲超时（如 2 小时无操作失效，滑动续期需重新签发）。
- **注销**：清 Cookie（`Max-Age=0`）。
- **已知局限（待补）**：现为无状态签名令牌，服务端无法主动撤销——Cookie 一旦泄露，7 天内有效，改密码也不失效。正式版建议二选一：
  1. `sessions` 表存令牌哈希（只存哈希不存原文），注销/改密/踢下线删行即失效；
  2. 或在 `users` 加 `session_version`，令牌带版本号，改密时 +1 使旧令牌全失效（改动小，推荐先做这个）。
- **敏感操作再认证**：改密码已验当前密码；删除文章、改隐藏路径等可同样要求输密码（二期）。

## 4. 登录限流（防爆破）

- **维度**：`IP + 账号` 双维度计数，存 MySQL `login_attempts` 表（重启不清零），唯一键 `(ip, username)`。
- **策略（环境变量可调）**：15 分钟窗口内失败满 5 次（`LOGIN_MAX_FAILS=5`、`LOGIN_WINDOW_MS=900000`）→ 锁定 15 分钟（`LOGIN_LOCK_MS=900000`），返回 `429` + `Retry-After`；每次失败额外延迟 300ms，抬高爆破成本。
- **成功清零**：登录成功删除该 IP+账号的失败记录。
- **真实 IP**：默认用 socket 地址；只有确认部署在可信反代（Cloudflare）之后才开 `TRUST_PROXY=1` 读 `x-forwarded-for` 第一段。直连时开它等于允许伪造 IP 绕过限流，**禁止乱开**。
- **防分布式爆破（二期）**：再加账号维度全局计数（不分 IP，阈值更高，如 1 小时 20 次）+ Cloudflare 速率规则 / Turnstile 验证码；单管理员场景下也可考虑 IP 白名单或 Cloudflare Access 再叠一层。
- **日志**：记录登录成功/失败/锁定（时间、IP、账号），绝不记录密码、Cookie、完整隐藏路径；日志用于发现攻击，不回显给未登录用户。

## 5. CSRF 防护

后台写操作（POST/PUT/DELETE）三重校验，任一不过返回 403：

1. **自定义请求头** `x-ivan-admin: 1`——跨站表单/简单请求带不了自定义头，带了就触发 CORS 预检而被拦；
2. **Origin 同源校验**——带 `Origin` 时其 host 必须等于请求 `Host`；
3. **Cookie `SameSite=Strict`**——跨站请求根本不带会话 Cookie。

登录接口本身不在 CSRF 校验内（尚无会话），但受 §4 限流保护；登录成功签发新 Cookie，天然防会话固定。所有后台接口（含读接口）先验会话，未登录统一 401，不泄露数据。

配套响应头（后台页面与 API）：`X-Robots-Tag: noindex, nofollow`、`X-Frame-Options: DENY` + CSP `frame-ancestors 'none'`（防点击劫持）、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`Cache-Control: no-store`。CSP 现含 `script-src 'unsafe-inline'`（后台单文件内联脚本所需），二期把脚本外置后去掉。

## 6. 隐藏路径

- **形式**：环境变量 `ADMIN_PATH` 注入长随机后缀路径（如 `/ivan-<12 位以上随机串>`），页面与 API 全挂在其下（`<ADMIN_PATH>` 与 `<ADMIN_PATH>/api/...`）。启动时校验：`/` 开头、至少 8 位字母数字/连字符、不能是保留路径（`/admin`、`/api`、`/blog` 等），不合法拒绝启动。
  - ⚠️ 代码里有默认路径兜底，**正式部署必须用环境变量覆盖成新随机值**，且不要把真实路径写进仓库、README、工单或聊天记录；交付时只私下告知 Ivan 本人。
- **不暴露**：`/admin`、`/login`、旧 `/api/login` 一律返回普通 404（与不存在的页面无区别）；前台不放后台入口链接；后台页 `noindex`；**不要在 `robots.txt` 里写后台路径**（等于主动告诉扫描器）。
- **可轮换**：路径泄露后改 `ADMIN_PATH` 环境变量重启即换新入口，旧路径立即 404；Cookie 的 `Path` 随之变化，旧会话自然失效。
- **定位**：隐藏路径只减少扫描噪声和误伤，**不是安全边界**——路径迟早可能从日志、Referer、截图泄露，真正的防线是 §2–§5。日志里对后台路径脱敏（只记「admin 请求」不记完整路径）。

## 7. 部署前提（P0）

1. **HTTPS 先行**：当前 Altare 为 HTTP 高位端口，账号、密码、Cookie 明文传输，隐藏路径挡不住窃听，`Secure` Cookie 也无法生效。绑域名 + Cloudflare（免费版 HTTPS）或确认 Altare 的 HTTPS 地址后，再开放正式后台登录；在此之前后台只作本地/内网验证。
2. **环境变量清单**（只存部署环境，不进仓库）：`ADMIN_PATH`（随机）、`SESSION_SECRET`（≥32 字节随机）、`ADMIN_USERNAME`、`ADMIN_PASSWORD`（仅首次种入后删除）、MySQL 连接串（`MYSQL_URL` 等）、`TRUST_PROXY`（仅可信反代后设 1）。
3. **MySQL**：用 Altare 托管免费规格（以控制台实际显示为准，出现付费提示立即停）；连接池 5–10、设超时；TLS 校验证书，不为连通关闭校验；全部参数化查询防 SQL 注入；`utf8mb4`。
4. **只用免费资源**：不绑卡、不开自动续费、不升级付费套餐；额度/收费提醒出现时停下告知 Ivan。

## 8. 验收清单（小夫测试）

- [ ] `/admin`、`/login`、旧接口 404；隐藏路径可登录；前台无后台入口
- [ ] 错密码统一提示；账号不存在与密码错误响应时间/文案一致
- [ ] 15 分钟内错 5 次锁定 15 分钟（429 + Retry-After），重启服务锁定仍在
- [ ] 未登录访问后台页面/API 全部 401；伪造/篡改 Cookie 签名被拒；过期 Cookie 被拒
- [ ] 跨站表单 POST（无自定义头）403；Origin 不一致 403
- [ ] 改密码后旧密码失效；新密码少于 10 位被拒
- [ ] 数据库中只有 scrypt 哈希，无明文密码；日志无密码/Cookie/完整隐藏路径
- [ ] HTTPS 下 Cookie 带 `Secure`；HTTP 下不开放正式登录
- [ ] 轮换 `ADMIN_PATH` 后旧路径 404、新路径可登录

## 9. 二期增强（可选）

- TOTP 双因素认证（数据表预留 `totp_secret`）
- `sessions` 表服务端会话 + 设备列表/踢下线
- 账号维度全局限流 + Turnstile / Cloudflare Access / IP 白名单
- 审计日志表（登录、发布、删除、改设置），每周备份到飞牛 NAS 并演练恢复
