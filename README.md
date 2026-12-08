# 雨课云助手（Yuketang Cloud Helper）

面向多用户的**云端 7×24 雨课堂自动进课、全自动/半自动共存 AI 答题与作业提醒平台**，一套前端代码同时输出 **Android 独立 APK（Capacitor）**、**iOS 移动端 PWA（Safari 添加到主屏幕 + 锁屏 Web Push）** 及 **管理员 Web 后台**。

---

## 核心特性

- **全 4 站点支持**：雨课堂主站 (`www.yuketang.cn`)、荷塘 (`pro.yuketang.cn`)、长江 (`changjiang.yuketang.cn`)、黄河 (`huanghe.yuketang.cn`)。
- **云端扫码与多账号隔离**：单码最长保持 5 分钟（不自动 55 秒换码），并保留手动 `sessionid` 导入备用通道；所有会话与密钥使用 AES-256-GCM 静态加密。
- **全自动 + 半自动共存**：支持按题型/单课配置 `关闭 / 半自动 / 半自动+超时自动兜底 / 全自动`；提交前强制复查防止覆盖你在官方端手动填的答案；默认“安全优先”（AI 失败或低置信度时不乱交，转半自动强提醒）。
- **上下文增强 BYOK AI**：纯用户自带 Key（支持 DeepSeek、ModelScope 千问、Gemini 及任意 OpenAI 兼容多模态接口，带 SSRF 防护），自动附带本堂课前序 PPT 截图作为上下文。
- **作业同步与多通道推送**：云端定期检查普通作业（type 4）与新版练习（type 19），新作业/要求或截止变更时去重推送；支持实时 WS、iOS PWA Web Push、中文 TTS、Bark、PushPlus、Webhook 与邮件。
- **多用户配额与卡密系统**：支持邀请码注册、会员天数卡/账号槽位卡/组合卡（事务原子核销防并发双花）、完整管理员后台。
- **透明边界**：不支持绕过动态二维码签到（检测到 `50070` 立即发送最高优提醒前往官方端扫码）。

---

## 本地开发（无需 Docker / PostgreSQL）

本地开发时若 `.env` 中 `DATABASE_URL` 和 `REDIS_URL` 留空，后端会自动使用嵌入式 **PGlite（PostgreSQL WASM）** 与进程内事件总线：

```bash
cp .env.example .env
pnpm install
pnpm --filter @ykt/shared build

# 终端 1：启动后端（端口 8787）
pnpm dev:server

# 终端 2：启动移动端 PWA 前端（端口 5173）
pnpm dev:web
```

默认初始管理员账号见 `.env.example`（`admin@example.com` / `ChangeMe123!`），首次启动自动初始化。

运行全量测试、Storybook 预览与 Playwright 浏览器验收：

```bash
pnpm build
pnpm typecheck
pnpm test
pnpm --filter @ykt/web storybook       # 独立组件预览（端口 6006）
pnpm --filter @ykt/web build-storybook # 构建 Storybook 静态站点
pnpm --filter @ykt/web test:e2e        # Playwright 真实浏览器桌面+移动端验收
```

> **设计系统与 AI 技能集成**：本仓库在 `.agents/skills/` 中已内置 `ui-ux-pro-max`、`design-taste-frontend`、`impeccable` 与 `emil-design-eng` 等设计规范 Skill，前端采用 React 19 + Tailwind CSS + shadcn/ui + Radix UI + Lucide + Motion + Magic UI + Floating UI + Sonner + dnd-kit + Recharts（设计基线见 [DESIGN.md](./DESIGN.md)）。如需独立原型协作工具 Penpot，可按 [penpot/penpot](https://github.com/penpot/penpot) 官方 Docker Compose 单独部署。

---

## 生产环境部署（单台 2C2G~2C4G 云服务器）

1. 准备一台带公网 IP 的云服务器与已解析的域名（iOS PWA 与 Web Push 强制要求 HTTPS）。
2. 复制并编辑生产环境变量：
   ```bash
   cp .env.example .env
   # 必须修改 JWT_SECRET、MASTER_ENCRYPTION_KEY、ADMIN_PASSWORD、POSTGRES_PASSWORD、APP_DOMAIN
   # 如需 iOS PWA 锁屏推送，运行 npx web-push generate-vapid-keys 并填入 VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY
   ```
3. 一键启动（含 PostgreSQL 16 + Redis 7 + 应用容器 + Caddy 自动申请 HTTPS 证书）：
   ```bash
   docker compose up -d --build
   ```

---

## 手机端安装指南

- **iOS（免 App Store 审核）**：用 Safari 打开你的 HTTPS 域名 -> 点击底部「分享」->「添加到主屏幕」-> 从桌面图标打开 -> 进入「设置」点击「授权并绑定本机锁屏推送」（需 iOS 16.4+）。
- **Android APK**：
  - **方式 A（推荐，无需本地装 Android Studio）**：推送到 GitHub 后，在 Actions 中手动触发 `Build Android APK` 工作流，填入你的云端 HTTPS 域名即可下载 `app-debug.apk`。
  - **方式 B（本地打包）**：在已安装 JDK 21 与 Android SDK 的机器上运行：
    ```bash
    cd apps/web
    VITE_API_BASE_URL=https://你的域名 pnpm build
    npx cap add android
    npx cap sync android
    cd android && ./gradlew assembleDebug
    ```
