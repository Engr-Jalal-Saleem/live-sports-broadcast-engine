const { execFile } = require('child_process');
const { EventEmitter } = require('events');
const path = require('path');
const fs = require('fs');

const VALID_LANGUAGES = ['en', 'ur', 'bilingual', 'sfx_only'];
const HIGH_PRIORITY_EVENTS = new Set(['W', '6', '4', 'FIFTY', 'HUNDRED', 'FINAL_OVER']);

const URDU_SCRIPT_REGEX = /[\u0600-\u06FF]/;
const DEVANAGARI_REGEX = /[\u0900-\u097F]/;
const ROMAN_URDU_TOKENS = /\b(chakka|chauka|shandaar|shandar|zabardast|ballebaaz|ballebaz|gend|gained|out ho gaya|jeet|haar|kya baat|wah|maidaan|stadium goonj)\b/i;

const TEMPLATES = {
  en: {
    '0': [
      '{bowler} bowls a tight line, {batter} defends solidly. Dot ball.',
      'Good length from {bowler}, {batter} taps it back down the pitch. No run.',
      'Sharp delivery by {bowler}! {batter} lets it go cleanly to the keeper.'
    ],
    '1': [
      '{batter} works it gently into the gap for a quick single. Score moves to {score}.',
      'Smart rotation of strike by {batter}, nudged into the on-side for one.',
      'Soft hands from {batter}, steals a brisk single off {bowler}.'
    ],
    '2': [
      'Well placed in the deep! {batter} pushes hard and comes back for two.',
      'Good running between the wickets! Two runs added off {bowler}.'
    ],
    '3': [
      'Timed into the outfield, great chase near the rope — they run three!'
    ],
    '4': [
      'CRACKING FOUR! {batter} leans into the drive and pierces the gap! {team} moves to {score}!',
      'BOUNDARY! Glorious timing from {batter}, racing across the turf for FOUR!',
      'FOUR RUNS! {bowler} strays slightly and {batter} punishes it to the fence!'
    ],
    '6': [
      'MASSIVE SIX! {batter} launches {bowler} high over the ropes! What a strike!',
      'INTO THE STANDS! {batter} connects cleanly for a towering MAXIMUM! {team} {score}!',
      'HUGE SIX! Clean swing of the bat from {batter}, crowd erupts!'
    ],
    'W': [
      'WICKET! Breakthrough for {bowlingTeam}! {bowler} strikes and {batter} has to walk back!',
      'OUT! Massive moment in this match! {bowler} gets the wicket of {batter}! {team} now {score}!',
      'GONE! Big celebration from {bowlingTeam} as {bowler} dismisses {batter}!'
    ],
    'WD': [
      'Wide ball called! Extra run gifted to {team}, {bowler} will reload.'
    ],
    'NB': [
      'NO BALL! Overstepped by {bowler} — Free Hit coming up next!'
    ],
    'FIFTY': [
      'MILESTONE! Brilliant half-century for {batter}! Raises the bat to applause!'
    ],
    'HUNDRED': [
      'CENTURY! Sensational hundred by {batter}! A truly special innings!'
    ],
    'FINAL_OVER': [
      'FINAL OVER DRAMA! Everything on the line as {bowler} steams in to {batter}! {team} at {score}!',
      'LAST OVER OF THE INNINGS! High tension in the stadium with {team} on {score}!'
    ]
  },
  ur: {
    '0': [
      '{bowler} کی عمدہ گیند، {batter} نے احتیاط سے روکا، کوئی رن نہیں۔',
      'شاندار لائن اور لینتھ {bowler} کی جانب سے، ڈاٹ بال۔',
      '{batter} نے گیند کو دفاعی انداز میں کھیلا، اسکور بدستور {score}۔'
    ],
    '1': [
      '{batter} نے ہلکے ہاتھوں سے کھیل کر ایک رن مکمل کیا، اسکور {score} ہو گیا۔',
      'سمجھداری سے اسٹرائیک روٹیٹ کی، {batter} کا قیمتی سنگل۔'
    ],
    '2': [
      'عمدہ پلیسمنٹ! {batter} نے تیز دوڑ کر دو رنز حاصل کر لیے۔',
      'وکٹوں کے درمیان شاندار دوڑ، دو رنز کا اضافہ!'
    ],
    '3': [
      'گیپ میں شاٹ کھیلا، فیلڈر کا پیچھا لیکن تین رنز مکمل!'
    ],
    '4': [
      'شاندار چوکا! {batter} کی زبردست ٹائمنگ، گیند باؤنڈری کے پار! {team} کا اسکور {score}!',
      'لاجواب چوکا! {batter} نے گیپ ڈھونڈ نکالا، چار رنز کا اضافہ!',
      'خوبصورت شاٹ اور چار رنز! {bowler} پر دباؤ بڑھتا ہوا!'
    ],
    '6': [
      'زبردست چھکا! {batter} نے {bowler} کو گراؤنڈ سے باہر پھینک دیا! کیا کمال شاٹ ہے!',
      'آسمان کو چھوتا ہوا چھکا! {batter} کا طاقتور وار، اسٹیڈیم گونج اٹھا!',
      'شاندار چھکا! {team} کا اسکور تیزی سے بڑھ کر {score} ہو گیا!'
    ],
    'W': [
      'وکٹ! بڑی کامیابی {bowlingTeam} کے لیے! {bowler} نے {batter} کو پویلین کی راہ دکھا دی!',
      'آؤٹ! میچ کا بڑا موڑ! {batter} کی اننگز کا خاتمہ، اسکور {score}!',
      'زبردست گیند اور وکٹ! {bowler} کا شاندار بریک تھرو!'
    ],
    'WD': [
      'وائیڈ بال! ایک اضافی رن {team} کے کھاتے میں۔'
    ],
    'NB': [
      'نو بال! {bowler} کا پاؤں لائن سے باہر، اگلی گیند فری ہٹ ہو گی!'
    ],
    'FIFTY': [
      'شاندار نصف سنچری! {batter} نے پچاس رنز مکمل کر لیے، زبردست اننگز!'
    ],
    'HUNDRED': [
      'لاجواب سنچری! {batter} کا یادگار سو، تماشائیوں کی بھرپور داد!'
    ],
    'FINAL_OVER': [
      'آخری اوور کا سنسنی خیز مرحلہ! {bowler} گیند کرنے کو تیار، {team} کا اسکور {score}!',
      'اننگز کا آخری اوور! اسٹیڈیم میں زبردست جوش و خروش، {batter} کریز پر موجود!'
    ]
  }
};

function pickRandom(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function interpolate(template, ctx = {}, lang = 'en') {
  const safe = ctx && typeof ctx === 'object' ? ctx : {};
  const defaults = lang === 'ur'
    ? { batter: 'بلے باز', bowler: 'گیند باز', team: 'بیٹنگ ٹیم', bowlingTeam: 'بولنگ ٹیم', score: '0/0' }
    : { batter: 'the batter', bowler: 'the bowler', team: 'the batting side', bowlingTeam: 'the bowling side', score: '0/0' };

  return template
    .replace(/\{batter\}/g, safe.batter != null && safe.batter !== '' ? String(safe.batter) : defaults.batter)
    .replace(/\{bowler\}/g, safe.bowler != null && safe.bowler !== '' ? String(safe.bowler) : defaults.bowler)
    .replace(/\{team\}/g, safe.team != null && safe.team !== '' ? String(safe.team) : defaults.team)
    .replace(/\{bowlingTeam\}/g, safe.bowlingTeam != null && safe.bowlingTeam !== '' ? String(safe.bowlingTeam) : defaults.bowlingTeam)
    .replace(/\{score\}/g, safe.score != null && safe.score !== '' ? String(safe.score) : defaults.score);
}

function containsRomanUrdu(text) {
  if (typeof text !== 'string') return false;
  const stripped = text.replace(/\{[a-zA-Z0-9_]+\}/g, '');
  return ROMAN_URDU_TOKENS.test(stripped);
}

function containsDevanagari(text) {
  if (typeof text !== 'string') return false;
  return DEVANAGARI_REGEX.test(text);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class AICommentaryEngine extends EventEmitter {
  constructor(options = {}) {
    super();
    this.language = options.language || process.env.COMMENTARY_LANGUAGE || 'bilingual';
    if (!VALID_LANGUAGES.includes(this.language)) {
      this.language = 'bilingual';
    }
    this.ttsEngine = options.ttsEngine || process.env.TTS_ENGINE || 'edge-tts';
    this.enVoice = options.enVoice || process.env.EN_VOICE || 'en-GB-RyanNeural';
    const requestedUrVoice = options.urVoice || process.env.UR_VOICE || 'ur-PK-AsadNeural';
    this.urVoice = /^hi-IN/i.test(requestedUrVoice) ? 'ur-PK-AsadNeural' : requestedUrVoice;
    this.turnCounter = 0;
    this.audioDir = options.audioDir || path.join(__dirname, '..', '..', 'public', 'audio', 'generated');
    this.audioMixer = options.audioMixer || null;
    this.timeoutMs = Number(options.timeoutMs || 15000);
    this.maxRetries = options.maxRetries !== undefined ? Number(options.maxRetries) : 1;
    this.retryDelayMs = Number(options.retryDelayMs || 500);
    this.execFileFn = options.execFileFn || execFile;

    this.totalSynthesized = 0;
    this.lastSynthesizedAt = null;
    this.lastError = null;
    this.lastSynthesisPromise = null;

    fs.mkdirSync(this.audioDir, { recursive: true });
  }

  attachAudioMixer(mixer) {
    this.audioMixer = mixer || null;
    return this;
  }

  setAudioMixer(mixer) {
    return this.attachAudioMixer(mixer);
  }

  setLanguage(lang) {
    if (VALID_LANGUAGES.includes(lang)) {
      this.language = lang;
    }
    return this.language;
  }

  getStatus() {
    return {
      engine: this.ttsEngine,
      language: this.language,
      enVoice: this.enVoice,
      urVoice: this.urVoice,
      turnCounter: this.turnCounter,
      totalSynthesized: this.totalSynthesized,
      lastSynthesizedAt: this.lastSynthesizedAt,
      lastError: this.lastError,
      mixerAttached: Boolean(this.audioMixer)
    };
  }

  generate(eventKey, ctx = {}) {
    this.turnCounter += 1;
    const key = TEMPLATES.en[eventKey] ? eventKey : '0';
    const enText = interpolate(pickRandom(TEMPLATES.en[key]), ctx, 'en');
    const urText = interpolate(pickRandom(TEMPLATES.ur[key]), ctx, 'ur');

    let activeLang = this.language;
    if (this.language === 'bilingual') {
      activeLang = this.turnCounter % 2 === 1 ? 'en' : 'ur';
    }

    const spokenText = this.language === 'sfx_only' ? '' : (activeLang === 'ur' ? urText : enText);
    const priority = HIGH_PRIORITY_EVENTS.has(key) ? 'high' : 'normal';
    const voice = activeLang === 'ur' ? this.urVoice : this.enVoice;

    const commentary = {
      id: `comm-${Date.now()}-${this.turnCounter}`,
      timestamp: new Date().toISOString(),
      eventKey: key,
      language: activeLang,
      mode: this.language,
      voice,
      priority,
      en: enText,
      ur: urText,
      spokenText,
      audioUrl: null,
      audioPath: null,
      filePath: null,
      bytes: 0,
      pendingAudio: null,
      synthesisPromise: null
    };

    if (this.ttsEngine === 'edge-tts' && this.language !== 'sfx_only' && spokenText) {
      const pending = this.synthesizeEdgeTTS(commentary).catch((err) => {
        this.lastError = err && err.message ? err.message : String(err);
        return null;
      });
      commentary.pendingAudio = pending;
      commentary.synthesisPromise = pending;
      this.lastSynthesisPromise = pending;
    }

    return commentary;
  }

  async _runEdgeTtsOnce(voice, text, outPath) {
    return new Promise((resolve, reject) => {
      this.execFileFn(
        'edge-tts',
        ['--voice', voice, '--text', text, '--write-media', outPath],
        { timeout: this.timeoutMs },
        (err, _stdout, stderr) => {
          if (err) {
            const detail = stderr ? `${err.message}: ${stderr.trim()}` : err.message;
            return reject(new Error(detail));
          }
          try {
            const stat = fs.statSync(outPath);
            if (!stat.isFile() || stat.size < 100) {
              return reject(new Error(`edge-tts produced invalid or empty audio file (${stat.size} bytes)`));
            }
            resolve(stat.size);
          } catch (statErr) {
            reject(new Error(`edge-tts output missing: ${statErr.message}`));
          }
        }
      );
    });
  }

  async _runEdgeTtsWithRetry(voice, text, outPath) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    let lastErr = null;
    const attempts = Math.max(1, this.maxRetries + 1);
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        return await this._runEdgeTtsOnce(voice, text, outPath);
      } catch (err) {
        lastErr = err;
        try {
          if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
        } catch (_) {}
        if (attempt < attempts) {
          await sleep(this.retryDelayMs);
        }
      }
    }
    throw lastErr;
  }

  async synthesizeEdgeTTS(commentary) {
    if (!commentary || !commentary.spokenText) {
      throw new Error('Cannot synthesize empty commentary text');
    }
    const lang = commentary.language === 'ur' ? 'ur' : 'en';
    const voice = commentary.voice || (lang === 'ur' ? this.urVoice : this.enVoice);
    const filename = `${commentary.id}.mp3`;
    const outPath = path.join(this.audioDir, filename);

    try {
      const bytes = await this._runEdgeTtsWithRetry(voice, commentary.spokenText, outPath);
      const audioUrl = `/audio/generated/${filename}`;

      commentary.audioUrl = audioUrl;
      commentary.audioPath = outPath;
      commentary.filePath = outPath;
      commentary.bytes = bytes;

      this.totalSynthesized += 1;
      this.lastSynthesizedAt = new Date().toISOString();
      this.lastError = null;
      this.cleanupOldAudio();

      const eventPayload = {
        id: commentary.id,
        eventKey: commentary.eventKey,
        lang,
        language: lang,
        voice,
        audioUrl,
        filePath: outPath,
        audioPath: outPath,
        text: commentary.spokenText,
        priority: commentary.priority || 'normal',
        bytes,
        commentary
      };

      this.emit('audioReady', eventPayload);

      if (this.audioMixer && typeof this.audioMixer.enqueueTTS === 'function') {
        try {
          this.audioMixer.enqueueTTS({
            id: commentary.id,
            audioPath: outPath,
            filePath: outPath,
            priority: commentary.priority || 'normal',
            eventKey: commentary.eventKey,
            language: lang,
            text: commentary.spokenText
          });
        } catch (mixerErr) {
          this.lastError = `AudioMixer enqueue error: ${mixerErr.message}`;
        }
      }

      return audioUrl;
    } catch (err) {
      this.lastError = err && err.message ? err.message : String(err);
      if (this.listenerCount('audioError') > 0) {
        this.emit('audioError', { id: commentary.id, error: this.lastError });
      }
      throw err;
    }
  }

  async synthesizeText(text, language = 'ur', opts = {}) {
    if (!text || typeof text !== 'string' || !text.trim()) {
      throw new Error('Text is required for TTS synthesis');
    }
    const lang = language === 'en' ? 'en' : 'ur';
    const voice = opts.voice || (lang === 'ur' ? this.urVoice : this.enVoice);
    const id = opts.id || `tts-${Date.now()}-${++this.turnCounter}`;
    const filename = `${id}.mp3`;
    const outPath = opts.outputPath || path.join(this.audioDir, filename);

    try {
      const bytes = await this._runEdgeTtsWithRetry(voice, text.trim(), outPath);
      const audioUrl = opts.outputPath ? null : `/audio/generated/${filename}`;

      this.totalSynthesized += 1;
      this.lastSynthesizedAt = new Date().toISOString();
      this.lastError = null;
      if (!opts.outputPath) this.cleanupOldAudio();

      const result = {
        ok: true,
        id,
        eventKey: opts.eventKey || 'MANUAL',
        lang,
        language: lang,
        voice,
        text: text.trim(),
        audioUrl,
        audioPath: outPath,
        filePath: outPath,
        priority: opts.priority || 'high',
        bytes
      };

      this.emit('audioReady', result);

      if (opts.enqueue && this.audioMixer && typeof this.audioMixer.enqueueTTS === 'function') {
        this.audioMixer.enqueueTTS({
          id: result.id,
          audioPath: outPath,
          filePath: outPath,
          priority: result.priority,
          eventKey: result.eventKey,
          language: lang,
          text: result.text
        });
      }

      return result;
    } catch (err) {
      this.lastError = err && err.message ? err.message : String(err);
      if (this.listenerCount('audioError') > 0) {
        this.emit('audioError', { id, error: this.lastError });
      }
      throw err;
    }
  }

  cleanupOldAudio() {
    try {
      const files = fs
        .readdirSync(this.audioDir)
        .filter((f) => f.endsWith('.mp3'))
        .map((f) => ({ name: f, mtime: fs.statSync(path.join(this.audioDir, f)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime);
      for (const old of files.slice(20)) {
        fs.unlinkSync(path.join(this.audioDir, old.name));
      }
    } catch (_) {
      // ignore cleanup errors
    }
  }
}

module.exports = {
  AICommentaryEngine,
  TEMPLATES,
  VALID_LANGUAGES,
  HIGH_PRIORITY_EVENTS,
  URDU_SCRIPT_REGEX,
  DEVANAGARI_REGEX,
  containsRomanUrdu,
  containsDevanagari
};
