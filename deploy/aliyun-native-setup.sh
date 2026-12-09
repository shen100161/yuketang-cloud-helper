#!/usr/bin/env bash
set -euo pipefail

# 雨课云助手 — 阿里云 Ubuntu（24.04 / 26.04 等）原生零 Docker 一键部署脚本
# 专为国内 2核2G ECS 优化：
#   1) 全程走国内镜像（npmmirror），彻底绕开国内 Docker Hub 拉取超时问题
#   2) 自动补建 2GB Swap，防止 2G 内存编译前端 OOM
#   3) 使用内置 PGlite 磁盘持久化数据库 + 内存事件总线，内存仅占 ~120MB
#   4) 注册 systemd 后台常驻服务（开机自启、崩溃自动拉起）

REPO_URL="${REPO_URL:-https://github.com/shen100161/yuketang-cloud-helper.git}"
APP_DIR="${APP_DIR:-/opt/yuketang-cloud-helper}"
NPM_REGISTRY="${NPM_REGISTRY:-https://registry.npmmirror.com}"
SERVICE_NAME="yuketang-helper"

echo "=================================================="
echo "  雨课云助手 · 阿里云原生一键部署（免 Docker）"
echo "=================================================="

if [ "$(id -u)" -ne 0 ]; then
  echo "请使用 root 身份运行（例如 sudo bash $0）"
  exit 1
fi

echo "[1/6] 检查基础工具与 2G 内存 Swap 保护..."
MISSING_PKGS=()
for cmd in curl git xz openssl; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    case "$cmd" in
      xz) MISSING_PKGS+=(xz-utils) ;;
      *) MISSING_PKGS+=("$cmd") ;;
    esac
  fi
done
if [ "${#MISSING_PKGS[@]}" -gt 0 ]; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq ca-certificates "${MISSING_PKGS[@]}"
fi

if [ -z "$(swapon --show 2>/dev/null || true)" ] && [ ! -f /swapfile ]; then
  echo "  -> 未检测到 Swap，自动创建 2GB /swapfile 防止编译 OOM..."
  fallocate -l 2G /swapfile 2>/dev/null || dd if=/dev/zero of=/swapfile bs=1M count=2048 status=none
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  if ! grep -q '^/swapfile ' /etc/fstab 2>/dev/null; then
    echo '/swapfile none swap sw 0 0' >> /etc/fstab
  fi
fi

echo "[2/6] 安装 Node.js 22 与 pnpm（国内镜像）..."
NEED_NODE=1
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0)
  if [ "${NODE_MAJOR}" -ge 22 ]; then
    NEED_NODE=0
    echo "  -> 已检测到 Node.js $(node -v)"
  fi
fi

if [ "${NEED_NODE}" -eq 1 ]; then
  ARCH=$(uname -m)
  case "$ARCH" in
    x86_64|amd64) NODE_ARCH="x64" ;;
    aarch64|arm64) NODE_ARCH="arm64" ;;
    *) echo "不支持的 CPU 架构: $ARCH"; exit 1 ;;
  esac
  NODE_TAR=$(curl -fsSL --max-time 15 https://npmmirror.com/mirrors/node/latest-v22.x/SHASUMS256.txt \
    | tr -d '\r' | awk "/linux-${NODE_ARCH}\\.tar\\.xz\$/ {print \$2; exit}")
  if [ -z "${NODE_TAR}" ]; then
    echo "获取 Node.js 22 镜像地址失败，请检查网络连接"
    exit 1
  fi
  echo "  -> 下载 ${NODE_TAR} ..."
  curl -fL --progress-bar "https://npmmirror.com/mirrors/node/latest-v22.x/${NODE_TAR}" -o "/tmp/${NODE_TAR}"
  rm -rf /usr/local/lib/nodejs
  mkdir -p /usr/local/lib/nodejs
  tar -xJf "/tmp/${NODE_TAR}" -C /usr/local/lib/nodejs --strip-components=1
  rm -f "/tmp/${NODE_TAR}"
  ln -sf /usr/local/lib/nodejs/bin/node /usr/local/bin/node
  ln -sf /usr/local/lib/nodejs/bin/npm /usr/local/bin/npm
  ln -sf /usr/local/lib/nodejs/bin/npx /usr/local/bin/npx
  echo "  -> Node.js 安装完成：$(node -v)"
fi

export PATH="/usr/local/lib/nodejs/bin:/usr/local/bin:${PATH}"
npm config set registry "${NPM_REGISTRY}" >/dev/null 2>&1 || true

if ! command -v pnpm >/dev/null 2>&1; then
  echo "  -> 安装 pnpm@11.25.0 ..."
  npm install -g pnpm@11.25.0 --registry="${NPM_REGISTRY}" --silent
  if [ -x /usr/local/lib/nodejs/bin/pnpm ]; then
    ln -sf /usr/local/lib/nodejs/bin/pnpm /usr/local/bin/pnpm
  fi
fi
pnpm config set registry "${NPM_REGISTRY}" >/dev/null 2>&1 || true

echo "[3/6] 拉取最新源码到 ${APP_DIR} ..."
if [ -d "${APP_DIR}/.git" ]; then
  git -C "${APP_DIR}" pull --ff-only
else
  mkdir -p "$(dirname "${APP_DIR}")"
  git clone --depth 1 "${REPO_URL}" "${APP_DIR}"
fi
cd "${APP_DIR}"

echo "[4/6] 安装依赖并构建前后端（国内镜像加速）..."
unset NODE_ENV
export NODE_OPTIONS="--max-old-space-size=1536"
pnpm install --frozen-lockfile --registry="${NPM_REGISTRY}"
pnpm build

echo "[5/6] 初始化生产环境 .env 密钥..."
if [ ! -f .env ]; then
  read -r -p "管理员登录邮箱 [默认 admin@example.com]: " INPUT_EMAIL || true
  ADMIN_EMAIL="${INPUT_EMAIL:-admin@example.com}"

  read -r -p "管理员登录密码 [留空自动随机生成]: " INPUT_PASS || true
  ADMIN_PASSWORD="${INPUT_PASS:-$(openssl rand -base64 12 | tr -dc 'A-Za-z0-9' | head -c 14)}"

  JWT_SECRET=$(openssl rand -hex 32)
  MASTER_KEY=$(openssl rand -hex 32)

  VAPID_PUB=""
  VAPID_PRIV=""
  VAPID_JSON=$(npx --yes web-push generate-vapid-keys --json 2>/dev/null || true)
  if [ -n "$VAPID_JSON" ]; then
    VAPID_PUB=$(node -e "console.log(JSON.parse(process.argv[1]).publicKey || '')" "$VAPID_JSON" 2>/dev/null || true)
    VAPID_PRIV=$(node -e "console.log(JSON.parse(process.argv[1]).privateKey || '')" "$VAPID_JSON" 2>/dev/null || true)
  fi

  mkdir -p "${APP_DIR}/data/pglite"
  cat > .env <<EOF
NODE_ENV=production
PORT=8787
HOST=0.0.0.0
PGLITE_DIR=${APP_DIR}/data/pglite
JWT_SECRET=${JWT_SECRET}
MASTER_ENCRYPTION_KEY=${MASTER_KEY}
ADMIN_EMAIL=${ADMIN_EMAIL}
ADMIN_PASSWORD=${ADMIN_PASSWORD}
VAPID_PUBLIC_KEY=${VAPID_PUB}
VAPID_PRIVATE_KEY=${VAPID_PRIV}
VAPID_SUBJECT=mailto:${ADMIN_EMAIL}
ENABLE_WORKER=true
MIN_POLL_INTERVAL_SEC=20
HOMEWORK_SYNC_INTERVAL_SEC=600
EVENT_RETENTION_DAYS=30
EOF
  chmod 600 .env
else
  echo "  -> 检测到已有 .env，保留原有配置与密钥。"
  # shellcheck disable=SC1091
  source .env
fi

echo "[6/6] 配置并启动 systemd 后台常驻服务 (${SERVICE_NAME})..."
NODE_BIN=$(command -v node)
cat > "/etc/systemd/system/${SERVICE_NAME}.service" <<EOF
[Unit]
Description=Yuketang Cloud Helper Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${APP_DIR}
EnvironmentFile=${APP_DIR}/.env
ExecStart=${NODE_BIN} ${APP_DIR}/apps/server/dist/index.js
Restart=always
RestartSec=3
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable "${SERVICE_NAME}" >/dev/null 2>&1
systemctl restart "${SERVICE_NAME}"

sleep 3
PUB_IP=$(curl -fsS --max-time 3 http://100.100.100.200/latest/meta-data/eipv4 2>/dev/null || true)
if [ -z "${PUB_IP}" ]; then
  PUB_IP=$(curl -fsS --max-time 4 https://api-ipv4.ip.sb/ip 2>/dev/null \
    || curl -fsS --max-time 4 https://ifconfig.me 2>/dev/null \
    || hostname -I | awk '{print $1}')
fi

HEALTH_OK=0
if curl -fsS --max-time 4 http://127.0.0.1:8787/api/health >/dev/null 2>&1; then
  HEALTH_OK=1
fi

echo ""
echo "=================================================="
if [ "${HEALTH_OK}" -eq 1 ]; then
  echo "  ✅ 部署成功，服务已启动并设为开机自启！"
else
  echo "  ⚠️ 服务已启动但健康检查暂未响应，请执行查看日志："
  echo "     journalctl -u ${SERVICE_NAME} -n 50 --no-pager"
fi
echo "  访问地址：http://${PUB_IP}:8787"
echo "  健康检查：http://${PUB_IP}:8787/api/health"
echo "  管理员邮箱：${ADMIN_EMAIL:-见 ${APP_DIR}/.env}"
echo "  管理员密码：${ADMIN_PASSWORD:-见 ${APP_DIR}/.env}"
echo ""
echo "  常用运维命令："
echo "    查看状态：systemctl status ${SERVICE_NAME}"
echo "    实时日志：journalctl -u ${SERVICE_NAME} -f"
echo "    重启服务：systemctl restart ${SERVICE_NAME}"
echo "=================================================="
