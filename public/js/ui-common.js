// Shared helpers for broadcast views: WebSocket sync, flags, avatars, ball chips, fit-to-screen stage.
(function () {
  const FLAGS = { PAK: 'pk', PAKISTAN: 'pk', PAKA: 'pk', SL: 'lk', SLA: 'lk', SRI: 'lk', LANKA: 'lk', IND: 'in', INDIA: 'in', AUS: 'au', AUSTRALIA: 'au',
    ENG: 'gb', ENGLAND: 'gb', SA: 'za', RSA: 'za', SOUTH: 'za', NZ: 'nz', ZEALAND: 'nz', BAN: 'bd', BANGLADESH: 'bd', AFG: 'af', AFGHANISTAN: 'af',
    WI: 'jm', WEST: 'jm', IRE: 'ie', IRELAND: 'ie', ZIM: 'zw', ZIMBABWE: 'zw', NED: 'nl', NETHERLANDS: 'nl', USA: 'us', UAE: 'ae', OMA: 'om', OMAN: 'om',
    NEP: 'np', NEPAL: 'np', NAM: 'na', NAMIBIA: 'na', CAN: 'ca', CANADA: 'ca', HK: 'hk' };
  function flagFor(team) {
    if (!team) return null;
    const hay = `${team.code || ''} ${team.name || ''}`.toUpperCase().split(/[\s-]+/);
    for (const t of hay) if (FLAGS[t]) return `/flags/${FLAGS[t]}.png`;
    return null;
  }
  function flagImg(team, cls) {
    const src = flagFor(team);
    const color = (team && team.primaryColor) || '#334155';
    if (!src) return `<div class="${cls} flag-fallback" style="background:${color}">${(team && team.code || '?').slice(0, 3)}</div>`;
    return `<img class="${cls}" src="${src}" alt="${team.name}">`;
  }
  function avatar(p, color) {
    if (p && p.headshotUrl) return `<img class="avatar" src="${p.headshotUrl}" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'avatar silhouette',innerHTML:''}))">`;
    const ini = (p && p.name ? p.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase() : '?');
    return `<div class="avatar silhouette" style="--jc:${color || '#16a34a'}"><svg viewBox="0 0 100 100"><circle cx="50" cy="34" r="19" fill="#e9c9a4"/><path d="M12 100c2-30 20-40 38-40s36 10 38 40z" fill="var(--jc)"/><path d="M31 30c0-14 9-20 19-20s19 6 19 20c-6-8-12-10-19-10s-13 2-19 10z" fill="#1f1a17"/></svg><b>${ini}</b></div>`;
  }
  function chip(b) {
    const v = String(b);
    let cls = 'run';
    if (v === 'W' || /^W/i.test(v)) cls = 'wkt';
    else if (v === '4' || v === '6') cls = 'big';
    else if (/wd|nb|lb|b/i.test(v) && !/^\d+$/.test(v)) cls = 'ext';
    return `<span class="ball ${cls}">${v}</span>`;
  }
  function overChips(over, slots = 6) {
    const balls = (over && over.balls) || [];
    let h = balls.map(chip).join('');
    for (let i = balls.length; i < slots; i++) h += '<span class="ball empty"></span>';
    return h;
  }
  function fit(stage, w, h) {
    const f = () => { const s = Math.min(innerWidth / w, innerHeight / h); stage.style.transform = `translate(-50%,-50%) scale(${s})`; };
    addEventListener('resize', f); f();
  }
  function connect(onState) {
    let skew = 0, last = null;
    const handle = (d) => { if (d.serverTime) skew = Date.now() - new Date(d.serverTime).getTime(); last = d; onState(d, () => skew); };
    const open = () => {
      const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
      ws.onmessage = (e) => { try { const m = JSON.parse(e.data); if (m.type === 'state') handle(m.data); } catch (_) {} };
      ws.onclose = () => setTimeout(open, 1000);
    };
    open();
    // Safety net: poll REST once a second so the screen never freezes
    setInterval(() => fetch('/api/state').then((r) => r.json()).then(handle).catch(() => {}), 1000);
  }
  function eventPill(d, skew) {
    const a = d.ui && d.ui.lastBallAnimation;
    if (a && Date.now() - skew() - a.ts < 6000) {
      if (a.isWicket) return { text: 'WICKET!', cls: 'wkt' };
      if (a.runs === 6) return { text: 'SIX!', cls: 'six' };
      if (a.runs === 4) return { text: 'FOUR!', cls: 'four' };
      if (a.extra) return { text: String(a.extra).toUpperCase(), cls: 'ext' };
      return { text: a.runs === 0 ? 'DOT' : a.runs + (a.runs === 1 ? ' RUN' : ' RUNS'), cls: '' };
    }
    return { text: 'BALL', cls: '' };
  }
  function srcBadge(d) {
    const p = d.feed && d.feed.activeProvider;
    const sim = d.feed && (d.feed.simulatorRunning || d.feed.mode === 'simulator');
    const live = p && !sim && !['simulator', 'preset', 'manual', 'offline'].includes(p);
    return { live, label: live ? `LIVE • ${p.toUpperCase()}` : 'DEMO DATA' };
  }
  window.UI = { flagImg, flagFor, avatar, overChips, fit, connect, eventPill, srcBadge };
})();
