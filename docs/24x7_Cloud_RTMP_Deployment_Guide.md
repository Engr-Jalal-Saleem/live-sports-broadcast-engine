# ☁️ 24/7 Cloud RTMP Multi-Streaming Deployment Guide
**Stream simultaneously to YouTube Live (16:9), Facebook Page Live (16:9), and TikTok Live (9:16) without keeping your PC turned on.**

## 1. Recommended Cloud VPS Specs
To encode one `1080p 30fps` (16:9) stream + one `1080x1920 30fps` (9:16) stream simultaneously:
- **CPU**: 4 vCPU (e.g., Hetzner CX32 ~\$7/mo, DigitalOcean 4 vCPU, Contabo VPS, or AWS `c7i.xlarge`)
- **RAM**: 8 GB RAM
- **OS**: Ubuntu 24.04 LTS with Docker & Docker Compose installed

## 2. One-Command Cloud Deployment
SSH into your VPS and run:
```bash
git clone https://github.com/Engr-Jalal-Saleem/live-sports-broadcast-engine.git
cd live-sports-broadcast-engine
cp .env.example .env
nano .env   # Paste your RTMP keys & optional CricketData API key
docker compose up -d --build
```

## 3. Where to Get Your RTMP Stream Keys
| Platform | Layout | Where to Get Key | RTMP Server URL |
|---|---|---|---|
| **YouTube Live** | 16:9 Landscape | YouTube Studio → Go Live → Stream Settings → Stream Key | `rtmp://a.rtmp.youtube.com/live2` |
| **Facebook Page Live** | 16:9 Landscape | Meta Live Producer → Streaming Software → Stream Key | `rtmps://live-api-s.facebook.com:443/rtmp` |
| **TikTok Live** | 9:16 Vertical | TikTok LIVE Studio / TikTok Creator Portal → RTMP Server & Key | `rtmp://push.tiktok.com/live` (or region-specific URL shown in TikTok) |

> **Tip**: Keep your Operator Control Room (`http://<YOUR-VPS-IP>:4040/operator`) protected behind a reverse proxy (Caddy/Nginx with Basic Auth) or SSH tunnel so only you can control scores and RTMP keys.

## 4. Starting & Stopping Streams
1. Open `http://<YOUR-VPS-IP>:4040/operator` from your phone or laptop.
2. Paste your YouTube + Facebook keys and click **▶ Start 16:9 (YT + FB)**.
3. Paste your TikTok key and click **▶ Start 9:16 (TikTok)**.
4. Choose **Manual Override** (press `0–6, W` while watching for zero delay) or **Cricket API** mode for hands-free updates.
