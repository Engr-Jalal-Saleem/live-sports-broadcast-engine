const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function calcOversFloat(overs, balls) {
  return (Number(overs) || 0) + (Number(balls) || 0) / 6;
}

function formatOvers(overs, balls) {
  return `${Number(overs) || 0}.${Number(balls) || 0}`;
}

function calcStrikeRate(runs, balls) {
  if (!balls) return '0.00';
  return ((runs / balls) * 100).toFixed(1);
}

function calcEconomy(runs, overs, balls) {
  const totalOvers = calcOversFloat(overs, balls);
  if (totalOvers <= 0) return '0.00';
  return (runs / totalOvers).toFixed(2);
}

function makeInitials(name) {
  const parts = String(name || 'PL').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'PL';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function makeShortName(name) {
  const parts = String(name || 'Player').trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return parts[0] || 'Player';
  return `${parts[0][0]}. ${parts.slice(1).join(' ')}`;
}

function createFallbackCommentaryEngine() {
  return {
    language: 'bilingual',
    setLanguage(lang) {
      if (['bilingual', 'en', 'ur'].includes(lang)) {
        this.language = lang;
      }
      return this.language;
    },
    generate(eventKey, ctx = {}) {
      const batter = ctx.batter || 'Batter';
      const bowler = ctx.bowler || 'Bowler';
      const score = ctx.score || '0-0';
      const enMap = {
        '0': `Dot ball! ${bowler} keeps it tight to ${batter}. Score ${score}.`,
        '1': `Single taken by ${batter}. Score moves to ${score}.`,
        '2': `Good running for two by ${batter}! Score ${score}.`,
        '3': `Three runs! Great placement by ${batter}. Score ${score}.`,
        '4': `CRACKING FOUR! ${batter} finds the boundary off ${bowler}! Score ${score}.`,
        '6': `MASSIVE SIX! ${batter} launches ${bowler} into the stands! Score ${score}.`,
        W: `WICKET! ${bowler} strikes and removes ${batter}! Score ${score}.`,
        WD: `Wide ball called against ${bowler}. Score ${score}.`,
        NB: `No ball! Free hit coming up! Score ${score}.`,
        FIFTY: `HALF CENTURY for ${batter}! Brilliant knock! Score ${score}.`,
        HUNDRED: `SENSATIONAL HUNDRED for ${batter}! Score ${score}.`
      };
      const urMap = {
        '0': `ڈاٹ بال! ${bowler} کی عمدہ گیند۔ اسکور ${score}۔`,
        '1': `${batter} نے ایک رن بنایا۔ اسکور ${score}۔`,
        '2': `${batter} کے دو شاندار رنز۔ اسکور ${score}۔`,
        '3': `تین رنز کا عمدہ اضافہ! اسکور ${score}۔`,
        '4': `شاندار چوکا! ${batter} کا خوبصورت شاٹ! اسکور ${score}۔`,
        '6': `زبردست چھکا! ${batter} نے گیند کو باؤنڈری کے پار بھیج دیا! اسکور ${score}۔`,
        W: `وکٹ! ${bowler} نے ${batter} کو آؤٹ کر دیا! اسکور ${score}۔`,
        WD: `وائیڈ بال! اسکور ${score}۔`,
        NB: `نو بال! اگلی گیند فری ہٹ ہوگی! اسکور ${score}۔`,
        FIFTY: `${batter} کی شاندار نصف سنچری مکمل! اسکور ${score}۔`,
        HUNDRED: `${batter} کی لاجواب سنچری! اسکور ${score}۔`
      };
      const en = enMap[eventKey] || `Ball bowled by ${bowler} to ${batter}. Score ${score}.`;
      const ur = urMap[eventKey] || `${bowler} کی گیند، اسکور ${score}۔`;
      return {
        id: `comm-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
        timestamp: new Date().toISOString(),
        eventKey,
        language: this.language === 'ur' ? 'ur' : 'en',
        mode: this.language,
        en,
        ur,
        spokenText: this.language === 'ur' ? ur : en,
        audioUrl: null
      };
    }
  };
}

function normalizeTeam(rawTeam = {}, fallbackCode = 'TMA', fallbackName = 'Team A', defaultPrimary = '#059669') {
  const extras = rawTeam.extras || {};
  return {
    code: rawTeam.code || fallbackCode,
    name: rawTeam.name || fallbackName,
    primaryColor: rawTeam.primaryColor || defaultPrimary,
    secondaryColor: rawTeam.secondaryColor || defaultPrimary,
    accentColor: rawTeam.accentColor || '#facc15',
    flagEmoji: rawTeam.flagEmoji || '🏏',
    runs: Number(rawTeam.runs || 0),
    wickets: Number(rawTeam.wickets || 0),
    overs: Number(rawTeam.overs || 0),
    ballsInOver: Math.min(5, Math.max(0, Number(rawTeam.ballsInOver || 0))),
    extras: {
      wides: Number(extras.wides || 0),
      noBalls: Number(extras.noBalls || 0),
      byes: Number(extras.byes || 0),
      legByes: Number(extras.legByes || 0)
    }
  };
}

function normalizeBatter(b = {}, index = 0) {
  const name = b.name || `Batter ${index + 1}`;
  return {
    id: b.id || `bat-${index + 1}`,
    name,
    shortName: b.shortName || makeShortName(name),
    role: b.role || 'RHB',
    runs: Number(b.runs || 0),
    balls: Number(b.balls || 0),
    fours: Number(b.fours || 0),
    sixes: Number(b.sixes || 0),
    onStrike: typeof b.onStrike === 'boolean' ? b.onStrike : index === 0,
    initials: b.initials || makeInitials(name),
    jersey: b.jersey ?? (10 + index),
    headshotUrl: b.headshotUrl ?? null
  };
}

function normalizeBowler(b = {}, index = 0) {
  const name = b.name || 'Bowler 1';
  return {
    id: b.id || `bowl-${index + 1}`,
    name,
    shortName: b.shortName || makeShortName(name),
    style: b.style || 'Right-Arm Fast',
    overs: Number(b.overs || 0),
    balls: Math.min(5, Math.max(0, Number(b.balls || 0))),
    maidens: Number(b.maidens || 0),
    runs: Number(b.runs || 0),
    wickets: Number(b.wickets || 0),
    initials: b.initials || makeInitials(name),
    jersey: b.jersey ?? (50 + index),
    headshotUrl: b.headshotUrl ?? null
  };
}

function normalizeMatchState(raw = {}) {
  const src = clone(raw || {});
  const batting = normalizeTeam(src.teams?.batting, 'TEAM1', 'Team 1', '#059669');
  const bowling = normalizeTeam(src.teams?.bowling, 'TEAM2', 'Team 2', '#1d4ed8');
  const format = src.format || 'T20';
  const maxOvers = Number(src.maxOvers || (format === 'ODI' ? 50 : format === 'TEST' ? 90 : 20));

  const batters = Array.isArray(src.batters) && src.batters.length > 0
    ? src.batters.map((b, i) => normalizeBatter(b, i))
    : [
        normalizeBatter({ id: 'bat-1', name: 'Batter 1', onStrike: true }, 0),
        normalizeBatter({ id: 'bat-2', name: 'Batter 2', onStrike: false }, 1)
      ];
  if (!batters.some((b) => b.onStrike) && batters.length > 0) {
    batters[0].onStrike = true;
  }

  const nextBatters = Array.isArray(src.nextBatters)
    ? src.nextBatters.map((b, i) => ({
        id: b.id || `next-${i + 1}`,
        name: b.name || `Next Batter ${i + 1}`,
        shortName: b.shortName || makeShortName(b.name || `Next Batter ${i + 1}`),
        role: b.role || 'RHB',
        initials: b.initials || makeInitials(b.name || `Next Batter ${i + 1}`),
        jersey: b.jersey ?? (20 + i),
        headshotUrl: b.headshotUrl ?? null
      }))
    : [];

  const bowler = normalizeBowler(src.bowler || (Array.isArray(src.bowlingRoster) ? src.bowlingRoster[0] : {}), 0);
  const bowlingRoster = Array.isArray(src.bowlingRoster) && src.bowlingRoster.length > 0
    ? src.bowlingRoster.map((b, i) => normalizeBowler(b, i))
    : [clone(bowler)];

  const poll = src.poll && src.poll.optionA && src.poll.optionB
    ? {
        question: src.poll.question || 'WHO WINS TODAY? TYPE 1 OR 2 IN LIVE CHAT!',
        optionA: {
          label: src.poll.optionA.label || `${batting.name.toUpperCase()} (1)`,
          votes: Number(src.poll.optionA.votes || 0)
        },
        optionB: {
          label: src.poll.optionB.label || `${bowling.name.toUpperCase()} (2)`,
          votes: Number(src.poll.optionB.votes || 0)
        }
      }
    : {
        question: 'WHO WINS TODAY? TYPE 1 OR 2 IN LIVE CHAT!',
        optionA: { label: `${batting.name.toUpperCase()} (1)`, votes: 0 },
        optionB: { label: `${bowling.name.toUpperCase()} (2)`, votes: 0 }
      };

  return {
    id: src.id || `match-${Date.now()}`,
    sport: src.sport || 'cricket',
    format,
    maxOvers,
    tournament: src.tournament || 'LIVE CRICKET MATCH',
    venue: src.venue || 'International Cricket Stadium',
    toss: src.toss || `${batting.name.toUpperCase()} BATTING`,
    status: src.status || 'LIVE • 1ST INNINGS',
    innings: Number(src.innings || 1),
    target: src.target !== undefined ? src.target : null,
    teams: { batting, bowling },
    batters,
    nextBatters,
    bowler,
    bowlingRoster,
    partnership: {
      runs: Number(src.partnership?.runs || 0),
      balls: Number(src.partnership?.balls || 0)
    },
    fallOfWickets: Array.isArray(src.fallOfWickets) ? src.fallOfWickets : [],
    previousOver: src.previousOver
      ? {
          number: Number(src.previousOver.number || Math.max(0, batting.overs)),
          runs: Number(src.previousOver.runs || 0),
          balls: Array.isArray(src.previousOver.balls) ? src.previousOver.balls : []
        }
      : { number: Math.max(0, batting.overs), runs: 0, balls: [] },
    currentOver: src.currentOver
      ? {
          number: Number(src.currentOver.number || batting.overs + 1),
          runs: Number(src.currentOver.runs || 0),
          balls: Array.isArray(src.currentOver.balls) ? src.currentOver.balls : []
        }
      : { number: batting.overs + 1, runs: 0, balls: [] },
    wormData: Array.isArray(src.wormData) ? src.wormData : [],
    wagonWheel: Array.isArray(src.wagonWheel) ? src.wagonWheel : [],
    poll,
    ticker: Array.isArray(src.ticker) && src.ticker.length > 0
      ? src.ticker
      : [`LIVE: ${src.tournament || 'CRICKET'} • ${batting.name} vs ${bowling.name}`]
  };
}

class MatchStateManager extends EventEmitter {
  constructor(commentaryEngine = null, options = {}) {
    super();
    this.setMaxListeners(50);
    this.commentaryEngine = commentaryEngine || createFallbackCommentaryEngine();
    this._subscriberMap = new Map();
    this.history = [];
    this.pollVotesByVoter = new Map();
    this.manualOverrideHoldMs = Number(
      options.manualOverrideHoldMs ?? process.env.MANUAL_OVERRIDE_HOLD_MS ?? 15000
    );
    this.manualOverrideUntil = 0;
    this.manualOverrideBallCount = null;
    this.lastBallEvent = null;
    this.ballSeq = 0;

    this.providerMeta = {
      activeProvider: 'preset',
      latencyMs: 0,
      lastUpdatedAt: new Date().toISOString(),
      fallbackReason: null,
      mode: 'manual',
      manualLocked: false
    };

    this.schedulerMeta = {
      enabled: process.env.AUTO_RUN_ENABLED !== 'false',
      activeMatchId: null,
      activeMatchPriority: 0,
      discoveredCount: 0,
      lastScanAt: null,
      manualLock: false
    };

    this.chatPollMeta = {
      status: 'standby',
      liveChatId: process.env.YOUTUBE_LIVE_CHAT_ID || null,
      totalVotesProcessed: 0,
      uniqueVoters: 0
    };

    this.uiState = {
      activeStage: 'auto', // 'auto' | 'pitch' | 'analytics' | 'projected'
      commentaryLanguage: this.commentaryEngine.language || 'bilingual',
      feedMode: 'manual', // 'manual' | 'simulator' | 'api' | 'auto' | 'live' | 'public'
      stinger: null,
      lastBallAnimation: null
    };

    this.commentaryFeed = [];
    this.state = null;
    const presetFile = options.presetFile || 'pak_a_vs_sl_a_asian_rising_stars_final.json';
    this.state = this.loadPresetFile(presetFile);
  }

  loadPresetFile(filename) {
    const previousMatchId = this.state?.id || null;
    const filePath = path.join(__dirname, '..', 'data', 'presets', filename);
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    this.history = [];
    this.pollVotesByVoter.clear();
    this.chatPollMeta.uniqueVoters = 0;
    this.uiState.stinger = null;
    this.uiState.lastBallAnimation = null;
    this.lastBallEvent = null;
    this.manualOverrideUntil = 0;
    this.manualOverrideBallCount = null;

    this.state = normalizeMatchState(raw);
    this.schedulerMeta.activeMatchId = this.state.id;
    const bat = this.state.teams.batting;
    this.commentaryFeed = [
      {
        id: 'init-1',
        timestamp: new Date().toISOString(),
        eventKey: '1',
        language: 'en',
        mode: this.uiState.commentaryLanguage,
        en: `Welcome to LIVE coverage of ${this.state.tournament}! ${bat.name} are ${bat.runs}-${bat.wickets} in ${bat.overs}.${bat.ballsInOver} overs.`,
        ur: `${this.state.tournament} کی براہِ راست کوریج میں خوش آمدید! ${bat.name} کا اسکور ${bat.runs}-${bat.wickets} ہے۔`,
        spokenText: '',
        audioUrl: null
      }
    ];
    this.recomputeDerived();
    if (previousMatchId) {
      super.emit('matchSwitch', {
        previousMatchId,
        match: this.state,
        meta: { source: 'preset', filename }
      });
    }
    this.emitState();
    return this.state;
  }

  subscribe(fn) {
    if (typeof fn !== 'function') return () => false;
    if (this._subscriberMap.has(fn)) {
      return () => this.unsubscribe(fn);
    }
    const safeWrapper = (payload) => {
      try {
        fn(payload);
      } catch (_) {}
    };
    this._subscriberMap.set(fn, safeWrapper);
    this.on('state', safeWrapper);
    return () => this.unsubscribe(fn);
  }

  unsubscribe(fn) {
    const wrapper = this._subscriberMap.get(fn);
    if (wrapper) {
      this.off('state', wrapper);
      this._subscriberMap.delete(fn);
      return true;
    }
    return false;
  }

  emitState() {
    const payload = this.getSnapshot();
    super.emit('state', payload);
    return payload;
  }

  emit(eventName, ...args) {
    if (eventName === undefined) {
      this.emitState();
      return true;
    }
    return super.emit(eventName, ...args);
  }

  getSnapshot() {
    return {
      match: this.state,
      ui: this.uiState,
      commentary: this.commentaryFeed.slice(0, 8),
      lastBallEvent: this.lastBallEvent,
      providerMeta: { ...this.providerMeta },
      schedulerMeta: { ...this.schedulerMeta },
      chatPollMeta: { ...this.chatPollMeta },
      serverTime: new Date().toISOString()
    };
  }

  isManualOverrideActive() {
    return Boolean(
      this.providerMeta.manualLocked ||
      this.schedulerMeta.manualLock ||
      Date.now() < this.manualOverrideUntil
    );
  }

  getTotalLegalBalls() {
    const bat = this.state.teams.batting;
    return (Number(bat.overs) || 0) * 6 + (Number(bat.ballsInOver) || 0);
  }

  getPollUniqueVoterCount() {
    return this.pollVotesByVoter.size;
  }

  recomputeDerived() {
    const bat = this.state.teams.batting;
    const totalOvers = calcOversFloat(bat.overs, bat.ballsInOver);
    const crr = totalOvers > 0 ? bat.runs / totalOvers : 0;
    const remainingOvers = Math.max(0, this.state.maxOvers - totalOvers);

    let rrr = null;
    let runsNeeded = null;
    let ballsRemaining = Math.max(0, Math.round(remainingOvers * 6));

    if (this.state.innings === 2 && this.state.target) {
      runsNeeded = Math.max(0, this.state.target - bat.runs);
      rrr = remainingOvers > 0 ? runsNeeded / remainingOvers : 0;
    }

    let battingWinProb = 50;
    if (this.state.innings === 1) {
      const parRR = this.state.maxOvers === 20 ? 8.2 : 5.4;
      const wicketFactor = (3 - bat.wickets) * 4.5;
      const rrFactor = (crr - parRR) * 9.5;
      battingWinProb = Math.round(Math.min(88, Math.max(12, 54 + wicketFactor + rrFactor)));
    } else if (this.state.target) {
      const wicketFactor = (5 - bat.wickets) * 5;
      const rrDiff = (crr - (rrr || 0)) * 10;
      battingWinProb = Math.round(Math.min(95, Math.max(5, 50 + wicketFactor + rrDiff)));
    }

    this.state.derived = {
      oversText: formatOvers(bat.overs, bat.ballsInOver),
      crr: crr.toFixed(2),
      rrr: rrr !== null ? rrr.toFixed(2) : null,
      runsNeeded,
      ballsRemaining,
      winProbability: {
        batting: battingWinProb,
        bowling: 100 - battingWinProb
      },
      projectedScores: [
        { label: `At CRR (${crr.toFixed(1)})`, score: Math.round(bat.runs + remainingOvers * Math.max(crr, 3.5)) },
        { label: 'At 6.0 RPO', score: Math.round(bat.runs + remainingOvers * 6.0) },
        { label: 'At 7.5 RPO', score: Math.round(bat.runs + remainingOvers * 7.5) },
        { label: 'At 9.0 RPO', score: Math.round(bat.runs + remainingOvers * 9.0) }
      ]
    };

    for (const b of this.state.batters) {
      b.sr = calcStrikeRate(b.runs, b.balls);
    }
    this.state.bowler.oversText = formatOvers(this.state.bowler.overs, this.state.bowler.balls);
    this.state.bowler.econ = calcEconomy(this.state.bowler.runs, this.state.bowler.overs, this.state.bowler.balls);
  }

  pushHistory() {
    this.history.push(clone(this.state));
    if (this.history.length > 40) this.history.shift();
  }

  undo() {
    if (!this.history.length) return false;
    this.state = this.history.pop();
    this.uiState.stinger = null;
    this.recomputeDerived();
    this.emitState();
    return true;
  }

  recordBall(
    { runs = 0, extra = null, isWicket = false, shotAngle = null } = {},
    { source = 'manual' } = {}
  ) {
    if (source !== 'manual') {
      if (this.providerMeta.manualLocked || this.schedulerMeta.manualLock) {
        return { skipped: true, reason: 'manual_locked', stinger: null, commentary: null, lastBallEvent: null };
      }
      if (Date.now() < this.manualOverrideUntil) {
        return { skipped: true, reason: 'manual_override_hold', stinger: null, commentary: null, lastBallEvent: null };
      }
    }

    this.pushHistory();
    const batTeam = this.state.teams.batting;
    const bowlTeam = this.state.teams.bowling;
    const striker = this.state.batters.find((b) => b.onStrike) || this.state.batters[0];
    const bowler = this.state.bowler;

    // Compute final-over status BEFORE advancing overs on the 6th ball
    const currentOverNumber = batTeam.overs + 1;
    const isFinalOver = Boolean(this.state.maxOvers && currentOverNumber >= this.state.maxOvers);

    const isLegalBall = extra !== 'WD' && extra !== 'NB';
    const extraRuns = extra === 'WD' || extra === 'NB' ? 1 : 0;
    const totalBallRuns = runs + extraRuns;

    batTeam.runs += totalBallRuns;
    if (extra === 'WD') batTeam.extras.wides += 1;
    if (extra === 'NB') batTeam.extras.noBalls += 1;
    if (extra === 'B') batTeam.extras.byes += runs;
    if (extra === 'LB') batTeam.extras.legByes += runs;

    bowler.runs += totalBallRuns;

    this.state.partnership.runs += totalBallRuns;
    if (isLegalBall) this.state.partnership.balls += 1;

    const prevBatterRuns = striker.runs;
    if (extra !== 'WD') {
      striker.runs += runs;
      if (isLegalBall) striker.balls += 1;
      if (runs === 4) striker.fours += 1;
      if (runs === 6) striker.sixes += 1;
    }

    let ballLabel = String(runs);
    if (isWicket) ballLabel = 'W';
    else if (extra === 'WD') ballLabel = runs > 0 ? `${runs + 1}Wd` : 'Wd';
    else if (extra === 'NB') ballLabel = runs > 0 ? `${runs + 1}Nb` : 'Nb';

    this.state.currentOver.balls.push(ballLabel);
    this.state.currentOver.runs += totalBallRuns;

    const angle = shotAngle !== null ? shotAngle : Math.floor(Math.random() * 360);
    if (runs > 0 || isWicket) {
      const dist = isWicket ? 0.35 : runs === 6 ? 0.96 : runs === 4 ? 0.89 : runs >= 2 ? 0.62 : 0.42;
      this.state.wagonWheel.push({
        angle,
        distance: dist,
        runs: isWicket ? 0 : runs,
        isWicket,
        batter: striker.shortName
      });
      if (this.state.wagonWheel.length > 28) this.state.wagonWheel.shift();
    }

    this.uiState.lastBallAnimation = {
      angle,
      runs,
      isWicket,
      extra,
      label: ballLabel,
      ts: Date.now()
    };

    let eventKey = String(runs);
    let stinger = null;

    if (isWicket) {
      eventKey = 'W';
      batTeam.wickets += 1;
      bowler.wickets += 1;
      this.state.fallOfWickets.push({
        wicket: batTeam.wickets,
        score: batTeam.runs,
        over: formatOvers(batTeam.overs, batTeam.ballsInOver + (isLegalBall ? 1 : 0)),
        batter: striker.shortName
      });
      stinger = {
        type: 'WICKET',
        label: 'WICKET!',
        sublabel: `${striker.name} OUT • ${bowler.shortName} strikes!`,
        ts: Date.now()
      };
      const next = this.state.nextBatters.shift();
      if (next) {
        const idx = this.state.batters.findIndex((b) => b.id === striker.id);
        this.state.batters[idx] = {
          ...next,
          runs: 0,
          balls: 0,
          fours: 0,
          sixes: 0,
          onStrike: true,
          headshotUrl: next.headshotUrl ?? null
        };
      }
      this.state.partnership = { runs: 0, balls: 0 };
    } else if (extra === 'WD') {
      eventKey = 'WD';
    } else if (extra === 'NB') {
      eventKey = 'NB';
      stinger = { type: 'FREEHIT', label: 'NO BALL!', sublabel: 'FREE HIT COMING UP', ts: Date.now() };
    } else if (runs === 6) {
      stinger = { type: 'SIX', label: 'MAXIMUM SIX!', sublabel: `${striker.name} sends it into the stands!`, ts: Date.now() };
    } else if (runs === 4) {
      stinger = { type: 'FOUR', label: 'CRACKING FOUR!', sublabel: `${striker.name} pierces the field!`, ts: Date.now() };
    }

    if (!isWicket && prevBatterRuns < 50 && striker.runs >= 50) {
      eventKey = 'FIFTY';
      stinger = { type: 'FIFTY', label: 'HALF CENTURY!', sublabel: `${striker.name} • 50* (${striker.balls})`, ts: Date.now() };
    } else if (!isWicket && prevBatterRuns < 100 && striker.runs >= 100) {
      eventKey = 'HUNDRED';
      stinger = { type: 'HUNDRED', label: 'SENSATIONAL 100!', sublabel: `${striker.name} • ${striker.runs}* (${striker.balls})`, ts: Date.now() };
    }

    if (!isWicket && runs % 2 === 1) {
      this.swapStrikeInternal();
    }

    if (isLegalBall) {
      batTeam.ballsInOver += 1;
      bowler.balls += 1;

      if (batTeam.ballsInOver >= 6) {
        batTeam.overs += 1;
        batTeam.ballsInOver = 0;
        bowler.overs += 1;
        bowler.balls = 0;

        const rIdx = this.state.bowlingRoster.findIndex((b) => b.id === bowler.id);
        if (rIdx >= 0) this.state.bowlingRoster[rIdx] = clone(bowler);

        this.state.wormData.push({
          over: batTeam.overs,
          runs: batTeam.runs,
          wickets: batTeam.wickets
        });
        if (this.state.wormData.length > 20) this.state.wormData.shift();

        this.state.previousOver = clone(this.state.currentOver);
        this.state.currentOver = {
          number: batTeam.overs + 1,
          runs: 0,
          balls: []
        };

        this.swapStrikeInternal();

        if (this.state.bowlingRoster.length > 0) {
          const nextBowlerIdx = ((rIdx >= 0 ? rIdx : 0) + 1) % this.state.bowlingRoster.length;
          this.state.bowler = clone(this.state.bowlingRoster[nextBowlerIdx]);
        }
      }
    }

    this.uiState.stinger = stinger;
    this.recomputeDerived();

    const comm = this.commentaryEngine.generate(eventKey, {
      batter: striker.name,
      bowler: bowler.name,
      team: batTeam.name,
      bowlingTeam: bowlTeam.name,
      score: `${batTeam.runs}-${batTeam.wickets}`
    });
    this.commentaryFeed.unshift(comm);
    if (this.commentaryFeed.length > 25) this.commentaryFeed.pop();

    this.ballSeq += 1;
    this.lastBallEvent = {
      id: `ball-${Date.now()}-${this.ballSeq}`,
      runs,
      isFour: !isWicket && extra !== 'WD' && runs === 4,
      isSix: !isWicket && extra !== 'WD' && runs === 6,
      isWicket: Boolean(isWicket),
      isExtra: Boolean(extra),
      extraType: extra || null,
      isFinalOver,
      commentaryEn: comm.en,
      commentaryUr: comm.ur,
      audioUrl: comm.audioUrl || null,
      source,
      timestamp: new Date().toISOString()
    };

    if (source === 'manual') {
      this.manualOverrideUntil = Date.now() + this.manualOverrideHoldMs;
      this.manualOverrideBallCount = this.getTotalLegalBalls();
    }

    const snapshot = this.getSnapshot();
    super.emit('ball', this.lastBallEvent, snapshot);
    super.emit('state', snapshot);
    return { stinger, commentary: comm, lastBallEvent: this.lastBallEvent };
  }

  swapStrikeInternal() {
    if (this.state.batters.length >= 2) {
      this.state.batters[0].onStrike = !this.state.batters[0].onStrike;
      this.state.batters[1].onStrike = !this.state.batters[1].onStrike;
    }
  }

  swapStrike() {
    this.swapStrikeInternal();
    this.emitState();
  }

  setStage(stage) {
    if (['auto', 'pitch', 'analytics', 'projected'].includes(stage)) {
      this.uiState.activeStage = stage;
      this.emitState();
    }
  }

  setCommentaryLanguage(lang) {
    this.uiState.commentaryLanguage = this.commentaryEngine.setLanguage(lang);
    this.emitState();
  }

  setFeedMode(mode) {
    const valid = ['manual', 'simulator', 'api', 'auto', 'live', 'public'];
    if (valid.includes(mode)) {
      this.uiState.feedMode = mode;
      const metaMode = mode === 'api' || mode === 'auto' ? 'live' : mode;
      this.providerMeta.mode = metaMode;
      this.emitState();
    }
  }

  normalizePollOption(option) {
    const raw = String(option ?? '').trim().toUpperCase();
    if (raw === 'A' || raw === '1') return 'A';
    if (raw === 'B' || raw === '2') return 'B';
    return null;
  }

  votePoll(option, voterIdOrCount = 1) {
    const target = this.normalizePollOption(option);
    if (!target) {
      return {
        accepted: false,
        reason: 'invalid_option',
        uniqueVoters: this.pollVotesByVoter.size,
        poll: this.state.poll
      };
    }

    const targetBucket = target === 'A' ? this.state.poll.optionA : this.state.poll.optionB;
    const otherBucket = target === 'A' ? this.state.poll.optionB : this.state.poll.optionA;

    if (typeof voterIdOrCount === 'string' && voterIdOrCount.trim().length > 0) {
      const voterId = voterIdOrCount.trim();
      const prev = this.pollVotesByVoter.get(voterId);
      if (prev === target) {
        return {
          accepted: false,
          deduplicated: true,
          changed: false,
          option: target,
          voterId,
          uniqueVoters: this.pollVotesByVoter.size,
          poll: this.state.poll
        };
      }
      let changed = false;
      if (prev && prev !== target) {
        otherBucket.votes = Math.max(0, otherBucket.votes - 1);
        changed = true;
      }
      targetBucket.votes += 1;
      this.pollVotesByVoter.set(voterId, target);
      this.chatPollMeta.totalVotesProcessed += 1;
      this.chatPollMeta.uniqueVoters = this.pollVotesByVoter.size;

      const result = {
        accepted: true,
        deduplicated: false,
        changed,
        option: target,
        voterId,
        uniqueVoters: this.pollVotesByVoter.size,
        poll: this.state.poll
      };
      super.emit('pollVote', result);
      this.emitState();
      return result;
    }

    const count = Math.max(1, Math.floor(Number(voterIdOrCount) || 1));
    targetBucket.votes += count;
    const result = {
      accepted: true,
      deduplicated: false,
      changed: false,
      option: target,
      voterId: null,
      count,
      uniqueVoters: this.pollVotesByVoter.size,
      poll: this.state.poll
    };
    super.emit('pollVote', result);
    this.emitState();
    return result;
  }

  resetPoll(question, labelA, labelB) {
    if (question) this.state.poll.question = question;
    if (labelA) this.state.poll.optionA.label = labelA;
    if (labelB) this.state.poll.optionB.label = labelB;
    this.state.poll.optionA.votes = 0;
    this.state.poll.optionB.votes = 0;
    this.pollVotesByVoter.clear();
    this.chatPollMeta.uniqueVoters = 0;
    this.emitState();
    return this.state.poll;
  }

  updatePollQuestion(question, labelA, labelB, { resetVotes = false } = {}) {
    if (question) this.state.poll.question = question;
    if (labelA) this.state.poll.optionA.label = labelA;
    if (labelB) this.state.poll.optionB.label = labelB;
    if (resetVotes) {
      this.state.poll.optionA.votes = 0;
      this.state.poll.optionB.votes = 0;
      this.pollVotesByVoter.clear();
      this.chatPollMeta.uniqueVoters = 0;
    }
    this.emitState();
  }

  updateTicker(messages) {
    if (Array.isArray(messages) && messages.length) {
      this.state.ticker = messages;
      this.emitState();
    }
  }

  switchMatch(matchData, meta = {}) {
    const previousMatchId = this.state?.id || null;
    this.history = [];
    this.pollVotesByVoter.clear();
    this.chatPollMeta.uniqueVoters = 0;
    this.uiState.stinger = null;
    this.uiState.lastBallAnimation = null;
    this.lastBallEvent = null;
    this.manualOverrideUntil = 0;
    this.manualOverrideBallCount = null;

    this.state = normalizeMatchState(matchData);
    this.schedulerMeta.activeMatchId = this.state.id;
    if (typeof meta.priority === 'number') {
      this.schedulerMeta.activeMatchPriority = meta.priority;
    }

    const bat = this.state.teams.batting;
    this.commentaryFeed = [
      {
        id: `switch-${Date.now()}`,
        timestamp: new Date().toISOString(),
        eventKey: '1',
        language: 'en',
        mode: this.uiState.commentaryLanguage,
        en: `Switching LIVE to ${this.state.tournament}! ${bat.name} are ${bat.runs}-${bat.wickets} in ${bat.overs}.${bat.ballsInOver} overs.`,
        ur: `${this.state.tournament} کی براہِ راست کوریج میں خوش آمدید! ${bat.name} کا اسکور ${bat.runs}-${bat.wickets} ہے۔`,
        spokenText: '',
        audioUrl: null
      }
    ];

    this.recomputeDerived();
    super.emit('matchSwitch', { previousMatchId, match: this.state, meta });
    this.emitState();
    return this.state;
  }

  switchMatchMetadata(summary, meta = {}) {
    if (!summary || typeof summary !== 'object') return this.state;
    const teamA = summary.teams?.[0] || { code: 'TMA', name: 'Team A' };
    const teamB = summary.teams?.[1] || { code: 'TMB', name: 'Team B' };
    const format = summary.format || 'T20';
    const maxOvers = format === 'ODI' ? 50 : format === 'TEST' ? 90 : 20;
    return this.switchMatch(
      {
        id: summary.id || `match-${Date.now()}`,
        format,
        maxOvers,
        tournament: summary.tournament || summary.title || 'LIVE CRICKET',
        venue: summary.venue || 'International Cricket Stadium',
        status: summary.statusText || (summary.status === 'live' ? 'LIVE • 1ST INNINGS' : 'UPCOMING'),
        teams: {
          batting: { code: teamA.code, name: teamA.name },
          bowling: { code: teamB.code, name: teamB.name }
        }
      },
      meta
    );
  }

  setProviderMeta(meta = {}) {
    if (!meta || typeof meta !== 'object') return;
    Object.assign(this.providerMeta, meta);
    if (!meta.lastUpdatedAt) {
      this.providerMeta.lastUpdatedAt = new Date().toISOString();
    }
    if (meta.manualLocked !== undefined) {
      this.schedulerMeta.manualLock = Boolean(meta.manualLocked);
    }
    this.emitState();
  }

  setSchedulerMeta(meta = {}) {
    if (!meta || typeof meta !== 'object') return;
    Object.assign(this.schedulerMeta, meta);
    if (meta.manualLock !== undefined) {
      this.providerMeta.manualLocked = Boolean(meta.manualLock);
    }
    this.emitState();
  }

  setChatPollMeta(meta = {}) {
    if (!meta || typeof meta !== 'object') return;
    Object.assign(this.chatPollMeta, meta);
    this.emitState();
  }

  setManualLock(locked) {
    const val = Boolean(locked);
    this.providerMeta.manualLocked = val;
    this.schedulerMeta.manualLock = val;
    this.emitState();
  }


  // Keeps the on-air teams in sync with the provider: innings change (swap sides) or a brand new match (reset).
  _alignTeamsToPatch(patch) {
    const inBat = patch.teams?.batting?.name;
    const inBowl = patch.teams?.bowling?.name;
    if (!inBat) return;
    const norm = (x) => String(x || '').trim().toLowerCase();
    const st = this.state;
    const curBat = st.teams.batting;
    const curBowl = st.teams.bowling;
    const resetPlay = () => {
      st.batters = [];
      st.bowler = { id: 'bowl-0', name: 'Bowler', shortName: 'Bowler', style: '', overs: 0, balls: 0, maidens: 0, runs: 0, wickets: 0, initials: 'B', jersey: 0, headshotUrl: null };
      st.nextBatters = [];
      st.currentOver = { number: 1, runs: 0, balls: [] };
      st.previousOver = { number: 0, runs: 0, balls: [] };
      st.wormData = [];
      st.wagonWheel = [];
      st.fallOfWickets = [];
      st.partnership = { runs: 0, balls: 0 };
      st.target = null;
    };
    const PALETTE = [['#059669', '#10b981'], ['#1d4ed8', '#2563eb'], ['#b91c1c', '#ef4444'], ['#7c3aed', '#8b5cf6'], ['#c2410c', '#f97316'], ['#0e7490', '#06b6d4']];
    const mk = (name, code) => {
      let h = 0; for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
      const [a, b] = PALETTE[h % PALETTE.length];
      return { code: code || String(name).slice(0, 3).toUpperCase(), name, primaryColor: a, secondaryColor: b, accentColor: '#facc15', flagEmoji: '',
        runs: 0, wickets: 0, overs: 0, ballsInOver: 0, extras: { wides: 0, noBalls: 0, byes: 0, legByes: 0 } };
    };
    if (norm(inBat) === norm(curBat.name)) return;
    if (norm(inBat) === norm(curBowl.name)) {
      st.teams.batting = curBowl;       // innings change: sides swap
      st.teams.bowling = curBat;
      resetPlay();
      st.teams.batting.runs = 0; st.teams.batting.wickets = 0; st.teams.batting.overs = 0; st.teams.batting.ballsInOver = 0;
      return;
    }
    // different match entirely
    st.teams.batting = mk(inBat, patch.teams.batting.code);
    st.teams.bowling = mk(inBowl || 'Opponent', patch.teams.bowling?.code);
    if (st.teams.bowling.primaryColor === st.teams.batting.primaryColor) st.teams.bowling.primaryColor = '#1d4ed8';
    resetPlay();
    st.innings = 1;
  }

  applyExternalScoreSync(patch) {
    if (!patch || typeof patch !== 'object') {
      return { applied: false, reason: 'empty_patch' };
    }

    if (this.providerMeta.manualLocked || this.schedulerMeta.manualLock) {
      return { applied: false, reason: 'manual_locked' };
    }

    const incomingOvers = typeof patch.overs === 'number'
      ? patch.overs
      : typeof patch.teams?.batting?.overs === 'number'
        ? patch.teams.batting.overs
        : null;
    const incomingBallsInOver = typeof patch.ballsInOver === 'number'
      ? Math.min(5, Math.max(0, patch.ballsInOver))
      : typeof patch.teams?.batting?.ballsInOver === 'number'
        ? Math.min(5, Math.max(0, patch.teams.batting.ballsInOver))
        : 0;
    const incomingLegalBalls = incomingOvers !== null ? incomingOvers * 6 + incomingBallsInOver : null;

    if (!patch.force && Date.now() < this.manualOverrideUntil) {
      if (
        incomingLegalBalls !== null &&
        this.manualOverrideBallCount !== null &&
        incomingLegalBalls > this.manualOverrideBallCount
      ) {
        this.manualOverrideUntil = 0;
        this.manualOverrideBallCount = null;
      } else {
        return { applied: false, reason: 'manual_override_hold' };
      }
    }

    this._alignTeamsToPatch(patch);

    const bat = this.state.teams.batting;
    const bowl = this.state.teams.bowling;
    const prevRuns = bat.runs;
    const prevWickets = bat.wickets;
    const prevOvers = bat.overs;
    const prevBallsInOver = bat.ballsInOver;
    const prevTotalBalls = prevOvers * 6 + prevBallsInOver;
    const overNumberBeforeBall = prevOvers + 1;

    // Metadata updates
    if (patch.tournament) this.state.tournament = patch.tournament;
    if (patch.venue) this.state.venue = patch.venue;
    if (patch.format) this.state.format = patch.format;
    if (typeof patch.maxOvers === 'number') this.state.maxOvers = patch.maxOvers;
    if (patch.toss) this.state.toss = patch.toss;
    if (patch.status) this.state.status = patch.status;
    if (typeof patch.innings === 'number') this.state.innings = patch.innings;
    if (patch.target !== undefined) this.state.target = patch.target;
    if (patch.partnership && typeof patch.partnership === 'object') {
      this.state.partnership = {
        runs: Number(patch.partnership.runs ?? this.state.partnership.runs),
        balls: Number(patch.partnership.balls ?? this.state.partnership.balls)
      };
    }
    if (Array.isArray(patch.fallOfWickets)) this.state.fallOfWickets = clone(patch.fallOfWickets);
    if (patch.previousOver) this.state.previousOver = clone(patch.previousOver);
    if (patch.currentOver) this.state.currentOver = clone(patch.currentOver);
    if (patch.officialWinProb && typeof patch.officialWinProb === 'object') {
      this.state.officialWinProb = clone(patch.officialWinProb);
    }
    if (Array.isArray(patch.latestPerformance) && patch.latestPerformance.length > 0) {
      this.state.latestPerformance = clone(patch.latestPerformance);
    }
    if (patch.udrs && typeof patch.udrs === 'object') {
      this.state.udrs = clone(patch.udrs);
    }
    if (patch.otherBowler && typeof patch.otherBowler === 'object') {
      this.state.otherBowler = clone(patch.otherBowler);
    }
    if (Array.isArray(patch.nextBatters) && patch.nextBatters.length > 0) {
      this.state.nextBatters = clone(patch.nextBatters);
    }
    if (patch.lastWicketText) {
      this.state.lastWicketText = String(patch.lastWicketText);
    }
    if (patch.ballSpeedKph) {
      this.state.ballSpeedKph = String(patch.ballSpeedKph);
    }
    if (Array.isArray(patch.battingCard) && patch.battingCard.length > 0) {
      this.state.battingCard = clone(patch.battingCard);
    }
    if (Array.isArray(patch.bowlingCard) && patch.bowlingCard.length > 0) {
      this.state.bowlingCard = clone(patch.bowlingCard);
    }
    if (Array.isArray(patch.partnerships) && patch.partnerships.length > 0) {
      this.state.partnerships = clone(patch.partnerships);
    }
    if (patch.extrasDetail && typeof patch.extrasDetail === 'object') {
      this.state.extrasDetail = clone(patch.extrasDetail);
    }
    if (patch.teamHits && typeof patch.teamHits === 'object') {
      this.state.teamHits = clone(patch.teamHits);
    }
    if (patch.inningsCurves && typeof patch.inningsCurves === 'object') {
      this.state.inningsCurves = clone(patch.inningsCurves);
    }
    if (Array.isArray(patch.overHistory) && patch.overHistory.length > 0) {
      this.state.overHistory = clone(patch.overHistory);
      this.state.wormData = patch.overHistory.map((o) => ({
        over: o.over,
        runs: o.score,
        wickets: o.wickets,
        overRuns: o.runs,
        wktsInOver: o.wktsInOver
      }));
    }
    if (patch.reviewEvent?.active && this.state.lastReviewDetail !== patch.reviewEvent.detail) {
      this.state.lastReviewDetail = patch.reviewEvent.detail;
      this.uiState.stinger = {
        type: 'DRS',
        label: patch.reviewEvent.label || 'THIRD UMPIRE REVIEW',
        sublabel: patch.reviewEvent.detail || 'DECISION PENDING — CHECKING REPLAYS',
        ts: Date.now()
      };
    }

    // Team name/code updates
    if (patch.teams?.batting) {
      if (patch.teams.batting.code) bat.code = patch.teams.batting.code;
      if (patch.teams.batting.name) bat.name = patch.teams.batting.name;
    }
    if (patch.teams?.bowling) {
      if (patch.teams.bowling.code) bowl.code = patch.teams.bowling.code;
      if (patch.teams.bowling.name) bowl.name = patch.teams.bowling.name;
      if (typeof patch.teams.bowling.runs === 'number') bowl.runs = patch.teams.bowling.runs;
      if (typeof patch.teams.bowling.wickets === 'number') bowl.wickets = patch.teams.bowling.wickets;
      if (typeof patch.teams.bowling.overs === 'number') bowl.overs = patch.teams.bowling.overs;
      if (typeof patch.teams.bowling.ballsInOver === 'number') {
        bowl.ballsInOver = Math.min(5, Math.max(0, patch.teams.bowling.ballsInOver));
      }
    }

    // Batters + headshots
    if (Array.isArray(patch.batters) && patch.batters.length > 0) {
      this.state.batters = patch.batters.slice(0, 2).map((b, i) => {
        const existing =
          this.state.batters.find((eb) => (b.id && eb.id === b.id) || (b.name && eb.name === b.name)) ||
          this.state.batters[i] ||
          {};
        const name = b.name || existing.name || `Batter ${i + 1}`;
        return {
          ...existing,
          id: b.id || existing.id || `bat-${i + 1}`,
          name,
          shortName: b.shortName || existing.shortName || makeShortName(name),
          role: b.role || existing.role || 'RHB',
          runs: b.runs !== undefined ? Number(b.runs) : Number(existing.runs || 0),
          balls: b.balls !== undefined ? Number(b.balls) : Number(existing.balls || 0),
          fours: b.fours !== undefined ? Number(b.fours) : Number(existing.fours || 0),
          sixes: b.sixes !== undefined ? Number(b.sixes) : Number(existing.sixes || 0),
          onStrike: typeof b.onStrike === 'boolean' ? b.onStrike : (existing.onStrike ?? i === 0),
          initials: b.initials || existing.initials || makeInitials(name),
          jersey: b.jersey ?? existing.jersey ?? (10 + i),
          headshotUrl: b.headshotUrl !== undefined ? b.headshotUrl : (existing.headshotUrl ?? null)
        };
      });
    }

    // Bowler + headshot
    if (patch.bowler && typeof patch.bowler === 'object') {
      const existing = this.state.bowler || {};
      const b = patch.bowler;
      const name = b.name || existing.name || 'Bowler';
      this.state.bowler = {
        ...existing,
        id: b.id || existing.id || 'bowl-1',
        name,
        shortName: b.shortName || existing.shortName || makeShortName(name),
        style: b.style || existing.style || 'Right-Arm Fast',
        overs: b.overs !== undefined ? Number(b.overs) : Number(existing.overs || 0),
        balls: b.balls !== undefined ? Math.min(5, Math.max(0, Number(b.balls))) : Number(existing.balls || 0),
        maidens: b.maidens !== undefined ? Number(b.maidens) : Number(existing.maidens || 0),
        runs: b.runs !== undefined ? Number(b.runs) : Number(existing.runs || 0),
        wickets: b.wickets !== undefined ? Number(b.wickets) : Number(existing.wickets || 0),
        initials: b.initials || existing.initials || makeInitials(name),
        jersey: b.jersey ?? existing.jersey ?? 50,
        headshotUrl: b.headshotUrl !== undefined ? b.headshotUrl : (existing.headshotUrl ?? null)
      };
      const rIdx = this.state.bowlingRoster.findIndex((rb) => rb.id === this.state.bowler.id || rb.name === this.state.bowler.name);
      if (rIdx >= 0) {
        this.state.bowlingRoster[rIdx] = clone(this.state.bowler);
      } else {
        this.state.bowlingRoster.push(clone(this.state.bowler));
      }
    }

    // Totals
    const nextRuns = typeof patch.runs === 'number' ? patch.runs : patch.teams?.batting?.runs;
    const nextWickets = typeof patch.wickets === 'number' ? patch.wickets : patch.teams?.batting?.wickets;
    if (typeof nextRuns === 'number') bat.runs = nextRuns;
    if (typeof nextWickets === 'number') bat.wickets = nextWickets;
    if (incomingOvers !== null) {
      bat.overs = incomingOvers;
      bat.ballsInOver = incomingBallsInOver;
    }

    const newTotalBalls = bat.overs * 6 + bat.ballsInOver;
    const deltaBalls = newTotalBalls - prevTotalBalls;
    const deltaRuns = bat.runs - prevRuns;
    const deltaWickets = bat.wickets - prevWickets;

    let detectedBallEvent = null;
    const explicitBall = patch.lastBall && typeof patch.lastBall === 'object' ? patch.lastBall : null;
    const explicitId = explicitBall?.id || explicitBall?.ballKey || null;
    const isNewExplicitBall = Boolean(
      explicitBall &&
      ((explicitId && explicitId !== this.lastBallEvent?.id && explicitId !== this.lastBallEvent?.ballKey) ||
        deltaBalls > 0 ||
        deltaRuns > 0 ||
        deltaWickets > 0)
    );
    const isInferredSingleBall = Boolean(
      !explicitBall &&
      ((deltaBalls === 1 && deltaRuns >= 0 && deltaWickets >= 0) ||
        (deltaBalls === 0 && (deltaRuns > 0 || deltaWickets > 0)))
    );

    if (isNewExplicitBall || isInferredSingleBall) {
      const runs = explicitBall ? Number(explicitBall.runs || 0) : Math.max(0, deltaRuns);
      const extra = explicitBall ? (explicitBall.extra || explicitBall.extraType || null) : null;
      const isWicket = explicitBall ? Boolean(explicitBall.isWicket) : deltaWickets > 0;
      const striker = this.state.batters.find((b) => b.onStrike) || this.state.batters[0] || { name: 'Batter', shortName: 'Batter' };
      const bowler = this.state.bowler || { name: 'Bowler', shortName: 'Bowler' };

      let ballLabel = String(runs);
      if (isWicket) ballLabel = 'W';
      else if (extra === 'WD') ballLabel = runs > 0 ? `${runs + 1}Wd` : 'Wd';
      else if (extra === 'NB') ballLabel = runs > 0 ? `${runs + 1}Nb` : 'Nb';

      if (!patch.currentOver) {
        if (Array.isArray(patch.currentOverBalls)) {
          this.state.currentOver = {
            number: bat.overs + 1,
            runs: this.state.currentOver.runs + Math.max(0, deltaRuns),
            balls: patch.currentOverBalls
          };
        } else {
          this.state.currentOver.balls.push(ballLabel);
          this.state.currentOver.runs += Math.max(0, deltaRuns);
        }
        if (bat.overs > prevOvers) {
          this.state.wormData.push({ over: bat.overs, runs: bat.runs, wickets: bat.wickets });
          if (this.state.wormData.length > 20) this.state.wormData.shift();
          this.state.previousOver = clone(this.state.currentOver);
          this.state.currentOver = { number: bat.overs + 1, runs: 0, balls: [] };
        }
      }

      const angle = Math.floor(Math.random() * 360);
      if (runs > 0 || isWicket) {
        const dist = isWicket ? 0.35 : runs === 6 ? 0.96 : runs === 4 ? 0.89 : runs >= 2 ? 0.62 : 0.42;
        this.state.wagonWheel.push({
          angle,
          distance: dist,
          runs: isWicket ? 0 : runs,
          isWicket,
          batter: striker.shortName
        });
        if (this.state.wagonWheel.length > 28) this.state.wagonWheel.shift();
      }

      let eventKey = String(runs);
      let stinger = null;
      if (isWicket) {
        eventKey = 'W';
        stinger = { type: 'WICKET', label: 'BIG WICKET!', sublabel: `${striker.name} OUT • ${bowler.shortName} strikes!`, ts: Date.now() };
      } else if (extra === 'WD') {
        eventKey = 'WD';
        stinger = { type: 'WIDE', label: runs > 0 ? `WIDE +${runs + 1}` : 'WIDE +1', sublabel: `${bowler.shortName} strays down the leg/off side`, ts: Date.now() };
      } else if (extra === 'NB') {
        eventKey = 'NB';
        stinger = { type: 'FREEHIT', label: 'NO BALL • FREE HIT!', sublabel: `${bowler.shortName} oversteps — Free Hit coming up!`, ts: Date.now() };
      } else if (extra === 'LB') {
        eventKey = String(runs);
        stinger = { type: 'EXTRA', label: `LEG BYE +${runs || 1}`, sublabel: `${bat.name} add ${runs || 1} to the total`, ts: Date.now() };
      } else if (extra === 'B') {
        eventKey = String(runs);
        stinger = { type: 'EXTRA', label: `BYE +${runs || 1}`, sublabel: `${bat.name} sneak ${runs || 1} extra`, ts: Date.now() };
      } else if (runs === 6) {
        stinger = { type: 'SIX', label: 'MAXIMUM SIX!', sublabel: `${striker.name} sends it into the stands!`, ts: Date.now() };
      } else if (runs === 4) {
        stinger = { type: 'FOUR', label: 'CRACKING FOUR!', sublabel: `${striker.name} pierces the field!`, ts: Date.now() };
      } else if (runs >= 1 && runs <= 3) {
        stinger = { type: 'RUN', label: runs === 1 ? '1 RUN' : `${runs} RUNS`, sublabel: `${striker.name} (${striker.runs}) • ${bat.name} ${bat.runs}-${bat.wickets}`, ts: Date.now() };
      } else {
        stinger = { type: 'DOT', label: 'DOT BALL', sublabel: `Tight line from ${bowler.shortName}`, ts: Date.now() };
      }

      this.uiState.lastBallAnimation = { angle, runs, isWicket, extra, label: ballLabel, ts: Date.now() };
      this.uiState.stinger = stinger;

      const comm = this.commentaryEngine.generate(eventKey, {
        batter: striker.name,
        bowler: bowler.name,
        team: bat.name,
        bowlingTeam: bowl.name,
        score: `${bat.runs}-${bat.wickets}`
      });
      if (explicitBall?.commentaryEn) comm.en = explicitBall.commentaryEn;
      if (explicitBall?.commentaryUr) comm.ur = explicitBall.commentaryUr;
      this.commentaryFeed.unshift(comm);
      if (this.commentaryFeed.length > 25) this.commentaryFeed.pop();

      this.ballSeq += 1;
      const isFinalOver = Boolean(this.state.maxOvers && overNumberBeforeBall >= this.state.maxOvers);
      this.lastBallEvent = {
        id: explicitBall?.id || `ball-${Date.now()}-${this.ballSeq}`,
        ballKey: explicitBall?.ballKey || null,
        runs,
        isFour: !isWicket && extra !== 'WD' && runs === 4,
        isSix: !isWicket && extra !== 'WD' && runs === 6,
        isWicket,
        isExtra: Boolean(extra),
        extraType: extra,
        isFinalOver,
        commentaryEn: comm.en,
        commentaryUr: comm.ur,
        audioUrl: comm.audioUrl || null,
        source: patch.source || patch.provider || this.providerMeta.activeProvider || 'external',
        timestamp: new Date().toISOString()
      };
      detectedBallEvent = this.lastBallEvent;
    } else {
      // Replace stale 0-0 switch placeholder or sync real latest ball-by-ball commentary from provider
      const top = this.commentaryFeed[0];
      const isPlaceholder = !top || String(top.id || '').startsWith('switch-');
      const incomingEn = typeof patch.latestCommentaryEn === 'string' && patch.latestCommentaryEn.trim()
        ? patch.latestCommentaryEn.trim()
        : null;
      const hasNewLiveText = incomingEn && (!top || top.en !== incomingEn);
      if (isPlaceholder || hasNewLiveText) {
        const oversLabel = `${bat.overs}.${bat.ballsInOver}`;
        const enText = incomingEn || `${bat.name} are ${bat.runs}-${bat.wickets} (${oversLabel} ov) vs ${bowl.name}. ${this.state.status || ''}`.trim();
        const urText = `براہِ راست اپڈیٹ: ${bat.name} کا اسکور ${bat.runs} رنز ${bat.wickets} وکٹوں کے نقصان پر (${oversLabel} اوورز) — مقابلہ ${bowl.name} کے خلاف جاری ہے۔`;
        const entry = {
          id: `live-sync-${Date.now()}`,
          timestamp: new Date().toISOString(),
          eventKey: 'LIVE',
          language: this.uiState.commentaryLanguage === 'en' ? 'en' : 'ur',
          mode: this.uiState.commentaryLanguage,
          en: enText,
          ur: urText,
          spokenText: '',
          audioUrl: null
        };
        if (isPlaceholder && this.commentaryFeed.length > 0) {
          this.commentaryFeed[0] = entry;
        } else {
          this.commentaryFeed.unshift(entry);
          if (this.commentaryFeed.length > 25) this.commentaryFeed.pop();
        }
      }
    }

    this.recomputeDerived();
    const snapshot = this.getSnapshot();
    if (detectedBallEvent) {
      super.emit('ball', detectedBallEvent, snapshot);
    }
    super.emit('state', snapshot);
    return { applied: true, ballDetected: Boolean(detectedBallEvent), lastBallEvent: detectedBallEvent };
  }
}

module.exports = { MatchStateManager, normalizeMatchState };
