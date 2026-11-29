# 🏏 Live Sports Broadcast Engine (YouTube 16:9 + Facebook 16:9 + TikTok 9:16)

A real-time, TV-broadcast-grade **Live Sports Stats, Analytics & Bilingual AI Commentary Engine** built for **24/7 Cloud RTMP Streaming** to **YouTube Live**, **Facebook Page Live**, and **TikTok Live** simultaneously — starting with **Cricket** (pre-loaded with **Pakistan A vs Sri Lanka A — Asian Rising Stars Final**) and architected to expand to Football and other sports.

## Key Features
- **Dual Broadcast Layouts from One Live Data Engine**:
  - `16:9 Landscape (1920x1080)` — `/broadcast/16x9` for YouTube Live & Facebook Live.
  - `9:16 Vertical (1080x1920)` — `/broadcast/9x16` engineered with strict **TikTok Live safe zones** (keeps top host bar, right like/share icons, and bottom live chat completely unobstructed).
- **TV-Grade Live Visualizations**:
  - Real-time **2D Stadium Pitch Radar & Wagon Wheel** (color-coded `4`, `6`, `1-3`, `W` trajectories).
  - Live **Win Probability Predictor** & **Over-by-Over Worm Chart**.
  - **Projected Score Matrix** (at CRR, 6.0, 7.5, 9.0 RPO) & **Fall of Wickets**.
  - Full-screen animated broadcast stingers (`CRACKING FOUR!`, `MAXIMUM SIX!`, `WICKET!`, `HALF CENTURY!`, `SENSATIONAL 100!`).
- **Bilingual AI Commentary (English + Pakistani Urdu اردو) + Stadium SFX**:
  - Dynamic ball-by-ball commentary in English, Pakistani Urdu (`ur-PK-AsadNeural`), or Bilingual alternating mode.
  - Synthesized crowd cheers & boundary audio stings.
- **Hybrid Data Feed + Zero-Delay Operator Control Room (`/operator`)**:
  - **Manual Override**: Press `0,1,2,3,4,6,W,D,N,S,U` on keyboard to stay 5–10 seconds ahead of TV/API feeds.
  - **Live Simulator Mode**: Realistic ball-by-ball cricket simulation for testing & demos.
  - **Live Cricket API Poller**: Plug in a free or paid CricketData.org API key.
- **24/7 Cloud RTMP Multi-Streamer**:
  - Ready-to-deploy `Dockerfile` + `docker-compose.yml` using Xvfb + Chromium + FFmpeg to push RTMP directly to YouTube, Facebook, and TikTok without keeping your PC turned on.

## Quick Start (Local)
```bash
npm install
cp .env.example .env
npm start
```
Then open:
- **Operator Control Room**: `http://localhost:4040/operator`
- **YouTube / Facebook 16:9**: `http://localhost:4040/broadcast/16x9`
- **TikTok Live 9:16**: `http://localhost:4040/broadcast/9x16`

## Quick Start (24/7 Cloud VPS with Docker)
```bash
cp .env.example .env
# Add your YouTube, Facebook, and TikTok RTMP stream keys in .env or via the /operator UI
docker compose up -d --build
```

## Documentation
- [24/7 Cloud RTMP Deployment Guide](docs/24x7_Cloud_RTMP_Deployment_Guide.md)
- [Watch-Time & Monetization Growth Playbook](docs/Watch_Time_And_Monetization_Growth_Playbook.md)
- [Live Stream SEO Templates (YT / FB / TikTok)](docs/Live_Stream_SEO_Templates_YT_FB_TikTok.md)
