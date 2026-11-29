require('dotenv').config();
const express = require('express');
const http = require('http');
const path = require('path');
const cors = require('cors');
const { WebSocketServer } = require('ws');

const { AICommentaryEngine } = require('./commentary/aiCommentary');
const { MatchStateManager } = require('./state');
const { HybridCricketFeed } = require('./feeds/cricketFeed');
const { CloudRTMPStreamer } = require('./streamer/rtmpStreamer');
const { BroadcastAudioMixer } = require('./audio/broadcastAudioMixer');
const { AutoRunner } = require('./scheduler/autoRunner');
const { YouTubeChatPoller } = require('./chat/youtubeChatPoller');
const { createDataAndSchedulerRouter } = require('./routes/dataAndScheduler');
const { createStreamingAndAudioRouter } = require('./routes/streamingAndAudio');
const { createPublishingAndOpsRouter } = require('./routes/publishingAndOps');
const { createMatchManagerRouter } = require('./routes/matchManager');
const { PublishingPackager } = require('./publishing/thumbnailAndSeo');
const { HighlightClipper } = require('./highlights/highlightClipper');
const { SheetsTracker } = require('./integrations/sheetsTracker');
const { MatchManager } = require('./manager/matchManager');

const PORT = Number(process.env.PORT || 4040);
const HOST = process.env.HOST || '0.0.0.0';

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));
app.use('/highlights', express.static(path.join(__dirname, '..', 'highlights')));

const commentaryEngine = new AICommentaryEngine();
const stateManager = new MatchStateManager(commentaryEngine);
const cricketFeed = new HybridCricketFeed(stateManager);
const audioMixer = new BroadcastAudioMixer();
commentaryEngine.attachAudioMixer(audioMixer);
const rtmpStreamer = new CloudRTMPStreamer(PORT, { audioMixer, commentary: commentaryEngine });
const chatPoller = new YouTubeChatPoller({ stateManager });
const publishingPackager = new PublishingPackager();
const sheetsTracker = new SheetsTracker();
const highlightClipper = new HighlightClipper({
  stateManager,
  onClipCreated: (clip) => sheetsTracker.logHighlightClip(clip)
});

const autoRunner = new AutoRunner({
  stateManager,
  feed: cricketFeed,
  onMatchSwitch: (match, meta) => {
    publishingPackager.generateMatchPackage(stateManager.state).catch(() => {});
    sheetsTracker.logSchedule({
      matchId: match?.id,
      title: match?.title,
      tournament: match?.tournament,
      format: match?.format,
      status: match?.status,
      priority: meta?.priority,
      provider: match?.provider,
      autoSelected: true
    }).catch(() => {});
  },
  onEnsureStreamsRunning: () => {
    try {
      rtmpStreamer.startStream('landscape', []);
      rtmpStreamer.startStream('portrait', []);
    } catch (e) { console.error('[autoRunner] ensure streams failed:', e.message); }
  }
});
const matchManager = new MatchManager({
  stateManager,
  feed: cricketFeed,
  autoRunner,
  chatPoller,
  publishingPackager,
  sheetsTracker
});
app.use(createDataAndSchedulerRouter({ stateManager, feed: cricketFeed, autoRunner, chatPoller }));
app.use(createStreamingAndAudioRouter({ stateManager, commentary: commentaryEngine, audioMixer, rtmpStreamer }));
app.use(createPublishingAndOpsRouter({ stateManager, publishingPackager, highlightClipper, sheetsTracker, rtmpStreamer, audioMixer }));
app.use(createMatchManagerRouter({ matchManager, stateManager, autoRunner, chatPoller }));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

function broadcast(payload) {
  const data = JSON.stringify({ type: 'state', data: payload });
  wss.clients.forEach((client) => {
    if (client.readyState === 1) {
      client.send(data);
    }
  });
}

stateManager.subscribe(broadcast);

wss.on('connection', (ws) => {
  ws.send(JSON.stringify({ type: 'state', data: stateManager.getSnapshot() }));
});

// Pretty routes for Broadcast Views & Operator Control Room
app.get('/', (_req, res) => res.redirect('/operator'));
app.get('/operator', (_req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'operator.html'));
});
app.get('/broadcast/16x9', (_req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'broadcast-16x9.html'));
});
app.get('/broadcast/9x16', (_req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'broadcast-9x16.html'));
});

// REST API Endpoints
app.get('/api/state', (_req, res) => {
  res.json({
    ...stateManager.getSnapshot(),
    feed: cricketFeed.getStatus(),
    rtmp: rtmpStreamer.getStatus()
  });
});

app.post('/api/ball', (req, res) => {
  const { runs = 0, extra = null, isWicket = false, shotAngle = null } = req.body || {};
  const result = stateManager.recordBall({
    runs: Number(runs),
    extra,
    isWicket: Boolean(isWicket),
    shotAngle: shotAngle !== null ? Number(shotAngle) : null
  });
  res.json({ ok: true, result, state: stateManager.getSnapshot() });
});

app.post('/api/undo', (_req, res) => {
  const ok = stateManager.undo();
  res.json({ ok, state: stateManager.getSnapshot() });
});

app.post('/api/swap-strike', (_req, res) => {
  stateManager.swapStrike();
  res.json({ ok: true });
});

app.post('/api/stage', (req, res) => {
  stateManager.setStage(req.body?.stage);
  res.json({ ok: true, stage: stateManager.uiState.activeStage });
});

app.post('/api/commentary/language', (req, res) => {
  const language = req.body?.language;
  stateManager.setCommentaryLanguage(language);
  res.json({ ok: true, language: stateManager.uiState.commentaryLanguage });
});

app.post('/api/feed/mode', (req, res) => {
  const status = cricketFeed.setMode(req.body?.mode || 'manual');
  res.json({ ok: true, feed: status });
});

app.post('/api/feed/configure', (req, res) => {
  const status = cricketFeed.configureApi(req.body || {});
  res.json({ ok: true, feed: status });
});

app.post('/api/poll/vote', (req, res) => {
  const { option, count = 1 } = req.body || {};
  stateManager.votePoll(option, Number(count));
  res.json({ ok: true, poll: stateManager.state.poll });
});

app.post('/api/poll/update', (req, res) => {
  const { question, labelA, labelB } = req.body || {};
  stateManager.updatePollQuestion(question, labelA, labelB);
  res.json({ ok: true, poll: stateManager.state.poll });
});

app.post('/api/ticker', (req, res) => {
  stateManager.updateTicker(req.body?.messages);
  res.json({ ok: true, ticker: stateManager.state.ticker });
});

app.post('/api/preset/reset', (_req, res) => {
  stateManager.loadPresetFile('pak_a_vs_sl_a_asian_rising_stars_final.json');
  res.json({ ok: true });
});

app.post('/api/vfx/trigger', (req, res) => {
  const { type = 'SIX', label, sublabel, playSfx = true } = req.body || {};
  const t = String(type || 'SIX').toUpperCase();
  const defaults = {
    SIX: { label: 'MAXIMUM SIX!', sublabel: 'HUGE HIT INTO THE CROWD!', sfx: 'SIX' },
    FOUR: { label: 'CRACKING FOUR!', sublabel: 'PIERCES THE INFIELD!', sfx: 'FOUR' },
    WICKET: { label: 'BIG WICKET!', sublabel: 'BREAKTHROUGH FOR THE BOWLING SIDE!', sfx: 'WICKET' },
    CTA: { label: 'LIKE • FOLLOW • SUBSCRIBE!', sublabel: 'TYPE 1 OR 2 IN LIVE CHAT TO VOTE NOW!', sfx: null },
    CHEER: { label: 'CROWD GOES WILD!', sublabel: 'ELECTRIC ATMOSPHERE IN THE STADIUM!', sfx: 'SIX' }
  };
  const cfg = defaults[t] || defaults.SIX;
  stateManager.uiState.stinger = {
    type: t,
    label: label || cfg.label,
    sublabel: sublabel || cfg.sublabel,
    ts: Date.now()
  };
  if (playSfx && cfg.sfx && audioMixer && typeof audioMixer.triggerSFX === 'function') {
    try { audioMixer.triggerSFX(cfg.sfx); } catch (_) {}
  }
  stateManager.emitState();
  res.json({ ok: true, stinger: stateManager.uiState.stinger });
});

app.post('/api/audio/speak', async (req, res) => {
  const text = String(req.body?.text || '').trim();
  if (!text) return res.status(400).json({ ok: false, error: 'text is required' });
  try {
    const synthesis = await commentaryEngine.synthesizeText(text, 'en', { enqueue: true, priority: 'high' });
    stateManager.commentaryFeed.unshift({
      id: `live-speak-${Date.now()}`,
      timestamp: new Date().toISOString(),
      eventKey: 'LIVE',
      language: 'en',
      mode: 'en',
      en: text,
      ur: '',
      spokenText: text,
      audioUrl: synthesis?.audioUrl || null
    });
    if (stateManager.commentaryFeed.length > 25) stateManager.commentaryFeed.pop();
    stateManager.emitState();
    res.json({ ok: true, synthesis });
  } catch (err) {
    res.status(502).json({ ok: false, error: err.message });
  }
});

app.post('/api/poll/reset', (_req, res) => {
  stateManager.state.poll.optionA.votes = 0;
  stateManager.state.poll.optionB.votes = 0;
  stateManager.pollVotesByVoter.clear();
  stateManager.chatPollMeta.uniqueVoters = 0;
  stateManager.emitState();
  res.json({ ok: true, poll: stateManager.state.poll });
});

app.post('/api/rtmp/start', (req, res) => {
  const { profile = 'landscape', targets = [] } = req.body || {};
  const status = rtmpStreamer.startStream(profile, targets);
  res.json({ ok: true, rtmp: status });
});

app.post('/api/rtmp/stop', (req, res) => {
  const { profile = 'landscape' } = req.body || {};
  const status = rtmpStreamer.stopStream(profile);
  res.json({ ok: true, rtmp: status });
});

server.listen(PORT, HOST, () => {
  try { stateManager.setCommentaryLanguage(process.env.COMMENTARY_LANGUAGE || 'en'); } catch (_) {}
  try { cricketFeed.setMode(process.env.FEED_MODE || 'auto'); } catch (e) { console.error('[feed]', e.message); }
  try { if (autoRunner.enabled) autoRunner.start(); } catch (e) { console.error('[autoRunner]', e.message); }
  try { if (chatPoller.isConfigured()) chatPoller.start(); } catch (e) { console.error('[chat]', e.message); }

  // Periodic English-only live broadcast anchor with dynamic stats + viewer engagement CTAs
  let anchorTurn = 0;
  setInterval(() => {
    try {
      const rtmpSt = rtmpStreamer.getStatus();
      const anyLive = Boolean(rtmpSt?.landscape?.active || rtmpSt?.vertical?.active);
      if (!anyLive) return;
      const audioSt = audioMixer.getStatus();
      const lastMs = audioSt.lastTtsAt ? Date.parse(audioSt.lastTtsAt) : 0;
      if (Date.now() - lastMs < 35000 || audioSt.queuedTtsCount > 0) return;
      const m = stateManager.state;
      const bat = m.teams.batting;
      const bowl = m.teams.bowling;
      const ov = m.derived?.oversText || `${bat.overs}.${bat.ballsInOver}`;
      const crr = m.derived?.crr || '0.00';
      const winA = m.derived?.winProbability?.batting ?? 50;
      const striker = m.batters?.[0];
      const bowler = m.bowler;
      const scripts = [
        `Live cricket update! ${bat.name} are ${bat.runs} for ${bat.wickets} after ${ov} overs against ${bowl.name}, scoring at ${crr} runs per over. Hit that like button and subscribe for twenty four seven live cricket!`,
        `${striker ? `${striker.name} is on ${striker.runs} off ${striker.balls} balls` : `${bat.name} are at the crease`}, with ${bowler ? `${bowler.name} returning ${bowler.wickets} for ${bowler.runs}` : `${bowl.name} bowling tightly`}. Drop a comment and share this live stream with your friends!`,
        `Our live match predictor currently gives ${bat.name} a ${winA} percent chance. Who do you back to win? Type 1 for ${bat.name} or 2 for ${bowl.name} in the live chat right now to move the poll bar!`,
        `Welcome to everyone just tuning in! Follow, like, and subscribe so you never miss a ball of ${m.tournament || 'live international cricket'}. Stay locked in for ball by ball commentary and instant stats!`
      ];
      const text = scripts[anchorTurn % scripts.length];
      anchorTurn += 1;
      commentaryEngine.synthesizeText(text, 'en', { enqueue: true, priority: 'normal' }).catch(() => {});
    } catch (_) {}
  }, 15000).unref();

  console.log(`\n🏏 Live Sports Broadcast Engine running!`);
  console.log(`   🎛️  Operator Control Room : http://localhost:${PORT}/operator`);
  console.log(`   📺 YouTube / FB (16:9)    : http://localhost:${PORT}/broadcast/16x9`);
  console.log(`   📱 TikTok Live  (9:16)    : http://localhost:${PORT}/broadcast/9x16\n`);
});
