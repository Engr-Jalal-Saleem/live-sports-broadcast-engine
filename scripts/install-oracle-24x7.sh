#!/usr/bin/env bash
# ==============================================================================
# Live Sports Broadcast Engine — Oracle Cloud Always Free (24/7) 1-Command Setup
# Supports both ARM64 (VM.Standard.A1.Flex 4 vCPU / 24 GB RAM) and AMD64 Ubuntu
# ==============================================================================
set -euo pipefail

REPO_URL="https://github.com/Engr-Jalal-Saleem/live-sports-broadcast-engine.git"
APP_DIR="${HOME}/live-sports-broadcast-engine"

echo "=================================================================="
echo "  Live Sports Broadcast Engine — Oracle Cloud 24/7 Installer"
echo "=================================================================="

# 1. Install Docker + Compose plugin if missing
if ! command -v docker >/dev/null 2>&1; then
  echo "[1/5] Installing Docker & Docker Compose..."
  sudo apt-get update -y
  sudo apt-get install -y ca-certificates curl git iptables-persistent
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "$USER" || true
  sudo systemctl enable --now docker
else
  echo "[1/5] Docker already installed."
fi

# Ensure docker compose plugin is available
if ! sudo docker compose version >/dev/null 2>&1; then
  sudo apt-get update -y
  sudo apt-get install -y docker-compose-plugin || sudo apt-get install -y docker-compose-v2
fi

# 2. Open port 4040 in Oracle Ubuntu's OS firewall (iptables / ufw)
echo "[2/5] Opening port 4040/tcp in Ubuntu firewall..."
if sudo iptables -C INPUT -p tcp --dport 4040 -j ACCEPT 2>/dev/null; then
  echo "      iptables rule for 4040/tcp already exists."
else
  sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 4040 -j ACCEPT || \
    sudo iptables -I INPUT -p tcp --dport 4040 -j ACCEPT
  sudo netfilter-persistent save 2>/dev/null || true
fi
if command -v ufw >/dev/null 2>&1 && sudo ufw status | grep -q "Status: active"; then
  sudo ufw allow 4040/tcp || true
fi

# 3. Clone or update repository
echo "[3/5] Cloning/updating Live Sports Broadcast Engine..."
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" pull --ff-only
else
  git clone "$REPO_URL" "$APP_DIR"
fi
cd "$APP_DIR"

# 4. Configure .env (only prompts if .env does not exist yet)
echo "[4/5] Checking .env configuration..."
if [ ! -f ".env" ]; then
  cp .env.example .env 2>/dev/null || touch .env
  if [ -t 0 ]; then
    echo ""
    echo "Enter your RTMP keys (press Enter to skip any platform — you can also set them in /operator):"
    read -r -s -p "  YouTube Stream Key (input hidden): " YT_KEY; echo ""
    read -r -s -p "  Facebook Stream Key (optional, input hidden): " FB_KEY; echo ""
    read -r -p    "  TikTok RTMP Server URL (optional): " TT_URL
    read -r -s -p "  TikTok Stream Key (optional, input hidden): " TT_KEY; echo ""
    {
      echo "PORT=4040"
      echo "TTS_ENGINE=edge-tts"
      echo "YOUTUBE_RTMP_URL=rtmp://a.rtmp.youtube.com/live2"
      echo "YOUTUBE_RTMP_KEY=${YT_KEY}"
      echo "FACEBOOK_RTMP_URL=rtmps://live-api-s.facebook.com:443/rtmp"
      echo "FACEBOOK_RTMP_KEY=${FB_KEY}"
      echo "TIKTOK_RTMP_URL=${TT_URL}"
      echo "TIKTOK_RTMP_KEY=${TT_KEY}"
    } > .env
    chmod 600 .env
  else
    chmod 600 .env
    echo "      Created default .env (set your RTMP keys via /operator or nano .env)."
  fi
else
  echo "      Existing .env preserved."
fi

# 5. Build and launch 24/7 Docker container (auto-restarts on reboot)
echo "[5/5] Building & starting 24/7 Broadcast Engine container..."
sudo docker compose up -d --build

# Wait for health check
echo "Waiting for Broadcast Engine to pass health check..."
for i in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:4040/api/health >/dev/null 2>&1; then
    break
  fi
  sleep 2
done

PUBLIC_IP="$(curl -fsS --max-time 5 https://ifconfig.me 2>/dev/null || echo "<YOUR-ORACLE-PUBLIC-IP>")"

echo ""
echo "=================================================================="
echo "  LIVE SPORTS BROADCAST ENGINE IS RUNNING 24/7!"
echo "=================================================================="
echo "  Operator Control Room : http://${PUBLIC_IP}:4040/operator"
echo "  16:9 Broadcast View   : http://${PUBLIC_IP}:4040/broadcast/16x9"
echo "  9:16 TikTok View      : http://${PUBLIC_IP}:4040/broadcast/9x16"
echo "  Health Check          : http://${PUBLIC_IP}:4040/api/health"
echo ""
echo "  NOTE: Make sure TCP port 4040 is also open in Oracle Cloud:"
echo "  Networking -> Virtual Cloud Networks -> Your VCN -> Security Lists"
echo "  -> Add Ingress Rule -> Source CIDR: 0.0.0.0/0, Dest Port: 4040"
echo "=================================================================="
