const fs = require('fs');
const path = require('path');

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function calcOversFloat(overs, balls) {
  return overs + balls / 6;
}

function formatOvers(overs, balls) {
  return `${overs}.${balls}`;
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

class MatchStateManager {
  constructor(commentaryEngine) {
    this.commentaryEngine = commentaryEngine;
    this.history = [];
    this.listeners = new Set();
    this.uiState = {
      activeStage: 'auto', // 'auto' | 'pitch' | 'analytics' | 'projected'
      commentaryLanguage: commentaryEngine.language,
      feedMode: 'manual', // 'manual' | 'simulator' | 'api'
      stinger: null, // { type: 'FOUR'|'SIX'|'WICKET'|'FIFTY'|'HUNDRED', label, sublabel, ts }
      lastBallAnimation: null
    };
    this.commentaryFeed = [];
    this.state = this.loadPresetFile('pak_a_vs_sl_a_asian_rising_stars_final.json');
    this.recomputeDerived();
  }

  loadPresetFile(filename) {
    const filePath = path.join(__dirname, '..', 'data', 'presets', filename);
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    this.history = [];
    this.uiState.stinger = null;
    this.uiState.lastBallAnimation = null;
    this.state = raw;
    this.commentaryFeed = [
      {
        id: 'init-1',
        timestamp: new Date().toISOString(),
        eventKey: '1',
        language: 'en',
        mode: this.uiState.commentaryLanguage,
        en: `Welcome to LIVE coverage of ${raw.tournament}! ${raw.teams.batting.name} are ${raw.teams.batting.runs}-${raw.teams.batting.wickets} in ${raw.teams.batting.overs}.${raw.teams.batting.ballsInOver} overs.`,
        ur: `${raw.tournament} کی براہِ راست کوریج میں خوش آمدید! ${raw.teams.batting.name} کا اسکور ${raw.teams.batting.runs}-${raw.teams.batting.wickets} ہے۔`,
        spokenText: ''
      }
    ];
    this.recomputeDerived();
    this.emit();
    return this.state;
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    const payload = this.getSnapshot();
    for (const fn of this.listeners) {
      try {
        fn(payload);
      } catch (_) {}
    }
  }

  getSnapshot() {
    return {
      match: this.state,
      ui: this.uiState,
      commentary: this.commentaryFeed.slice(0, 8),
      serverTime: new Date().toISOString()
    };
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

    // Dynamic Win Probability Model (heuristic broadcast estimator)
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
    this.emit();
    return true;
  }

  recordBall({ runs = 0, extra = null, isWicket = false, shotAngle = null }) {
    this.pushHistory();
    const batTeam = this.state.teams.batting;
    const bowlTeam = this.state.teams.bowling;
    const striker = this.state.batters.find((b) => b.onStrike) || this.state.batters[0];
    const bowler = this.state.bowler;

    const isLegalBall = extra !== 'WD' && extra !== 'NB';
    const extraRuns = extra === 'WD' || extra === 'NB' ? 1 : 0;
    const totalBallRuns = runs + extraRuns;

    // Update team score
    batTeam.runs += totalBallRuns;
    if (extra === 'WD') batTeam.extras.wides += 1;
    if (extra === 'NB') batTeam.extras.noBalls += 1;

    // Update bowler
    bowler.runs += totalBallRuns;

    // Update partnership
    this.state.partnership.runs += totalBallRuns;
    if (isLegalBall) this.state.partnership.balls += 1;

    // Batter runs & milestones
    const prevBatterRuns = striker.runs;
    if (extra !== 'WD') {
      striker.runs += runs;
      if (isLegalBall) striker.balls += 1;
      if (runs === 4) striker.fours += 1;
      if (runs === 6) striker.sixes += 1;
    }

    // Ball label for over strip
    let ballLabel = String(runs);
    if (isWicket) ballLabel = 'W';
    else if (extra === 'WD') ballLabel = runs > 0 ? `${runs + 1}Wd` : 'Wd';
    else if (extra === 'NB') ballLabel = runs > 0 ? `${runs + 1}Nb` : 'Nb';

    this.state.currentOver.balls.push(ballLabel);
    this.state.currentOver.runs += totalBallRuns;

    // Wagon wheel shot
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

    // Determine event key & broadcast stinger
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
      // Bring in next batter
      const next = this.state.nextBatters.shift();
      if (next) {
        const idx = this.state.batters.findIndex((b) => b.id === striker.id);
        this.state.batters[idx] = {
          ...next,
          runs: 0,
          balls: 0,
          fours: 0,
          sixes: 0,
          onStrike: true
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

    // Check milestones (50 / 100)
    if (!isWicket && prevBatterRuns < 50 && striker.runs >= 50) {
      eventKey = 'FIFTY';
      stinger = { type: 'FIFTY', label: 'HALF CENTURY!', sublabel: `${striker.name} • 50* (${striker.balls})`, ts: Date.now() };
    } else if (!isWicket && prevBatterRuns < 100 && striker.runs >= 100) {
      eventKey = 'HUNDRED';
      stinger = { type: 'HUNDRED', label: 'SENSATIONAL 100!', sublabel: `${striker.name} • ${striker.runs}* (${striker.balls})`, ts: Date.now() };
    }

    // Strike rotation on odd runs
    if (!isWicket && runs % 2 === 1) {
      this.swapStrikeInternal();
    }

    // Advance legal ball & over
    if (isLegalBall) {
      batTeam.ballsInOver += 1;
      bowler.balls += 1;

      if (batTeam.ballsInOver >= 6) {
        batTeam.overs += 1;
        batTeam.ballsInOver = 0;
        bowler.overs += 1;
        bowler.balls = 0;

        // Sync bowler into roster
        const rIdx = this.state.bowlingRoster.findIndex((b) => b.id === bowler.id);
        if (rIdx >= 0) this.state.bowlingRoster[rIdx] = clone(bowler);

        // Save worm checkpoint
        this.state.wormData.push({
          over: batTeam.overs,
          runs: batTeam.runs,
          wickets: batTeam.wickets
        });
        if (this.state.wormData.length > 20) this.state.wormData.shift();

        // Roll over strips
        this.state.previousOver = clone(this.state.currentOver);
        this.state.currentOver = {
          number: batTeam.overs + 1,
          runs: 0,
          balls: []
        };

        // Swap strike at end of over
        this.swapStrikeInternal();

        // Rotate bowler automatically from roster for smooth continuous broadcast
        const nextBowlerIdx = (rIdx + 1) % this.state.bowlingRoster.length;
        this.state.bowler = clone(this.state.bowlingRoster[nextBowlerIdx]);
      }
    }

    this.uiState.stinger = stinger;
    this.recomputeDerived();

    // Generate bilingual AI commentary
    const comm = this.commentaryEngine.generate(eventKey, {
      batter: striker.name,
      bowler: bowler.name,
      team: batTeam.name,
      bowlingTeam: bowlTeam.name,
      score: `${batTeam.runs}-${batTeam.wickets}`
    });
    this.commentaryFeed.unshift(comm);
    if (this.commentaryFeed.length > 25) this.commentaryFeed.pop();

    this.emit();
    return { stinger, commentary: comm };
  }

  swapStrikeInternal() {
    if (this.state.batters.length >= 2) {
      this.state.batters[0].onStrike = !this.state.batters[0].onStrike;
      this.state.batters[1].onStrike = !this.state.batters[1].onStrike;
    }
  }

  swapStrike() {
    this.swapStrikeInternal();
    this.emit();
  }

  setStage(stage) {
    if (['auto', 'pitch', 'analytics', 'projected'].includes(stage)) {
      this.uiState.activeStage = stage;
      this.emit();
    }
  }

  setCommentaryLanguage(lang) {
    this.uiState.commentaryLanguage = this.commentaryEngine.setLanguage(lang);
    this.emit();
  }

  setFeedMode(mode) {
    if (['manual', 'simulator', 'api'].includes(mode)) {
      this.uiState.feedMode = mode;
      this.emit();
    }
  }

  votePoll(option, count = 1) {
    if (option === 'A') this.state.poll.optionA.votes += count;
    if (option === 'B') this.state.poll.optionB.votes += count;
    this.emit();
  }

  updatePollQuestion(question, labelA, labelB) {
    if (question) this.state.poll.question = question;
    if (labelA) this.state.poll.optionA.label = labelA;
    if (labelB) this.state.poll.optionB.label = labelB;
    this.emit();
  }

  updateTicker(messages) {
    if (Array.isArray(messages) && messages.length) {
      this.state.ticker = messages;
      this.emit();
    }
  }

  applyExternalScoreSync(patch) {
    // Used by Hybrid Cricket API poller to reconcile live external score smoothly
    if (!patch) return;
    const bat = this.state.teams.batting;
    if (typeof patch.runs === 'number') bat.runs = patch.runs;
    if (typeof patch.wickets === 'number') bat.wickets = patch.wickets;
    if (typeof patch.overs === 'number') bat.overs = patch.overs;
    if (typeof patch.ballsInOver === 'number') bat.ballsInOver = patch.ballsInOver;
    if (patch.status) this.state.status = patch.status;
    this.recomputeDerived();
    this.emit();
  }
}

module.exports = { MatchStateManager };
