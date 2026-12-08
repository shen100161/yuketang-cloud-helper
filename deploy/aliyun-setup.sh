#!/usr/bin/env bash
set -euo pipefail

# 雨课云助手 — 阿里云 Ubuntu ECS / 轻量应用服务器一键部署脚本
# 支持：
#   1) 无域名纯公网 IP 模式（http://<IP>:8787，国内机免备案立即可用）
#   2) 有域名自动 HTTPS 模式（Caddy 自动申请证书，支持 iOS PWA 系统锁屏推送）

REPO_URL="${REPO_URL:-https://github.com/shen100161/yuketang-cloud-helper.git}"
APP_DIR="${APP_DIR:-/opt/yuketang-cloud-helper}"

echo "=================================================="
echo "  雨课云助手 · 阿里云一键部署"
echo "=================================================="

if ! command -v docker >/dev/null 2>&1; then
  echo "[1/5] 正在安装 Docker（阿里云镜像加速）..."
  curl -fsSL https://get.docker.com | sh -s -- --mirror Aliyun
  systemctl enable --now docker
else
  echo "[1/5] 已检测到 Docker：$(docker --version)"
fi

echo "[2/5] 拉取最新源码到 ${APP_DIR} ..."
if [ -d "${APP_DIR}/.git" ]; then
  git -C "${APP_DIR}" pull --ff-only
else
  mkdir -p "$(dirname "${APP_DIR}")"
  git clone --depth 1 "${REPO_URL}" "${APP_DIR}"
fi
cd "${APP_DIR}"

if [ ! -f .env ]; then
  echo "[3/5] 初始化生产环境 .env 安全密钥..."
  read -r -p "管理员登录邮箱 [默认 admin@example.com]: " INPUT_EMAIL || true
  ADMIN_EMAIL="${INPUT_EMAIL:-admin@example.com}"

  read -r -p "管理员登录密码 [留空自动随机生成]: " INPUT_PASS || true
  ADMIN_PASSWORD="${INPUT_PASS:-$(openssl rand -base64 12 | tr -dc 'A-Za-z0-9' | head -c 14)}"

  read -r -p "绑定 HTTPS 域名（如 ykt.yourdomain.com；没有域名直接回车走 IP:8787）: " INPUT_DOMAIN || true
  APP_DOMAIN="${INPUT_DOMAIN:-}"

  JWT_SECRET=$(openssl rand -hex 32)
  MASTER_KEY=$(openssl rand -hex 32)
  PG_PASS=$(openssl rand -hex 16)

  # 尝试生成 VAPID 密钥对供 iOS PWA 锁屏推送使用
  VAPID_PUB=""
  VAPID_PRIV=""
  if command -v node >/dev/null 2>&1; then
    VAPID_JSON=$(npx -y web-push generate-vapid-keys --json 2>/dev/null || true)
    if [ -n "$VAPID_JSON" ]; then
      VAPID_PUB=$(node -e "console.log(JSON.parse(process.argv[1]).publicKey || '')" "$VAPID_JSON" 2>/dev/null || true)
      VAPID_PRIV=$(node -e "console.log(JSON.parse(process.argv[1]).privateKey || '')" "$VAPID_JSON" 2>/dev/null || true)
    fi
  fi

  cat > .env <<EOF
NODE_ENV=production
PORT=8787
HOST=0.0.0.0
APP_DOMAIN=${APP_DOMAIN}
POSTGRES_PASSWORD=${PG_PASS}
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
  echo "[3/5] 检测到已有 .env，保留现有密钥配置。"
  # shellcheck disable=SC1091
  source .env
fi

echo "[4/5] 启动 Docker 容器..."
if [ -n "${APP_DOMAIN:-}" ]; then
  docker compose up -d --build
else
  docker compose -f docker-compose.yml -f docker-compose.ip.yml up -d --build postgres redis app
fi

echo "[5/5] 等待服务就绪..."
sleep 5
PUB_IP=$(curl -fsS --max-time 4 https://ifconfig.me 2>/dev/null || hostname -I | awk '{print $1}')
echo ""
echo "=================================================="
echo "  部署完成！"
if [ -n "${APP_DOMAIN:-}" ]; then
  echo "  访问地址（HTTPS）：https://${APP_DOMAIN}"
  echo "  请确保安全组已放行 80 和 443 端口，且域名 A 记录指向 ${PUB_IP}"
else
  echo "  访问地址（HTTP）：http://${PUB_IP}:8787"
  echo "  请确保阿里云安全组 / 防火墙已放行 TCP 8787 端口"
fi
echo "  管理员邮箱：${ADMIN_EMAIL:-见 .env}"
echo "  管理员密码：${ADMIN_PASSWORD:-见 .env}"
echo "=================================================="
