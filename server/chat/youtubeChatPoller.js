const YOUTUBE_API_BASE = 'https://www.googleapis.com/youtube/v3';
const STRICT_VOTE_REGEX = /^\s*([12])\s*$/;
const TERMINAL_REASONS = new Set(['liveChatEnded', 'liveChatDisabled', 'quotaExceeded', 'forbidden']);

function parseChatVote(text) {
  if (typeof text !== 'string') return null;
  const match = text.match(STRICT_VOTE_REGEX);
  if (!match) return null;
  return match[1] === '1' ? 'A' : 'B';
}

class YouTubeChatPoller {
  constructor({ stateManager, config = {}, env = process.env, fetchImpl = globalThis.fetch } = {}) {
    this.stateManager = stateManager;
    this.env = env;
    this.fetchImpl = fetchImpl;

    this.apiKey = config.apiKey ?? env.YOUTUBE_API_KEY ?? '';
    this.videoId = config.videoId ?? env.YOUTUBE_VIDEO_ID ?? '';
    this.liveChatId = config.liveChatId ?? env.YOUTUBE_LIVE_CHAT_ID ?? '';
    this.minPollMs = Math.max(1000, Number(config.minPollMs ?? env.YOUTUBE_CHAT_MIN_POLL_MS ?? 5000));

    this.status = 'standby'; // 'standby' | 'active' | 'paused' | 'error'
    this.stopReason = null;
    this.nextPageToken = null;
    this.lastPollDelayMs = this.minPollMs;
    this.totalVotesProcessed = 0;
    this.seenMessageIds = new Set();
    this.timer = null;
    this.running = false;

    this._syncMeta();
  }

  isConfigured() {
    return Boolean(this.apiKey && (this.videoId || this.liveChatId));
  }

  _syncMeta() {
    if (typeof this.stateManager?.setChatPollMeta !== 'function') return;
    this.stateManager.setChatPollMeta({
      status: this.status,
      liveChatId: this.liveChatId || null,
      totalVotesProcessed: this.totalVotesProcessed,
      uniqueVoters: typeof this.stateManager.getPollUniqueVoterCount === 'function'
        ? this.stateManager.getPollUniqueVoterCount()
        : (this.stateManager.chatPollMeta?.uniqueVoters || 0)
    });
  }

  getStatus() {
    return {
      status: this.status,
      running: this.running,
      configured: this.isConfigured(),
      hasApiKey: Boolean(this.apiKey),
      videoId: this.videoId || null,
      liveChatId: this.liveChatId || null,
      minPollMs: this.minPollMs,
      lastPollDelayMs: this.lastPollDelayMs,
      totalVotesProcessed: this.totalVotesProcessed,
      uniqueVoters: typeof this.stateManager?.getPollUniqueVoterCount === 'function'
        ? this.stateManager.getPollUniqueVoterCount()
        : 0,
      stopReason: this.stopReason
    };
  }

  configure(cfg = {}) {
    const prevVideoId = this.videoId;
    const prevChatId = this.liveChatId;

    if (cfg.apiKey !== undefined) this.apiKey = String(cfg.apiKey || '');
    if (cfg.videoId !== undefined) this.videoId = String(cfg.videoId || '');
    if (cfg.liveChatId !== undefined) this.liveChatId = String(cfg.liveChatId || '');
    if (cfg.minPollMs !== undefined && Number(cfg.minPollMs) > 0) {
      this.minPollMs = Math.max(1000, Number(cfg.minPollMs));
    }

    if (this.videoId !== prevVideoId || this.liveChatId !== prevChatId) {
      this.nextPageToken = null;
      this.seenMessageIds.clear();
      if (this.videoId !== prevVideoId && cfg.liveChatId === undefined) {
        this.liveChatId = '';
      }
    }

    this.stopReason = null;
    if (!this.isConfigured()) {
      this.stop();
      this.status = 'standby';
      this._syncMeta();
      return this.getStatus();
    }

    if (cfg.enabled === false) {
      this.stop();
      this.status = 'paused';
      this._syncMeta();
      return this.getStatus();
    }

    if (cfg.autoStart || cfg.enabled === true || this.running) {
      this.start();
    } else {
      this._syncMeta();
    }
    return this.getStatus();
  }

  async resolveLiveChatId() {
    if (this.liveChatId) return this.liveChatId;
    if (!this.apiKey || !this.videoId) {
      this.status = 'standby';
      this._syncMeta();
      return null;
    }

    const url = `${YOUTUBE_API_BASE}/videos?part=liveStreamingDetails&id=${encodeURIComponent(this.videoId)}&key=${encodeURIComponent(this.apiKey)}`;
    const res = await this.fetchImpl(url);
    const json = await res.json();

    if (!res.ok) {
      const reason = json?.error?.errors?.[0]?.reason || `http_${res.status}`;
      this.stopReason = reason;
      this.status = TERMINAL_REASONS.has(reason) ? 'paused' : 'error';
      this.stop();
      this._syncMeta();
      return null;
    }

    const chatId = json?.items?.[0]?.liveStreamingDetails?.activeLiveChatId || null;
    if (!chatId) {
      this.stopReason = 'no_active_live_chat';
      this.status = 'paused';
      this._syncMeta();
      return null;
    }

    this.liveChatId = chatId;
    this._syncMeta();
    return chatId;
  }

  processMessage({ id = null, text = '', channelId = null, author = null } = {}) {
    if (id) {
      if (this.seenMessageIds.has(id)) {
        return { accepted: false, reason: 'duplicate_message' };
      }
      this.seenMessageIds.add(id);
      if (this.seenMessageIds.size > 5000) {
        const first = this.seenMessageIds.values().next().value;
        this.seenMessageIds.delete(first);
      }
    }

    const option = parseChatVote(text);
    if (!option) {
      return { accepted: false, reason: 'not_a_vote' };
    }

    const voterId = channelId || author || null;
    const res = this.stateManager.votePoll(option, voterId || 1);
    if (res?.accepted) {
      this.totalVotesProcessed += 1;
      this._syncMeta();
    }
    return res;
  }

  simulateVote(textOrPayload, voterIdArg) {
    let option = null;
    let voterId = voterIdArg || null;

    if (textOrPayload && typeof textOrPayload === 'object') {
      const { option: opt, text, message, voterId: vId, channelId, author, authorName } = textOrPayload;
      voterId = vId || channelId || author || authorName || null;
      if (typeof text === 'string' || typeof message === 'string') {
        option = parseChatVote(text ?? message);
      } else if (opt !== undefined) {
        const norm = String(opt).trim().toUpperCase();
        if (norm === '1' || norm === 'A') option = 'A';
        else if (norm === '2' || norm === 'B') option = 'B';
      }
    } else if (typeof textOrPayload === 'string' || typeof textOrPayload === 'number') {
      const raw = String(textOrPayload).trim().toUpperCase();
      if (raw === 'A') option = 'A';
      else if (raw === 'B') option = 'B';
      else option = parseChatVote(String(textOrPayload));
    }

    if (!option) {
      return { accepted: false, reason: 'invalid_vote' };
    }

    const res = this.stateManager.votePoll(option, voterId || 1);
    if (res?.accepted) {
      this.totalVotesProcessed += 1;
      this._syncMeta();
    }
    return res;
  }

  async pollOnce() {
    if (!this.isConfigured()) {
      this.status = 'standby';
      this._syncMeta();
      return { stopped: true, reason: 'standby' };
    }

    if (!this.liveChatId) {
      const resolved = await this.resolveLiveChatId();
      if (!resolved) {
        return { stopped: true, reason: this.stopReason || 'no_active_live_chat' };
      }
    }

    let url = `${YOUTUBE_API_BASE}/liveChat/messages?liveChatId=${encodeURIComponent(this.liveChatId)}&part=snippet,authorDetails&key=${encodeURIComponent(this.apiKey)}`;
    if (this.nextPageToken) {
      url += `&pageToken=${encodeURIComponent(this.nextPageToken)}`;
    }

    let res;
    let json;
    try {
      res = await this.fetchImpl(url);
      json = await res.json();
    } catch (err) {
      this.status = 'error';
      this.stopReason = err?.message || 'network_error';
      this._syncMeta();
      return { stopped: false, error: this.stopReason, nextDelayMs: this.minPollMs };
    }

    if (!res.ok) {
      const reason = json?.error?.errors?.[0]?.reason || `http_${res.status}`;
      if (TERMINAL_REASONS.has(reason) || res.status === 403 || res.status === 404) {
        this.stop();
        this.status = 'paused';
        this.stopReason = reason;
        this._syncMeta();
        return { stopped: true, reason };
      }
      this.status = 'error';
      this.stopReason = reason;
      this._syncMeta();
      return { stopped: false, reason, nextDelayMs: this.minPollMs };
    }

    if (json?.offlineAt) {
      this.stop();
      this.status = 'paused';
      this.stopReason = 'offlineAt';
      this._syncMeta();
      return { stopped: true, reason: 'offlineAt' };
    }

    this.status = 'active';
    this.stopReason = null;
    if (json?.nextPageToken) {
      this.nextPageToken = json.nextPageToken;
    }

    let acceptedCount = 0;
    const items = Array.isArray(json?.items) ? json.items : [];
    for (const item of items) {
      const text = item?.snippet?.displayMessage ?? item?.snippet?.textMessageDetails?.messageText ?? '';
      const channelId = item?.authorDetails?.channelId || null;
      if (!channelId) continue;
      const result = this.processMessage({
        id: item?.id || null,
        text,
        channelId
      });
      if (result?.accepted) acceptedCount += 1;
    }

    const nextDelayMs = Math.max(this.minPollMs, Number(json?.pollingIntervalMillis || 0));
    this.lastPollDelayMs = nextDelayMs;
    this._syncMeta();
    return {
      stopped: false,
      messagesChecked: items.length,
      votesAccepted: acceptedCount,
      nextDelayMs,
      nextPageToken: this.nextPageToken
    };
  }

  start() {
    if (!this.isConfigured()) {
      this.status = 'standby';
      this._syncMeta();
      return this.getStatus();
    }
    if (this.running) return this.getStatus();
    this.running = true;
    this.status = 'active';
    this.stopReason = null;
    this._syncMeta();

    const loop = async () => {
      if (!this.running) return;
      const res = await this.pollOnce();
      if (!this.running || res?.stopped) return;
      const delay = Math.max(this.minPollMs, Number(res?.nextDelayMs || this.minPollMs));
      this.timer = setTimeout(loop, delay);
      if (typeof this.timer.unref === 'function') this.timer.unref();
    };
    loop().catch(() => {});
    return this.getStatus();
  }

  stop() {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}

module.exports = { YouTubeChatPoller, parseChatVote };
