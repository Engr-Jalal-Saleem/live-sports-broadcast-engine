const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

function sanitizeCsvCell(val) {
  return String(val ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/,/g, ';')
    .trim();
}

function execGsheets(args, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    execFile('gsheets', args, { timeout: timeoutMs }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
      } else {
        resolve({ stdout, stderr });
      }
    });
  });
}

class SheetsTracker {
  constructor({
    sheetId = process.env.GOOGLE_SHEET_ID || '',
    rootDir = path.join(__dirname, '..', '..'),
    execImpl = execGsheets
  } = {}) {
    this.sheetId = String(sheetId || '').trim();
    this.rootDir = rootDir;
    this.execImpl = execImpl;
    this.localLogPath = path.join(rootDir, 'data', 'kpi_log.jsonl');
    this.lastSyncAt = null;
    this.lastError = null;
    this.rowsLogged = 0;
  }

  isConfigured() {
    return Boolean(this.sheetId);
  }

  _writeLocal(type, payload) {
    try {
      fs.mkdirSync(path.dirname(this.localLogPath), { recursive: true });
      fs.appendFileSync(this.localLogPath, `${JSON.stringify({ ts: new Date().toISOString(), type, ...payload })}\n`);
    } catch (_) {}
  }

  async _appendRow(tabName, cells) {
    const csvLine = cells.map(sanitizeCsvCell).join(',');
    this._writeLocal(tabName, { cells });
    if (!this.sheetId) {
      return { ok: true, remote: false, reason: 'no_sheet_id' };
    }
    try {
      await this.execImpl(['mutate', 'append', this.sheetId, tabName, csvLine]);
      this.lastSyncAt = new Date().toISOString();
      this.lastError = null;
      this.rowsLogged += 1;
      return { ok: true, remote: true, tabName };
    } catch (err) {
      this.lastError = err.message;
      return { ok: false, remote: false, error: err.message };
    }
  }

  async logSchedule(entry) {
    return this._appendRow('Match_Schedule', [
      new Date().toISOString(),
      entry.matchId || entry.id || '',
      entry.title || '',
      entry.tournament || '',
      entry.format || '',
      entry.status || '',
      entry.priority ?? 0,
      entry.provider || '',
      entry.autoSelected ? 'YES' : 'NO'
    ]);
  }

  async logKpiSnapshot(snapshot, rtmpStatus = {}, audioStatus = {}) {
    const m = snapshot?.match || {};
    const bat = m.teams?.batting || {};
    const bowl = m.teams?.bowling || {};
    const poll = m.poll || {};
    const totalVotes = Number(poll.optionA?.votes || 0) + Number(poll.optionB?.votes || 0);
    return this._appendRow('Live_Stream_KPIs', [
      new Date().toISOString(),
      m.id || '',
      `${bat.name || 'Team A'} vs ${bowl.name || 'Team B'}`,
      `${bat.runs ?? 0}-${bat.wickets ?? 0} (${m.derived?.oversText || '0.0'})`,
      snapshot?.providerMeta?.activeProvider || snapshot?.feed?.activeProvider || 'unknown',
      snapshot?.providerMeta?.latencyMs ?? '',
      rtmpStatus?.landscape?.status || 'idle',
      rtmpStatus?.portrait?.status || 'idle',
      totalVotes,
      audioStatus?.targetLufs ?? -16
    ]);
  }

  async logHighlightClip(clip) {
    return this._appendRow('Highlights_Queue', [
      new Date().toISOString(),
      clip.id || '',
      clip.matchId || '',
      clip.eventTag || '',
      clip.title || '',
      clip.resolution || '1080x1920',
      clip.durationSec ?? 6,
      'READY_FOR_PUBLISH'
    ]);
  }

  getStatus() {
    return {
      configured: this.isConfigured(),
      sheetId: this.sheetId || null,
      sheetUrl: this.sheetId ? `https://docs.google.com/spreadsheets/d/${this.sheetId}/edit` : null,
      lastSyncAt: this.lastSyncAt,
      lastError: this.lastError,
      rowsLogged: this.rowsLogged,
      localLogPath: this.localLogPath
    };
  }
}

module.exports = { SheetsTracker, sanitizeCsvCell };
