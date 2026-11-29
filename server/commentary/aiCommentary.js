const { execFile } = require('child_process');
const path = require('path');
const fs = require('fs');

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
      'لاجواب فور! {batter} نے گیپ ڈھونڈ نکالا، چار رنز کا اضافہ!',
      'خوبصورت شاٹ اور چار رنز! {bowler} پر دباؤ بڑھتا ہوا!'
    ],
    '6': [
      'زبردست چھکا! {batter} نے {bowler} کو گراؤنڈ سے باہر پھینک دیا! کیا کمال شاٹ ہے!',
      'آسمان کو چھوتا ہوا چھکا! {batter} کا طاقتور وار، اسٹیڈیم گونج اٹھا!',
      'شاندار سکس! {team} کا اسکور تیزی سے بڑھ کر {score} ہو گیا!'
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
      'شاندار نصف سنچری! {batter} نے ففٹی مکمل کر لی، زبردست اننگز!'
    ],
    'HUNDRED': [
      'لاجواب سنچری! {batter} کا یادگار سو، تماشائیوں کی بھرپور داد!'
    ]
  }
};

function pickRandom(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function interpolate(template, ctx) {
  return template
    .replace(/\{batter\}/g, ctx.batter)
    .replace(/\{bowler\}/g, ctx.bowler)
    .replace(/\{team\}/g, ctx.team)
    .replace(/\{bowlingTeam\}/g, ctx.bowlingTeam)
    .replace(/\{score\}/g, ctx.score);
}

class AICommentaryEngine {
  constructor() {
    this.language = process.env.COMMENTARY_LANGUAGE || 'bilingual'; // 'en' | 'ur' | 'bilingual' | 'sfx_only'
    this.ttsEngine = process.env.TTS_ENGINE || 'browser'; // 'edge-tts' | 'browser'
    this.enVoice = process.env.EN_VOICE || 'en-GB-RyanNeural';
    this.urVoice = process.env.UR_VOICE || 'ur-PK-AsadNeural';
    this.turnCounter = 0;
    this.audioDir = path.join(__dirname, '..', '..', 'public', 'audio', 'generated');
    fs.mkdirSync(this.audioDir, { recursive: true });
  }

  setLanguage(lang) {
    if (['en', 'ur', 'bilingual', 'sfx_only'].includes(lang)) {
      this.language = lang;
    }
    return this.language;
  }

  generate(eventKey, ctx) {
    this.turnCounter += 1;
    const key = TEMPLATES.en[eventKey] ? eventKey : '0';
    const enText = interpolate(pickRandom(TEMPLATES.en[key]), ctx);
    const urText = interpolate(pickRandom(TEMPLATES.ur[key]), ctx);

    let activeLang = this.language;
    if (this.language === 'bilingual') {
      // Alternate EN and UR naturally, or speak UR on boundaries/wickets every other ball
      activeLang = this.turnCounter % 2 === 1 ? 'en' : 'ur';
    }

    const spokenText = activeLang === 'ur' ? urText : enText;
    const commentary = {
      id: `comm-${Date.now()}-${this.turnCounter}`,
      timestamp: new Date().toISOString(),
      eventKey: key,
      language: activeLang,
      mode: this.language,
      en: enText,
      ur: urText,
      spokenText: this.language === 'sfx_only' ? '' : spokenText,
      audioUrl: null
    };

    if (this.ttsEngine === 'edge-tts' && this.language !== 'sfx_only') {
      this.synthesizeEdgeTTS(commentary).catch(() => {});
    }

    return commentary;
  }

  async synthesizeEdgeTTS(commentary) {
    const voice = commentary.language === 'ur' ? this.urVoice : this.enVoice;
    const filename = `${commentary.id}.mp3`;
    const outPath = path.join(this.audioDir, filename);

    return new Promise((resolve, reject) => {
      execFile(
        'edge-tts',
        ['--voice', voice, '--text', commentary.spokenText, '--write-media', outPath],
        { timeout: 12000 },
        (err) => {
          if (err) return reject(err);
          commentary.audioUrl = `/audio/generated/${filename}`;
          this.cleanupOldAudio();
          resolve(commentary.audioUrl);
        }
      );
    });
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

module.exports = { AICommentaryEngine };
