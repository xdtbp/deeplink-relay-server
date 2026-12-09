# deeplink-relay-server 发布说明

- **版本**：2.18.0
- **交付日期**：2026-12-09
- **包内容**：`dist-src`（干净源码）、`dist-run`（开箱可运行，自带 Node 运行时）
- **Node 要求**：>= 22.13（可运行版自带 v24.21.0 Windows x64 运行时，无需另装）

> **2.18.0 本次发布（2026-12-09）**：版本号由 2.17.0 升级到 2.18.0，用于验证「检查更新」链路（公开仓库 `xdtbp/deeplink-relay-server` 的 Release）；本次不改变运行时逻辑，仅版本号与发布/文档更新。
> **当前 ds_web 调用逻辑还在打磨，暂时不推荐使用。**

## 一、本次交付包含什么

最终交付目录与 zip（暂存构建用 `dist-*` 命名放在 `release\` 下，终版用正式包名放在 `release\final\` 下）：

| 交付物 | 说明 |
| --- | --- |
| `deeplink-relay-server-2.18.0-src/` + `.zip` | 干净源码：`src/ public/ docs/ scripts/ deploy/ test/`、`package.json`、`package-lock.json`、`pnpm-lock.yaml`、`README.md`、`.env.example`、启动脚本、本说明。不含 `node_modules/`、`data/`、`backups/`、`.env`、测试截图、旧 zip。 |
| `deeplink-relay-server-2.18.0-run/` + `.zip` | 在源码版基础上追加 `node/bin/node.exe`（v24.21.0）、已安装的 `node_modules/`（与 `D:\aTamp\pnpm-cache` 硬链接）、空 `data/` 目录。解压后可双击启动，无需系统 Node。 |

> zip 内层目录名与包名一致；打包使用 Windows 自带的 bsdtar（`tar.exe -a -cf`），
> 非 ASCII 文件名带有 ZIP 的 UTF-8 文件名标志（general purpose bit 11），
> 解压后中文文件名（`启动-无窗口.vbs`、`关闭中继.vbs`、`安装依赖.bat`、`使用说明.txt`）正常显示。
> 说明：PowerShell 5.1 的 `Compress-Archive` / .NET `ZipArchive` 写中文名时不设该标志，Explorer 解压会乱码，因此未采用。

## 二、2.17.0 主要变更（后端 / 功能）

> 来源：以下条目摘自仓库内 `docs/API.md` 的版本更新记录（v2.17.0 各条）与「单账号与展示身份 / 连通性检测 / 自动更新 / 备份 / 严格模型」等专题段落，属**摘录整理**，未做主观推断；
> 具体行为以代码（`src/*.mjs`）与 `docs/API.md` 原文为准。

- **控制台精简 + 单账号**：移除多用户与 WebUI 账号管理，只保留单一管理员；「来源编排」改名「服务调度」，DS 账号面板拆成「DS 账号 / 语音服务」两列；「未知模型报错」固定开启。
- **自动更新**：设置页支持程序内下载 Release zip → 覆盖程序文件 → 自动重启；备份页支持历史备份热加载。
- **展示身份**：本机名称/头像、任一 DSH 账号、任一 DS 账号三选一，客户端通过 `relay/info` 获取解析结果。
- **备份**：手动/自动分区，间隔与保留份数可自定义，手动备份不限量、可重命名；令牌「吊销」改为直接删除。
- **DS 网页转发**：`buildPrompt` 不再拼接「用户：/助手：」标签；转发完成后按网页生成的标题抄写本地会话。
- **DS 拉取**：默认拉取间隔 120 秒 → 10 秒（DB v17 迁移）；进度视图新增 `step/currentTitle/fileDone/fileTotal/nextInMs`；支持 `withFiles:false` 跳过附件下载。
- **标题清洗**：新增 `src/session-title.mjs`，去掉 DeepSeek 网页标题里的日期/星期/Web 等元信息；DB v19 启动时一次性清洗历史标题。
- **审计与安全修复**：`/api/v1/system/update/apply` 未认证改为 401；超大请求体先按 `content-length` 返回 413；SSRF 白名单补齐 `localhost.localdomain`、`*.local`、`*.internal`；`/` 与 `/vendor/*` 只允许 GET/HEAD；下载文件名清洗控制字符并给 RFC 5987 编码。
- **附件压缩**：去掉终端输出，改为结果摘要；异步拉取并入定时拉取卡片。

## 三、本次 WebUI 修复清单（2026-12-09）

> 改动集中在 `src/webui.mjs`（6962 行，SHA256 `96713C9A…`）。每项均有修复前后截图与复现脚本，见 `交付说明.md` 的「验证证据」。

1. **【P0】会话正文含裸链接时整页卡死**：内联 Markdown 的裸链接分隔符数组里混入了一个空字符串（历史上应为全角句号 `。`），`indexOf('')` 恒返回起点，链接结束后 `pos` 不再前进，`appendInline()` 死循环，浏览器标签页完全冻结、只能强杀。已恢复 `'。'`，并加「空分隔符跳过」与「结束位置必须前进」两层兜底。真实数据会话「仿DeepSeek开源软件」修复前必现卡死、修复后 1.6s 渲染，裸链接恢复为可点击。
2. **引用标记渲染**：模型正文中的 `[reference:N]` / `[citation:N]` 此前原样显示（真实数据 107 个会话、240 条消息共 3358 处）。现在仅对 assistant 正文按「联网搜索结果顺序」渲染为可点击上标；下标越界或没有对应结果时只显示序号、不猜链接；代码块、行内代码、思考过程与用户消息保持原样；明暗主题均可读。
3. **390px 窄屏「上游 → 登录 DSH 账号」行溢出**：邮箱/余额文本不可收缩，把「刷新/删除」按钮挤出卡片，删除按钮被裁切。已为 `.item .meta` 增加收缩与省略号规则。
4. **余额显示 16 位小数**（如 `¥8.2933437300000000`）：接口返回的原始字符串被直接拼进界面。已统一 `toFixed(2)`，非数值时回退原字符串。

同时修正了文档与实现不一致：README 的「零第三方依赖」表述（实际存在可选依赖 `argon2`，未安装会自动回退内置 scrypt）；`docs/API.md` / `docs/API-INDEX.md` 中已在 v2.17.0 下线的多用户接口改为「已下线」说明。

## 四、目录结构（可运行版）

```
deeplink-relay-server-2.18.0-run/
├─ node/bin/node.exe         自带的 Node 运行时 v24.21.0（Windows x64）
├─ node/LICENSE              Node.js 许可证（随运行时一并分发）
├─ node_modules/             已安装依赖（argon2 0.41.1，与 D:\aTamp\pnpm-cache 硬链接）
├─ data/                     空数据目录（首次启动自动建库并打印管理员密码）
├─ src/                      后端与内置 WebUI（webui.mjs）
├─ public/vendor/katex/      离线 KaTeX 前端资源
├─ docs/                     API、设计、HTTPS、部署等文档
├─ deploy/                   Dockerfile、docker-compose、Caddyfile、nginx.conf、systemd unit
├─ scripts/                  start-hidden.ps1、stop-relay.ps1、gen-cert.mjs、restore.mjs 等
├─ test/                     项目自带测试（约 60 个 .mjs）
├─ package.json / package-lock.json / pnpm-lock.yaml
├─ README.md / .env.example
├─ start-windows.bat         双击启动（前台，显示日志与首次密码）
├─ start-https.bat           自签/自备证书的 HTTPS 启动
├─ start-https.sh            Linux/macOS 版
├─ start-linux.sh / start-mac.sh
├─ 启动-无窗口.vbs           后台无窗口启动（日常入口）
├─ 关闭中继.vbs              后台停止
├─ 安装依赖.bat              重装依赖（强制 pnpm store = D:\aTamp\pnpm-cache）
├─ 使用说明.txt              中文使用说明
└─ RELEASE-NOTES.md          本文件
```

## 五、启动方式

1. **可运行版（Windows）**：解压 → 双击 `start-windows.bat`（前台）或 `启动-无窗口.vbs`（后台）→ 浏览器打开 `http://127.0.0.1:8443/`。首次启动在控制台打印 `admin` 与随机密码（只显示一次），也可用环境变量 `RELAY_ADMIN_PASSWORD` 指定初始密码。
2. **源码版**：安装 Node 22.13+ → 双击 `安装依赖.bat`（或 `node 安装依赖` 流程）→ 双击 `start-windows.bat`；Linux/macOS 用 `./start-linux.sh` / `./start-mac.sh`（需系统 Node）。
3. **改端口**：`.env` 里 `RELAY_PORT=8443` 改成目标端口（推荐），或启动前 `set RELAY_PORT=9000`。
4. **HTTPS**：`node scripts/gen-cert.mjs` 生成自签证书后 `start-https.bat`；公网建议 Nginx/Caddy 终止 TLS（见 `deploy/`）。
5. **开机自启**：`node scripts/install-autostart.mjs`（卸载加 `--remove`）。

启动脚本的 Node 查找顺序统一为：**包内 `node\bin\node.exe` → PATH 中的 node → `%ProgramFiles%\nodejs` / `%ProgramFiles(x86)%\nodejs` / `%LOCALAPPDATA%\Programs\nodejs`**。
`start-windows.bat`、`start-https.bat`、`scripts\start-hidden.ps1`（VBS 背后真正干活的脚本）都已按此顺序改造；`start-linux.sh` / `start-mac.sh` / `start-https.sh` 也会优先用包内 `./node/bin/node`（Linux/macOS 上不存在时回退系统 node）。

## 六、依赖与缓存位置

- 运行时依赖：`argon2@0.41.1`（自带 win32-x64 / linux / darwin 预编译二进制，**无需编译器**）。
- **pnpm store**：`D:\aTamp\pnpm-cache`。安装命令：
  `node pnpm.mjs install --prod --ignore-scripts --node-linker=hoisted --store-dir D:\aTamp\pnpm-cache`。
  `node_modules/` 中的文件与该 store 是硬链接（`fsutil hardlink list <文件>` 可见 store 路径），不重复占盘。
- **node_modules 用 hoisted 扁平布局**（`--node-linker=hoisted`，并删除 `.pnpm` 虚拟 store）：全部是真实目录与硬链接文件，没有 junction / 符号链接。
  原因：pnpm 默认的 isolated 布局靠 junction 串依赖，junction 无法随 zip 打包/解压保留，解压后会缺依赖；扁平布局解压即可用。
- **npm cache**：`D:\aTamp\npm-cache`（pnpm 不可用时 `npm install --omit=dev --ignore-scripts --cache D:\aTamp\npm-cache`）。
- `安装依赖.bat` 已固化上述策略：机器上有 pnpm 时优先用 pnpm；没有 pnpm 时退回 npm（`--cache D:\aTamp\npm-cache`）。
  可用环境变量 `RELAY_PNPM_STORE` / `RELAY_NPM_CACHE` 覆盖缓存位置，`RELAY_PNPM` 可指定 pnpm.mjs 路径。
- 为什么用 `--ignore-scripts`：argon2 的 tarball 自带全平台预编译 `.node`，postinstall（node-gyp-build）只在本机需要重编译时才有用；跳过它可避免要求机器上存在 `node` 命令与编译链，安装更快且结果一致。

## 七、打包与精简说明

- 排除：`node_modules/`（仅可运行版内置一份）、`data/`（真实数据）、`backups/`、`.backup-*`、`data-legacy/`、`.env`（含密钥）、`test/*.png` 等测试截图、旧版 `relay-server-*.zip`、日志与数据库文件、内部修复记录 `修复-*.md`、根目录遗留副本 `config.mjs`。
- `pnpm-workspace.yaml` 未进入发布包：当前工作副本里的该文件只是 pnpm 自动生成的构建许可占位（内容为提示文字），保留会让 `pnpm install` 报 `ERR_PNPM_IGNORED_BUILDS`；安装脚本改用 `--ignore-scripts` 后无需该文件。

## 八、构建与验收

```powershell
# 暂存构建（源码版 dist-src/ + 可运行版 dist-run/，输出到 release\）
powershell.exe -NoProfile -ExecutionPolicy Bypass -File D:\DSH\relay-work\release\build-release.ps1

# 终版构建（正式包名，输出到 release\final\，不覆盖暂存）
powershell.exe -NoProfile -ExecutionPolicy Bypass -File D:\DSH\relay-work\release\build-release.ps1 -Final

# 自检（健康检查、首页 title、首次登录、包审计、硬链接证据、zip 中文名与解压后启动）
# 暂存版：
powershell.exe -NoProfile -ExecutionPolicy Bypass -File D:\DSH\relay-work\release\verify-release.ps1
# 终版：
powershell.exe -NoProfile -ExecutionPolicy Bypass -File D:\DSH\relay-work\release\verify-release.ps1 -ReleaseDir D:\DSH\relay-work\release\final
```

构建脚本参数：`-Source`（默认 `D:\DSH\relay-work\app`）、`-OutDir`（默认 `D:\DSH\relay-work\release`）、
`-NodeExe`、`-PnpmEntry`、`-PnpmStore`、`-NpmCache`、`-ExpectedVersion`（默认 2.18.0，不符即失败）、`-SkipInstall`、`-SkipZip`、`-Final`。
构建日志写入输出目录的 `build.log`，每次构建的时间/版本/文件数/大小记录在包内 `BUILD-INFO.txt`。
