// Shared Broadcast Client: WebSocket Sync, Web Audio SFX + TTS, Wagon Wheel & Worm Chart Renderers

class BroadcastAudio {
  constructor() {
    this.ctx = null;
    this.enabled = false;
    this.lastSpokenId = null;
  }

  enable() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) this.ctx = new AudioCtx();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    this.enabled = true;
  }

  playTone(freq, duration = 0.14, type = 'sine', gainVal = 0.08) {
    if (!this.enabled || !this.ctx) return;
    try {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, this.ctx.currentTime);
      gain.gain.setValueAtTime(gainVal, this.ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + duration);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start();
      osc.stop(this.ctx.currentTime + duration);
    } catch (_) {}
  }

  playCrowdCheer(intensity = 1.0, duration = 1.4) {
    if (!this.enabled || !this.ctx) return;
    try {
      const bufferSize = Math.floor(this.ctx.sampleRate * duration);
      const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) {
        data[i] = (Math.random() * 2 - 1) * 0.5;
      }
      const noise = this.ctx.createBufferSource();
      noise.buffer = buffer;

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(900, this.ctx.currentTime);
      filter.Q.setValueAtTime(0.9, this.ctx.currentTime);

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.01, this.ctx.currentTime);
      gain.gain.linearRampToValueAtTime(0.14 * intensity, this.ctx.currentTime + 0.2);
      gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + duration);

      noise.connect(filter);
      filter.connect(gain);
      gain.connect(this.ctx.destination);
      noise.start();
    } catch (_) {}
  }

  playEventSFX(eventKey) {
    if (!this.enabled) return;
    if (eventKey === '6') {
      this.playTone(523.25, 0.16, 'triangle', 0.12);
      setTimeout(() => this.playTone(659.25, 0.16, 'triangle', 0.12), 90);
      setTimeout(() => this.playTone(1046.5, 0.32, 'triangle', 0.14), 180);
      this.playCrowdCheer(1.3, 2.0);
    } else if (eventKey === '4') {
      this.playTone(440, 0.14, 'triangle', 0.1);
      setTimeout(() => this.playTone(659.25, 0.22, 'triangle', 0.11), 90);
      this.playCrowdCheer(0.95, 1.4);
    } else if (eventKey === 'W') {
      this.playTone(320, 0.18, 'sawtooth', 0.1);
      setTimeout(() => this.playTone(210, 0.35, 'sawtooth', 0.11), 130);
      this.playCrowdCheer(1.2, 1.8);
    } else {
      this.playTone(580, 0.08, 'sine', 0.04);
    }
  }

  speakCommentary(comm) {
    if (!this.enabled || !comm || comm.id === this.lastSpokenId) return;
    this.lastSpokenId = comm.id;
    this.playEventSFX(comm.eventKey);

    if (!comm.spokenText) return;

    // Prefer server-synthesized edge-tts MP3 if available
    if (comm.audioUrl) {
      const audio = new Audio(comm.audioUrl);
      audio.play().catch(() => {});
      return;
    }

    // Fallback to browser Web Speech API
    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(comm.spokenText);
        utter.lang = comm.language === 'ur' ? 'ur-PK' : 'en-GB';
        utter.rate = comm.language === 'ur' ? 1.0 : 1.06;
        utter.pitch = 1.02;
        window.speechSynthesis.speak(utter);
      } catch (_) {}
    }
  }
}

function drawWagonWheel(canvas, wagonWheel = [], lastBall = null) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const cx = w / 2;
  const cy = h / 2;
  const r = Math.min(w, h) * 0.45;

  ctx.clearRect(0, 0, w, h);

  // Stadium grass gradient with subtle turf rings
  const grad = ctx.createRadialGradient(cx, cy, r * 0.08, cx, cy, r);
  grad.addColorStop(0, '#14532d');
  grad.addColorStop(0.55, '#0f3f24');
  grad.addColorStop(0.85, '#0a2e1a');
  grad.addColorStop(1, '#061d11');
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = grad;
  ctx.fill();

  // Outer boundary rope
  ctx.beginPath();
  ctx.arc(cx, cy, r - 3, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(255,255,255,0.55)';
  ctx.lineWidth = 2.5;
  ctx.stroke();

  // 30-yard inner circle
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.52, 0, Math.PI * 2);
  ctx.setLineDash([6, 6]);
  ctx.strokeStyle = 'rgba(255,255,255,0.28)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.setLineDash([]);

  // Sector guides
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // Pitch strip in center
  const pw = r * 0.11;
  const ph = r * 0.34;
  ctx.fillStyle = '#d6b98c';
  ctx.fillRect(cx - pw / 2, cy - ph / 2, pw, ph);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(cx - pw * 0.7, cy - ph * 0.35);
  ctx.lineTo(cx + pw * 0.7, cy - ph * 0.35);
  ctx.moveTo(cx - pw * 0.7, cy + ph * 0.35);
  ctx.lineTo(cx + pw * 0.7, cy + ph * 0.35);
  ctx.stroke();

  // Wagon wheel shot lines
  wagonWheel.forEach((shot, idx) => {
    const rad = ((shot.angle - 90) * Math.PI) / 180;
    const dist = r * (shot.distance || 0.6);
    const tx = cx + Math.cos(rad) * dist;
    const ty = cy + Math.sin(rad) * dist;

    let color = 'rgba(226,232,240,0.55)';
    let width = 1.6;
    if (shot.isWicket) {
      color = '#ef4444';
      width = 2.4;
    } else if (shot.runs === 6) {
      color = '#facc15';
      width = 3.0;
    } else if (shot.runs === 4) {
      color = '#38bdf8';
      width = 2.4;
    }

    const isLatest = idx === wagonWheel.length - 1;
    ctx.beginPath();
    ctx.moveTo(cx, cy - ph * 0.25);
    ctx.lineTo(tx, ty);
    ctx.strokeStyle = color;
    ctx.lineWidth = isLatest ? width + 1.2 : width;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(tx, ty, isLatest ? 5.5 : 3.5, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    if (isLatest) {
      ctx.beginPath();
      ctx.arc(tx, ty, 10, 0, Math.PI * 2);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  });

  // Field labels
  ctx.font = '600 10px Inter, system-ui, sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.45)';
  ctx.textAlign = 'center';
  ctx.fillText('STRAIGHT', cx, cy - r + 16);
  ctx.fillText('FINE / KEEPER', cx, cy + r - 8);
}

function drawWormChart(canvas, wormData = [], primaryColor = '#10b981') {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const padL = 38;
  const padR = 16;
  const padT = 16;
  const padB = 26;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  ctx.clearRect(0, 0, w, h);

  const pts = [{ over: 0, runs: 0, wickets: 0 }, ...wormData];
  const maxOver = Math.max(10, ...pts.map((p) => p.over));
  const maxRuns = Math.max(60, ...pts.map((p) => p.runs)) * 1.15;

  // Grid lines
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 1;
  ctx.font = '600 10px Inter, system-ui, sans-serif';
  ctx.fillStyle = 'rgba(148,163,184,0.85)';
  for (let i = 0; i <= 4; i++) {
    const y = padT + (plotH * i) / 4;
    const val = Math.round(maxRuns * (1 - i / 4));
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();
    ctx.textAlign = 'right';
    ctx.fillText(String(val), padL - 6, y + 3);
  }

  // Area fill
  const areaGrad = ctx.createLinearGradient(0, padT, 0, h - padB);
  areaGrad.addColorStop(0, 'rgba(16, 185, 129, 0.38)');
  areaGrad.addColorStop(1, 'rgba(16, 185, 129, 0.02)');

  ctx.beginPath();
  pts.forEach((p, idx) => {
    const x = padL + (p.over / maxOver) * plotW;
    const y = padT + plotH - (p.runs / maxRuns) * plotH;
    if (idx === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.lineTo(padL + (pts[pts.length - 1].over / maxOver) * plotW, padT + plotH);
  ctx.lineTo(padL, padT + plotH);
  ctx.closePath();
  ctx.fillStyle = areaGrad;
  ctx.fill();

  // Worm line
  ctx.beginPath();
  pts.forEach((p, idx) => {
    const x = padL + (p.over / maxOver) * plotW;
    const y = padT + plotH - (p.runs / maxRuns) * plotH;
    if (idx === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = primaryColor;
  ctx.lineWidth = 3;
  ctx.stroke();

  // Data nodes & wicket markers
  let prevWkts = 0;
  pts.forEach((p) => {
    const x = padL + (p.over / maxOver) * plotW;
    const y = padT + plotH - (p.runs / maxRuns) * plotH;
    if (p.wickets > prevWkts) {
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fillStyle = '#ef4444';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else if (p.over > 0) {
      ctx.beginPath();
      ctx.arc(x, y, 3, 0, Math.PI * 2);
      ctx.fillStyle = '#34d399';
      ctx.fill();
    }
    prevWkts = p.wickets;
  });

  // X-axis over labels
  ctx.fillStyle = 'rgba(148,163,184,0.85)';
  ctx.textAlign = 'center';
  for (let i = 0; i <= 4; i++) {
    const ov = Math.round((maxOver * i) / 4);
    const x = padL + (plotW * i) / 4;
    ctx.fillText(`Ov ${ov}`, x, h - 8);
  }
}

function connectBroadcastWS(onState) {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${proto}//${location.host}/ws`;
  let ws;
  let retryTimer;

  function connect() {
    ws = new WebSocket(wsUrl);
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'state') onState(msg.data);
      } catch (_) {}
    };
    ws.onclose = () => {
      clearTimeout(retryTimer);
      retryTimer = setTimeout(connect, 2000);
    };
  }
  connect();
}

function ballBadgeClass(val) {
  const s = String(val).toUpperCase();
  if (s === 'W') return 'ball-w';
  if (s === '6') return 'ball-6';
  if (s === '4') return 'ball-4';
  if (s.includes('WD') || s.includes('NB')) return 'ball-ex';
  if (s === '0') return 'ball-0';
  return 'ball-run';
}

window.BroadcastCore = {
  BroadcastAudio,
  drawWagonWheel,
  drawWormChart,
  connectBroadcastWS,
  ballBadgeClass
};
