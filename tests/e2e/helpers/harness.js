'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { promisify } = require('util');
const WebSocket = require('ws');

const execFileAsync = promisify(execFile);

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const CHROME_BIN = process.env.CHROME_BIN || '/usr/bin/google-chrome';
const FFMPEG_BIN = process.env.FFMPEG_BIN || '/usr/bin/ffmpeg';
const FFPROBE_BIN = process.env.FFPROBE_BIN || '/usr/bin/ffprobe';

const PLACEHOLDER_ENV = Object.freeze({
  HOST: '127.0.0.1',
  CRICKET_API_PROVIDER: 'auto',
  AUTO_RUN_ENABLED: 'true',
  AUTO_START_STREAMS: 'false',
  ENTITYSPORT_TOKEN: '',
  ENTITYSPORT_ACCESS_KEY: '',
  ENTITYSPORT_SECRET_KEY: '',
  SPORTMONKS_API_TOKEN: '',
  RAPIDAPI_KEY: '',
  CRICKET_API_KEY: '',
  CRICKETDATA_API_KEY: '',
  YOUTUBE_API_KEY: '',
  YOUTUBE_VIDEO_ID: '',
  YOUTUBE_LIVE_CHAT_ID: '',
  YOUTUBE_STREAM_KEY: '',
  FACEBOOK_STREAM_KEY: '',
  TIKTOK_STREAM_KEY: '',
  GOOGLE_SHEETS_ID: ''
});

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      server.close((err) => {
        if (err) return reject(err);
        resolve(port);
      });
    });
  });
}

function containsUrduScript(str) {
  return typeof str === 'string' && /[\u0600-\u06FF]/.test(str);
}

function resolveRepoPath(filePath) {
  if (!filePath || typeof filePath !== 'string') return '';
  if (path.isAbsolute(filePath) && fs.existsSync(filePath)) {
    return filePath;
  }
  const trimmed = filePath.replace(/^\/+/, '');
  const candidate = path.join(REPO_ROOT, trimmed);
  if (fs.existsSync(candidate)) return candidate;
  const publicCandidate = path.join(REPO_ROOT, 'public', trimmed);
  if (fs.existsSync(publicCandidate)) return publicCandidate;
  return path.isAbsolute(filePath) ? filePath : candidate;
}

async function waitForProcessExit(proc, timeoutMs = 3000) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      proc.removeListener('exit', finish);
      proc.removeListener('close', finish);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    proc.once('exit', finish);
    proc.once('close', finish);
  });
}

async function killProcessCleanly(proc, graceMs = 3000) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  try {
    proc.kill('SIGTERM');
  } catch {
    return;
  }
  await waitForProcessExit(proc, graceMs);
  if (proc.exitCode === null && proc.signalCode === null) {
    try {
      proc.kill('SIGKILL');
    } catch {
      // already dead
    }
    await waitForProcessExit(proc, 1000);
  }
}

async function startServer(envOverrides = {}) {
  const port = Number(envOverrides.PORT || process.env.E2E_PORT || (await findFreePort()));
  const host = envOverrides.HOST || '127.0.0.1';
  const baseUrl = `http://${host}:${port}`;
  const wsUrl = `ws://${host}:${port}/ws`;

  const env = {
    ...process.env,
    ...PLACEHOLDER_ENV,
    HOST: host,
    PORT: String(port),
    ...envOverrides
  };

  let logs = '';
  const appendLog = (chunk) => {
    logs += chunk.toString('utf8');
    if (logs.length > 65536) {
      logs = logs.slice(-65536);
    }
  };

  const proc = spawn(process.execPath, ['server/index.js'], {
    cwd: REPO_ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  proc.stdout.on('data', appendLog);
  proc.stderr.on('data', appendLog);

  const onProcessExit = () => {
    if (proc.exitCode === null && proc.signalCode === null) {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  };
  process.once('exit', onProcessExit);

  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    process.removeListener('exit', onProcessExit);
    await killProcessCleanly(proc, 3000);
  };

  const deadline = Date.now() + 10000;
  let ready = false;
  let lastError = null;

  while (Date.now() < deadline) {
    if (proc.exitCode !== null || proc.signalCode !== null) {
      await stop();
      throw new Error(
        `Server exited prematurely (code=${proc.exitCode}, signal=${proc.signalCode}).\nLogs:\n${logs}`
      );
    }
    try {
      const res = await fetch(`${baseUrl}/api/state`, {
        signal: AbortSignal.timeout(1000)
      });
      if (res.status === 200) {
        ready = true;
        break;
      }
      lastError = new Error(`Unexpected status ${res.status} on /api/state`);
    } catch (err) {
      lastError = err;
    }
    await sleep(100);
  }

  if (!ready) {
    await stop();
    throw new Error(
      `Server did not become ready on ${baseUrl} within 10s. Last error: ${lastError?.message}\nLogs:\n${logs}`
    );
  }

  return {
    baseUrl,
    wsUrl,
    port,
    proc,
    stop,
    getLogs: () => logs
  };
}

async function api(baseUrl, method, urlPath, body, options = {}) {
  const { timeoutMs = 15000, headers = {}, redirect = 'follow' } = options;
  const reqHeaders = { ...headers };
  let reqBody;

  if (body !== undefined && body !== null) {
    if (typeof body === 'string') {
      reqBody = body;
      if (!reqHeaders['content-type'] && !reqHeaders['Content-Type']) {
        reqHeaders['content-type'] = 'application/json';
      }
    } else {
      reqBody = JSON.stringify(body);
      if (!reqHeaders['content-type'] && !reqHeaders['Content-Type']) {
        reqHeaders['content-type'] = 'application/json';
      }
    }
  }

  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: reqHeaders,
    body: reqBody,
    redirect,
    signal: AbortSignal.timeout(timeoutMs)
  });

  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }

  return {
    status: res.status,
    ok: res.ok,
    json,
    text,
    headers: res.headers
  };
}

function connectWs(wsUrl, { timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const messages = [];
    const waiters = [];
    let resolved = false;
    let initialState = null;

    const timer = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        try {
          ws.terminate();
        } catch {
          // ignore
        }
        reject(new Error(`Timed out waiting for WebSocket initial state on ${wsUrl}`));
      }
    }, timeoutMs);

    ws.on('error', (err) => {
      if (!resolved) {
        resolved = true;
        clearTimeout(timer);
        reject(err);
      }
    });

    ws.on('message', (raw) => {
      let parsed = null;
      try {
        parsed = JSON.parse(raw.toString('utf8'));
      } catch {
        parsed = { raw: raw.toString('utf8') };
      }
      messages.push(parsed);

      if (!resolved && parsed && parsed.type === 'state' && parsed.data) {
        resolved = true;
        initialState = parsed.data;
        clearTimeout(timer);
        resolve(client);
      }

      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        const w = waiters[i];
        try {
          if (w.predicate(parsed)) {
            clearTimeout(w.timer);
            waiters.splice(i, 1);
            w.resolve(parsed);
          }
        } catch (err) {
          clearTimeout(w.timer);
          waiters.splice(i, 1);
          w.reject(err);
        }
      }
    });

    const waitForMessage = (predicate, waitTimeoutMs = 5000, { includeExisting = false } = {}) => {
      if (includeExisting) {
        const found = messages.find((m) => predicate(m));
        if (found) return Promise.resolve(found);
      }
      return new Promise((res, rej) => {
        const wTimer = setTimeout(() => {
          const idx = waiters.findIndex((item) => item.resolve === res);
          if (idx !== -1) waiters.splice(idx, 1);
          rej(new Error(`Timed out after ${waitTimeoutMs}ms waiting for matching WebSocket message`));
        }, waitTimeoutMs);
        waiters.push({ predicate, resolve: res, reject: rej, timer: wTimer });
      });
    };

    const close = () =>
      new Promise((res) => {
        for (const w of waiters.splice(0, waiters.length)) {
          clearTimeout(w.timer);
        }
        if (ws.readyState === WebSocket.CLOSED) return res();
        const closeTimer = setTimeout(() => {
          try {
            ws.terminate();
          } catch {
            // ignore
          }
          res();
        }, 1500);
        ws.once('close', () => {
          clearTimeout(closeTimer);
          res();
        });
        try {
          ws.close();
        } catch {
          clearTimeout(closeTimer);
          res();
        }
      });

    const client = {
      ws,
      get initialState() {
        return initialState;
      },
      messages,
      waitForMessage,
      close
    };
  });
}

function parseFrameRate(rateStr) {
  if (!rateStr || typeof rateStr !== 'string') return 0;
  const parts = rateStr.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    return den > 0 ? num / den : 0;
  }
  return Number(rateStr) || 0;
}

async function probeMedia(filePath) {
  const { stdout } = await execFileAsync(
    FFPROBE_BIN,
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    { timeout: 15000 }
  );
  const parsed = JSON.parse(stdout);
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const videoStream = streams.find((s) => s.codec_type === 'video') || null;
  const audioStream = streams.find((s) => s.codec_type === 'audio') || null;
  const format = parsed.format || {};
  const durationSec = Number(format.duration || videoStream?.duration || audioStream?.duration || 0);
  const fps = videoStream
    ? parseFrameRate(videoStream.avg_frame_rate) || parseFrameRate(videoStream.r_frame_rate)
    : 0;

  return {
    videoStream,
    audioStream,
    format,
    durationSec,
    fps,
    raw: parsed
  };
}

async function detectAudioVolume(filePath) {
  const { stderr } = await execFileAsync(
    FFMPEG_BIN,
    ['-hide_banner', '-i', filePath, '-af', 'volumedetect', '-f', 'null', '-'],
    { timeout: 20000 }
  );
  const meanMatch = stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/i);
  const maxMatch = stderr.match(/max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/i);
  return {
    meanVolumeDb: meanMatch ? Number(meanMatch[1]) : null,
    maxVolumeDb: maxMatch ? Number(maxMatch[1]) : null,
    rawStderr: stderr
  };
}

async function measureLoudness(filePath) {
  const { stderr } = await execFileAsync(
    FFMPEG_BIN,
    [
      '-hide_banner',
      '-i',
      filePath,
      '-af',
      'loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json',
      '-f',
      'null',
      '-'
    ],
    { timeout: 25000 }
  );
  const jsonMatch = stderr.match(/\{[\s\S]*"input_i"[\s\S]*\}/);
  if (!jsonMatch) {
    return { inputI: null, inputTp: null, inputLra: null, inputThresh: null, rawStderr: stderr };
  }
  const data = JSON.parse(jsonMatch[0]);
  return {
    inputI: Number(data.input_i),
    inputTp: Number(data.input_tp),
    inputLra: Number(data.input_lra),
    inputThresh: Number(data.input_thresh),
    raw: data
  };
}

function readPngDimensions(filePath) {
  const stat = fs.statSync(filePath);
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(24);
    const bytesRead = fs.readSync(fd, buf, 0, 24, 0);
    if (bytesRead < 24) {
      throw new Error(`PNG file too small (${bytesRead} bytes): ${filePath}`);
    }
    const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (!buf.subarray(0, 8).equals(pngSig)) {
      throw new Error(`Invalid PNG signature in ${filePath}`);
    }
    const chunkType = buf.subarray(12, 16).toString('ascii');
    if (chunkType !== 'IHDR') {
      throw new Error(`Expected IHDR chunk in ${filePath}, got ${chunkType}`);
    }
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    return { width, height, sizeBytes: stat.size };
  } finally {
    fs.closeSync(fd);
  }
}

async function inspectPageWithChrome(
  url,
  { width = 1920, height = 1080, screenshotPath = null, waitMs = 2000, timeoutMs = 25000 } = {}
) {
  const debugPort = await findFreePort();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-chrome-'));

  const chromeArgs = [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--disable-background-networking',
    '--disable-default-apps',
    '--disable-extensions',
    '--hide-scrollbars',
    '--mute-audio',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${userDataDir}`,
    `--window-size=${width},${height}`,
    'about:blank'
  ];

  const chromeProc = spawn(CHROME_BIN, chromeArgs, {
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let chromeStderr = '';
  chromeProc.stderr.on('data', (chunk) => {
    chromeStderr += chunk.toString('utf8');
    if (chromeStderr.length > 16384) chromeStderr = chromeStderr.slice(-16384);
  });

  let cdpWs = null;

  try {
    const deadline = Date.now() + Math.min(timeoutMs, 10000);
    let targetWsUrl = null;

    while (Date.now() < deadline) {
      if (chromeProc.exitCode !== null) {
        throw new Error(`Chrome exited early (${chromeProc.exitCode}): ${chromeStderr}`);
      }
      try {
        const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`, {
          signal: AbortSignal.timeout(1000)
        });
        if (res.ok) {
          const targets = await res.json();
          const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
          if (pageTarget) {
            targetWsUrl = pageTarget.webSocketDebuggerUrl;
            break;
          }
        }
      } catch {
        // retry
      }
      await sleep(100);
    }

    if (!targetWsUrl) {
      throw new Error(`Timed out waiting for Chrome DevTools target on port ${debugPort}`);
    }

    cdpWs = new WebSocket(targetWsUrl);
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('CDP WebSocket open timeout')), 5000);
      cdpWs.once('open', () => {
        clearTimeout(t);
        resolve();
      });
      cdpWs.once('error', (err) => {
        clearTimeout(t);
        reject(err);
      });
    });

    let nextId = 1;
    const pending = new Map();
    const consoleErrors = [];
    const pageExceptions = [];
    let loadFired = false;
    let resolveLoad = null;

    const sendCdp = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`CDP command timed out: ${method}`));
        }, timeoutMs);
        pending.set(id, {
          resolve: (val) => {
            clearTimeout(timer);
            resolve(val);
          },
          reject: (err) => {
            clearTimeout(timer);
            reject(err);
          }
        });
        cdpWs.send(JSON.stringify({ id, method, params }));
      });

    cdpWs.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString('utf8'));
      } catch {
        return;
      }
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) {
          p.reject(new Error(`CDP error (${msg.error.code}): ${msg.error.message}`));
        } else {
          p.resolve(msg.result || {});
        }
        return;
      }
      if (msg.method === 'Page.loadEventFired') {
        loadFired = true;
        if (resolveLoad) resolveLoad();
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const text = (msg.params.args || [])
          .map((a) => a.value ?? a.description ?? '')
          .join(' ');
        consoleErrors.push(text);
      } else if (msg.method === 'Log.entryAdded' && msg.params?.entry?.level === 'error') {
        const entryUrl = msg.params.entry.url || '';
        if (!/\/favicon\.ico(\?|$)/i.test(entryUrl)) {
          const entryText = msg.params.entry.text || 'Log error';
          consoleErrors.push(entryUrl ? `${entryText} (${entryUrl})` : entryText);
        }
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const desc =
          msg.params?.exceptionDetails?.exception?.description ||
          msg.params?.exceptionDetails?.text ||
          'Uncaught exception';
        pageExceptions.push(desc);
      }
    });

    await sendCdp('Page.enable');
    await sendCdp('Runtime.enable');
    await sendCdp('Log.enable');
    await sendCdp('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false
    });

    const loadPromise = new Promise((resolve) => {
      if (loadFired) return resolve();
      resolveLoad = resolve;
      setTimeout(resolve, Math.min(timeoutMs, 10000));
    });

    await sendCdp('Page.navigate', { url });
    await loadPromise;
    await sleep(waitMs);

    const evalRes = await sendCdp('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        if (document.fonts && document.fonts.ready) {
          await document.fonts.ready;
        }
        const allEls = Array.from(document.querySelectorAll('*'));
        const hasRtlAttr = Boolean(document.querySelector('[dir="rtl"]'));
        const hasRtlStyle = allEls.some((el) => getComputedStyle(el).direction === 'rtl');
        const hasBdiOrLtr = Boolean(document.querySelector('bdi, [dir="ltr"]'));
        const bodyText = document.body ? document.body.innerText : '';
        const html = document.documentElement ? document.documentElement.outerHTML : '';
        const loadedFonts = document.fonts
          ? Array.from(document.fonts)
              .filter((f) => f.status === 'loaded')
              .map((f) => f.family)
          : [];
        const checks = {
          nastaliq: document.fonts ? document.fonts.check('16px "Noto Nastaliq Urdu"') : false,
          naskh: document.fonts ? document.fonts.check('16px "Noto Naskh Arabic"') : false
        };
        return {
          title: document.title || '',
          bodyText,
          htmlLength: html.length,
          hasRtl: hasRtlAttr || hasRtlStyle,
          hasRtlAttr,
          hasRtlStyle,
          hasBdiOrLtr,
          hasUrduText: /[\\u0600-\\u06FF]/.test(bodyText),
          loadedFonts: Array.from(new Set(loadedFonts)),
          fontChecks: checks,
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight
        };
      })()`
    });

    const dom = evalRes?.result?.value || {};
    let screenshotDimensions = null;

    if (screenshotPath) {
      const shot = await sendCdp('Page.captureScreenshot', { format: 'png' });
      fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });
      fs.writeFileSync(screenshotPath, Buffer.from(shot.data, 'base64'));
      screenshotDimensions = readPngDimensions(screenshotPath);
    }

    return {
      dom,
      consoleErrors,
      pageExceptions,
      screenshotDimensions
    };
  } finally {
    if (cdpWs) {
      try {
        cdpWs.terminate();
      } catch {
        // ignore
      }
    }
    await killProcessCleanly(chromeProc, 2000);
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

module.exports = {
  REPO_ROOT,
  CHROME_BIN,
  FFMPEG_BIN,
  FFPROBE_BIN,
  PLACEHOLDER_ENV,
  sleep,
  findFreePort,
  containsUrduScript,
  resolveRepoPath,
  startServer,
  api,
  connectWs,
  probeMedia,
  detectAudioVolume,
  measureLoudness,
  readPngDimensions,
  inspectPageWithChrome
};
