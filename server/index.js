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
    WIDE: { label: 'WIDE +1', sublabel: 'EXTRA RUN CONCEDED — BALL TO BE RE-BOWLED', sfx: null },
    FREEHIT: { label: 'NO BALL • FREE HIT!', sublabel: 'OVERSTEPPED — FREE HIT COMING UP NEXT!', sfx: 'FOUR' },
    DRS: { label: 'THIRD UMPIRE REVIEW', sublabel: 'DRS DECISION PENDING — CHECKING BALL TRACKING & ULTRAEDGE', sfx: null },
    OUT: { label: 'THIRD UMPIRE: OUT!', sublabel: 'RED LIGHTS ON THE BIG SCREEN — BATTER MUST GO!', sfx: 'WICKET' },
    NOTOUT: { label: 'THIRD UMPIRE: NOT OUT!', sublabel: 'GREEN LIGHTS — BATTER SURVIVES THE REVIEW!', sfx: 'FOUR' },
    DOT: { label: 'DOT BALL', sublabel: 'TIGHT LINE AND LENGTH — PRESSURE BUILDING', sfx: null },
    CTA: { label: 'LIKE • FOLLOW • SUBSCRIBE!', sublabel: 'SHARE THE STREAM & TYPE 1 OR 2 IN LIVE CHAT TO VOTE!', sfx: null },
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
  const speaker = String(req.body?.speaker || 'ryan').toLowerCase();
  const voice = speaker === 'william' ? 'en-AU-WilliamNeural' : 'en-GB-RyanNeural';
  const speakerLabel = speaker === 'william' ? 'WILLIAM (ANALYST)' : 'RYAN (LEAD)';
  if (!text) return res.status(400).json({ ok: false, error: 'text is required' });
  try {
    const synthesis = await commentaryEngine.synthesizeText(text, 'en', { enqueue: true, priority: 'high', voice });
    stateManager.commentaryFeed.unshift({
      id: `live-speak-${Date.now()}`,
      timestamp: new Date().toISOString(),
      eventKey: 'LIVE',
      language: 'en',
      mode: 'en',
      speaker: speakerLabel,
      voice,
      en: text,
      ur: '',
      spokenText: text,
      audioUrl: synthesis?.audioUrl || null
    });
    if (stateManager.commentaryFeed.length > 25) stateManager.commentaryFeed.pop();
    stateManager.emitState();
    res.json({ ok: true, speaker: speakerLabel, synthesis });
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

  // Continuous 2-Commentator English Duo (Ryan en-GB-RyanNeural + William en-AU-WilliamNeural)
  // Trades real match analysis, official win predictor, momentum, and viewer CTAs so there is never dead air.
  let duoTurn = 0;
  let duoBusy = false;
  setInterval(async () => {
    if (duoBusy) return;
    try {
      const rtmpSt = rtmpStreamer.getStatus();
      const anyLive = Boolean(rtmpSt?.landscape?.active || rtmpSt?.vertical?.active);
      if (!anyLive) return;
      const audioSt = audioMixer.getStatus();
      const lastMs = audioSt.lastTtsAt ? Date.parse(audioSt.lastTtsAt) : 0;
      if (audioSt.queuedTtsCount > 0 || audioSt.activeTtsId || Date.now() - lastMs < 14000) return;

      duoBusy = true;
      const m = stateManager.state;
      const bat = m.teams.batting;
      const bowl = m.teams.bowling;
      const ov = m.derived?.oversText || `${bat.overs}.${bat.ballsInOver}`;
      const crr = m.derived?.crr || '0.00';
      const wp = m.officialWinProb;
      const striker = m.batters?.[0];
      const nonStriker = m.batters?.[1];
      const bowler = m.bowler;
      const perf = m.latestPerformance?.[0];

      const segments = [
        {
          speaker: 'RYAN (LEAD)',
          voice: 'en-GB-RyanNeural',
          text: `Live from ${m.venue || 'the ground'}, ${bat.name} stand at ${bat.runs} for ${bat.wickets} after ${ov} overs against ${bowl.name}, scoring at ${crr} runs per over. Smash that like button and subscribe for non-stop live cricket!`
        },
        {
          speaker: 'WILLIAM (ANALYST)',
          voice: 'en-AU-WilliamNeural',
          text: wp
            ? `Looking at the official win predictor right now, ${bat.name} sit at ${wp.batting} percent${wp.drawTie ? `, the draw is ${wp.drawTie} percent,` : ''} and ${bowl.name} are at ${wp.bowling} percent. ${perf ? `In the ${perf.label.toLowerCase()}, they have added ${perf.runs} runs for ${perf.wickets} wickets.` : 'Momentum is the key in this phase.'}`
            : `Great contest out in the middle! ${bat.name} have built a partnership of ${m.partnership.runs} from ${m.partnership.balls} deliveries. Tell us in the comments who takes this one!`
        },
        {
          speaker: 'RYAN (LEAD)',
          voice: 'en-GB-RyanNeural',
          text: `${striker ? `${striker.name} is batting on ${striker.runs} off ${striker.balls} balls` : `${bat.name} are holding firm`}${nonStriker ? `, partnered by ${nonStriker.name} on ${nonStriker.runs}` : ''}. Don't forget to share this live stream with your cricket group and drop a comment!`
        },
        {
          speaker: 'WILLIAM (ANALYST)',
          voice: 'en-AU-WilliamNeural',
          text: `${bowler ? `${bowler.name} has figures of ${bowler.wickets} for ${bowler.runs} from ${bowler.oversText || bowler.overs} overs at an economy of ${bowler.econ}.` : `${bowl.name} are searching for a breakthrough.`} ${m.lastWicketText ? `Last wicket to fall was ${m.lastWicketText.split(' - ')[0]}.` : 'One wicket here could flip the entire game!'}`
        },
        {
          speaker: 'RYAN (LEAD)',
          voice: 'en-GB-RyanNeural',
          text: `Welcome to everyone joining the broadcast! Hit follow, tap like, and type 1 for ${bat.name} or 2 for ${bowl.name} in the live chat right now to move our live spectator poll!`
        }
      ];

      const seg = segments[duoTurn % segments.length];
      duoTurn += 1;
      await commentaryEngine.synthesizeText(seg.text, 'en', {
        enqueue: true,
        priority: 'normal',
        voice: seg.voice
      });
      stateManager.commentaryFeed.unshift({
        id: `duo-${Date.now()}`,
        timestamp: new Date().toISOString(),
        eventKey: 'DUO',
        language: 'en',
        mode: 'en',
        speaker: seg.speaker,
        voice: seg.voice,
        en: seg.text,
        ur: '',
        spokenText: seg.text,
        audioUrl: null
      });
      if (stateManager.commentaryFeed.length > 25) stateManager.commentaryFeed.pop();
      stateManager.emitState();
    } catch (_) {
    } finally {
      duoBusy = false;
    }
  }, 8000).unref();

  console.log(`\n🏏 Live Sports Broadcast Engine running!`);
  console.log(`   🎛️  Operator Control Room : http://localhost:${PORT}/operator`);
  console.log(`   📺 YouTube / FB (16:9)    : http://localhost:${PORT}/broadcast/16x9`);
  console.log(`   📱 TikTok Live  (9:16)    : http://localhost:${PORT}/broadcast/9x16\n`);
});
