FROM node:22-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive

# Install FFmpeg, Xvfb, Chromium, Python + edge-tts for 24/7 Cloud RTMP + Neural Urdu/English Commentary
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    xvfb \
    chromium \
    fonts-noto \
    fonts-noto-core \
    fonts-noto-extra \
    fonts-noto-color-emoji \
    python3 \
    python3-pip \
    ca-certificates \
    curl \
    && fc-cache -f \
    && pip3 install --no-cache-dir --break-system-packages edge-tts \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
RUN chmod +x scripts/start-cloud-displays.sh

EXPOSE 4040

CMD ["./scripts/start-cloud-displays.sh"]
