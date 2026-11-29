const test = require('node:test');
const assert = require('node:assert');
const { MatchManager, resolveTeamBranding } = require('../../server/manager/matchManager');
const { MatchStateManager } = require('../../server/state');
const { AICommentaryEngine } = require('../../server/commentary/aiCommentary');

test('resolveTeamBranding resolves international flags and deterministic colors for any club/franchise', () => {
  const ind = resolveTeamBranding({ name: 'India', code: 'IND' });
  assert.strictEqual(ind.flagUrl, '/flags/in.png');
  const wi = resolveTeamBranding({ name: 'West Indies', code: 'WI' });
  assert.strictEqual(wi.flagUrl, '/flags/jm.png');
  const club = resolveTeamBranding({ name: 'Lahore Qalandars', code: 'LQ' });
  assert.strictEqual(club.flagUrl, null);
  assert.ok(club.primaryColor.startsWith('#'));
});

test('MatchManager updates live parameters and creates custom future matches cleanly', () => {
  const sm = new MatchStateManager(new AICommentaryEngine());
  const feed = { setMode() {}, setMatch() {}, getStatus() { return { mode: 'auto' }; }, discoverLiveMatches: async () => [] };
  const autoRunner = { priorityTokens: ['PAK', 'IND'], manualLock: false, setManualLock(v) { this.manualLock = v; }, setEnabled() {} };
  const mm = new MatchManager({ stateManager: sm, feed, autoRunner });

  const custom = mm.createCustomMatch({
    tournament: 'PSL 2026 • FINAL',
    venue: 'Gaddafi Stadium, Lahore',
    format: 'T20',
    battingTeam: { name: 'Lahore Qalandars', code: 'LQ' },
    bowlingTeam: { name: 'Karachi Kings', code: 'KK' },
    poll: { question: 'WHO WINS PSL FINAL?' },
    ticker: 'PSL 2026 FINAL LIVE | SUBSCRIBE NOW'
  });

  assert.strictEqual(custom.ok, true);
  assert.strictEqual(sm.state.tournament, 'PSL 2026 • FINAL');
  assert.strictEqual(sm.state.teams.batting.name, 'Lahore Qalandars');
  assert.strictEqual(sm.state.teams.bowling.name, 'Karachi Kings');
  assert.strictEqual(sm.state.poll.question, 'WHO WINS PSL FINAL?');
  assert.deepStrictEqual(sm.state.ticker, ['PSL 2026 FINAL LIVE', 'SUBSCRIBE NOW']);

  mm.updateMatchParams({ priorityTokens: 'PSL,IPL,AUS,ENG' });
  assert.deepStrictEqual(autoRunner.priorityTokens, ['PSL', 'IPL', 'AUS', 'ENG']);
});
