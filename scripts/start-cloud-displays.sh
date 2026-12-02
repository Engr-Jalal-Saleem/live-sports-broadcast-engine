#!/usr/bin/env bash
set -euo pipefail

PORT="${PORT:-4040}"

# Start Node.js Broadcast Engine in background
node server/index.js &
SERVER_PID=$!

# Wait for HTTP server health endpoint (up to 30s)
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

# Prepare clean separate Chromium user-data dirs so :98 and :99 never collide
# and first-run/Terms dialogs never appear on air.
rm -rf /tmp/chrome-display-98 /tmp/chrome-display-99
mkdir -p /tmp/chrome-display-98 /tmp/chrome-display-99
touch "/tmp/chrome-display-98/First Run" "/tmp/chrome-display-99/First Run"

# Launch virtual display :98 (1920x1080 16:9 for YouTube & Facebook Live)
Xvfb :98 -screen 0 1920x1080x24 -ac +extension GLX +render -noreset &
sleep 1
DISPLAY=:98 chromium \
  --no-sandbox --disable-gpu --disable-dev-shm-usage \
  --no-first-run --no-default-browser-check --disable-infobars \
  --disable-session-crashed-bubble --disable-sync --noerrdialogs \
  --kiosk --window-size=1920,1080 --window-position=0,0 \
  --autoplay-policy=no-user-gesture-required \
  --user-data-dir=/tmp/chrome-display-98 \
  "http://127.0.0.1:${PORT}/broadcast/16x9" &

# Launch virtual display :99 (1080x1920 9:16 for TikTok Live)
Xvfb :99 -screen 0 1080x1920x24 -ac +extension GLX +render -noreset &
sleep 1
DISPLAY=:99 chromium \
  --no-sandbox --disable-gpu --disable-dev-shm-usage \
  --no-first-run --no-default-browser-check --disable-infobars \
  --disable-session-crashed-bubble --disable-sync --noerrdialogs \
  --kiosk --window-size=1080,1920 --window-position=0,0 \
  --autoplay-policy=no-user-gesture-required \
  --user-data-dir=/tmp/chrome-display-99 \
  "http://127.0.0.1:${PORT}/broadcast/9x16" &

echo "✅ Cloud displays :98 (16:9) and :99 (9:16) are running."
wait $SERVER_PID
