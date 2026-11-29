#!/usr/bin/env bash
set -euo pipefail

# Start Node.js Broadcast Engine in background
node server/index.js &
SERVER_PID=$!

# Wait for HTTP server to come up
sleep 2

# Launch virtual display :98 (1920x1080 16:9 for YouTube & Facebook Live)
Xvfb :98 -screen 0 1920x1080x24 -ac +extension GLX +render -noreset &
sleep 1
DISPLAY=:98 chromium \
  --no-sandbox --disable-gpu --disable-dev-shm-usage \
  --kiosk --window-size=1920,1080 --window-position=0,0 \
  --autoplay-policy=no-user-gesture-required \
  "http://127.0.0.1:${PORT:-4040}/broadcast/16x9?preview=1" &

# Launch virtual display :99 (1080x1920 9:16 for TikTok Live)
Xvfb :99 -screen 0 1080x1920x24 -ac +extension GLX +render -noreset &
sleep 1
DISPLAY=:99 chromium \
  --no-sandbox --disable-gpu --disable-dev-shm-usage \
  --kiosk --window-size=1080,1920 --window-position=0,0 \
  --autoplay-policy=no-user-gesture-required \
  "http://127.0.0.1:${PORT:-4040}/broadcast/9x16?preview=1" &

echo "✅ Cloud displays :98 (16:9) and :99 (9:16) are running."
wait $SERVER_PID
