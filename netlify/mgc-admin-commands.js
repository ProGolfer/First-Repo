/* Money Game Central — Admin Assistant commands (MGC-19).
 *
 * Plugs into the same chat engine (mgc-assistant.js) through registerIntent(). Installed ONLY on the gold
 * Admin Assistant (surface 'admin'), which the engine opens only for admins Gabe assigned who are signed in
 * with their own login. Every write:
 *   1. returns a Before -> After confirm card (nothing is written yet),
 *   2. re-checks permission when Confirm is tapped (engine),
 *   3. runs through the app's EXISTING admin save path (env.actions.*, see mgc-assistant-app.js),
 *   4. writes an audit entry (who, what, before, after, when).
 * Pure parsing + card building here; no DOM, no network. Scoring code is never touched.
 */
(function (root) {
  'use strict';
  const Core = root.MGCAssistantCore || (typeof require === 'function' ? require('./mgc-assistant.js') : null);
  const norm = Core.norm;

  // ------------------------------------------------------------------------------------------------ days + times
  const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  const DAY_LABEL = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };
  const DAY_WORDS = {
    mon: ['monday', 'mondays', 'mon', 'mondy'], tue: ['tuesday', 'tuesdays', 'tue', 'tues', 'tuesdy'], wed: ['wednesday', 'wednesdays', 'wed', 'weds', 'wensday', 'wendsday'],
    thu: ['thursday', 'thursdays', 'thu', 'thur', 'thurs', 'thurday'], fri: ['friday', 'fridays', 'fri', 'frday'], sat: ['saturday', 'saturdays', 'sat', 'sats', 'saterday', 'satarday', 'saturdy', 'satruday'],
    sun: ['sunday', 'sundays', 'sun', 'sundy']
  };
  function dayOfWord(w) {
    for (const k of DAY_KEYS) if (DAY_WORDS[k].includes(w)) return k;
    if (w.length >= 5) for (const k of DAY_KEYS) if (w[0] === DAY_WORDS[k][0][0] && (Core.lev(w, DAY_WORDS[k][0]) <= 2 || Core.lev(w, DAY_WORDS[k][1]) <= 1)) return k;
    return null;
  }
  const DAY_ALT = 'monday|mondays|mon|tuesday|tuesdays|tues|tue|wednesday|wednesdays|wed|weds|thursday|thursdays|thurs|thur|thu|friday|fridays|fri|saturday|saturdays|sat|sats|sunday|sundays|sun|weekdays?|weekends?|every ?day|daily';
  // Returns the weekday keys a sentence talks about ([] = none named).
  function daysIn(n, todayKey) {
    const out = new Set();
    if (/\b(every ?day|daily|all week|each day|all days|7 days|seven days|whole week|every day of the week)\b/.test(n)) DAY_KEYS.forEach(k => out.add(k));
    if (/\bweekdays?\b|\bmonday (?:through|thru|to) friday\b|\bmon fri\b/.test(n)) ['mon', 'tue', 'wed', 'thu', 'fri'].forEach(k => out.add(k));
    if (/\bweekends?\b/.test(n)) ['sat', 'sun'].forEach(k => out.add(k));
    if (todayKey && /\b(today|tonight)\b/.test(n)) out.add(todayKey);
    if (todayKey && /\btomorrow\b/.test(n)) out.add(DAY_KEYS[(DAY_KEYS.indexOf(todayKey) + 1) % 7]);
    n.split(' ').forEach(w => { const k = dayOfWord(w); if (k) out.add(k); });
    return DAY_KEYS.filter(k => out.has(k));
  }
  const pad = v => String(v).padStart(2, '0');

  // ---- clock times. Accepts 1030, 1030am, 1030 am, 10:30, 10.30, 10:30am, 10 30, 10am, 10 a.m., ten thirty, half past ten,
  //      8, 830, noon, 0830, 13:15 ...  Without am/pm: 12 = noon, 1-4 = PM, 5 = AM (registration) / PM (tee), 6-11 = AM.
  const HW = 'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve';
  const HWN = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
  const MWN = { fifteen: 15, twenty: 20, 'twenty five': 25, thirty: 30, 'thirty five': 35, forty: 40, 'forty five': 45, fifty: 50, 'fifty five': 55 };
  const MW = 'twenty five|twenty|thirty five|thirty|forty five|forty|fifty five|fifty|fifteen';
  const TOK_SRC = '\\b(?:' +
    '(?<noon>noon|midday|mid day)' +
    '|(?<rel>half past|quarter past|quarter after|quarter to)\\s+(?<relh>' + HW + '|\\d{1,2})' +
    '|(?<wh>' + HW + ')\\s+(?:(?<oc>o clock|oclock)|(?<wm>' + MW + '))' +
    '|(?<ch>\\d{1,2}):(?<cm>\\d{2})' +
    '|(?<d4>\\d{3,4})' +
    '|(?<ph>\\d{1,2})\\s(?<pm2>\\d{2})(?!\\d)' +
    '|(?<nh>\\d{1,2})' +
    '|(?<wo>' + HW + ')' +
    ')(?<ap>\\s*(?:a m|p m|am|pm)|(?<=\\d)[ap])?(?<tod>\\s+(?:in the\\s+|at\\s+)?(?:morning|afternoon|evening|night))?(?![a-z0-9])';
  const UNIT_AFTER = /^\s*(teams?|holes?|players?|golfers?|people|guys|minutes?|mins?|hours?|hrs?|days?|weeks?|x|percent|dollars?|bucks|strokes?|points?|groups?)\b/;
  const BARE_CTX = /\b(at|to|from|until|till|by|deadline|cutoff|cut off|closes|close|closing|lock|locks|opens?|open|time|tee|start|starts|starting|off|it|is|be|for|after|before|around|about|than|thru|through|between|and|registration|signups?|up|back|game|golf|shotgun)\s*$/;
  const DAY_BEFORE = new RegExp('\\b(?:' + DAY_ALT + ')\\s*$');
  function timeTokens(n) {
    const clean = n.replace(/\bteam\s+(?:\d+|one|two|three|four|five|six)\b/g, ' ').replace(/\bhole\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/g, ' ');
    const re = new RegExp(TOK_SRC, 'g'); const out = []; let m;
    while ((m = re.exec(clean))) {
      const g = m.groups; const before = clean.slice(0, m.index), after = clean.slice(m.index + m[0].length);
      let h = null, min = 0, ex24 = false, bare = false;
      if (g.noon) { h = 12; ex24 = true; }
      else if (g.rel) { const rh = HWN[g.relh] || Number(g.relh); if (!rh || rh > 12) continue; if (g.rel === 'half past') { h = rh; min = 30; } else if (g.rel === 'quarter to') { h = rh - 1 || 12; min = 45; } else { h = rh; min = 15; } }
      else if (g.wh) { h = HWN[g.wh]; min = g.oc ? 0 : MWN[g.wm]; }
      else if (g.ch) { h = Number(g.ch); min = Number(g.cm); ex24 = /^0/.test(g.ch) || h >= 13; }
      else if (g.d4) {
        const s = g.d4; if (s.length === 3 || s.length === 4) { h = Number(s.slice(0, s.length - 2)); min = Number(s.slice(-2)); ex24 = s.length === 4 && s[0] === '0' || h >= 13; }
        if (s.length === 4 && /^(19|20)\d\d$/.test(s) && !g.ap && !g.tod) continue;   // a year, not a time
      }
      else if (g.ph) { h = Number(g.ph); min = Number(g.pm2); if (UNIT_AFTER.test(after)) continue; ex24 = /^0/.test(g.ph) || h >= 13; }
      else if (g.nh) { h = Number(g.nh); bare = true; ex24 = /^0\d/.test(g.nh) || h >= 13; }
      else if (g.wo) { h = HWN[g.wo]; bare = true; }
      if (h == null || h > 23 || min > 59 || (h === 0 && !ex24 && !g.d4)) continue;
      if ((g.ph || g.d4) && h < 1 && !ex24) continue;
      const hasAp = !!(g.ap || g.tod);
      if (bare && !hasAp) {
        if (UNIT_AFTER.test(after)) continue;
        if (g.wo === 'one') continue;
        if (!BARE_CTX.test(before) && !DAY_BEFORE.test(before) && !/^\s*(to|until|till|thru|through)\b/.test(after)) continue;   // a bare number needs "at 8", "to 10", "sat 8" or "6 to 9"
      }
      let ap = null;
      const a = (g.ap || '').replace(/\s/g, ''); if (a) ap = a[0];
      if (!ap && g.tod) ap = /morning/.test(g.tod) ? 'a' : 'p';
      out.push({ raw: m[0].trim(), index: m.index, end: m.index + m[0].length, h, min, ap, ex24, noon: !!g.noon });
    }
    return out;
  }
  // role: 'open' | 'start'. Returns { value:'HH:MM', guessed:Boolean }
  function resolveTime(t, role) {
    let h = t.h; const min = t.min;
    if (t.noon) return { value: '12:00', guessed: false };
    if (t.ap) { if (t.ap === 'p' && h < 12) h += 12; else if (t.ap === 'a' && h === 12) h = 0; return { value: pad(h) + ':' + pad(min), guessed: false }; }
    if (t.ex24) return { value: pad(h) + ':' + pad(min), guessed: false };
    if (h === 12) return { value: '12:' + pad(min), guessed: true };
    if (h >= 1 && h <= 4) h += 12;
    else if (h === 5 && role !== 'open') h += 12;
    return { value: pad(h) + ':' + pad(min), guessed: true };
  }
  function timesIn(n) { return timeTokens(n).map(t => resolveTime(t, 'start').value); }
  function time12(hhmm) {
    if (!hhmm) return '—';
    const [h, m] = hhmm.split(':').map(Number);
    return ((h % 12) || 12) + ':' + pad(m) + ' ' + (h < 12 ? 'AM' : 'PM');
  }
  const mins = hhmm => { const [h, m] = String(hhmm).split(':').map(Number); return h * 60 + m; };
  const fromMins = v => { v = Math.max(0, Math.min(23 * 60 + 59, v)); return pad(Math.floor(v / 60)) + ':' + pad(v % 60); };
  const TEAM_RE = /\bteam\s+(\d{1,2}|one|two|three|four|five|six)\b/;
  const NUMW = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
  const teamNum = s => (s == null ? null : (NUMW[s] || Number(s)));

  // ------------------------------------------------------------------------------------------------ text clean-up
  const PREFIX = /^(?:(?:hey|hi|hello|yo|so|um|uh|well|now|alright|assistant|admin assistant|ai)[ ,]+)*(?:(?:please|pls|plz|kindly)\s+)?(?:(?:can|could|would|will|did)\s+(?:you|u)\s+(?:please\s+)?|i\s+(?:want|need|wanna|would like|d like|id like)\s+(?:you\s+)?to\s+|(?:i m|im|i am)\s+(?:trying|going)\s+to\s+|lets\s+|let us\s+|we\s+(?:need|have|got|want|should|gotta|ought)\s+to\s+|you\s+(?:should|need to|can)\s+|go ahead and\s+|just\s+|gotta\s+|need to\s+|want to\s+|wanna\s+|let(?= (?:do|go|play|start|use|run|make|try|end|call|wrap|finish|submit|lock|open|close|post|tell|set|begin|kick|tee))\s+)*(?:(?:please|pls|plz)\s+)?/;
  const SUFFIX = /\s+(?:please|pls|plz|thanks|thank you|thx|ty|for me|asap|real quick|quick|right now|if you can|when you can)$/;
  function clean(text) {
    let n = norm(String(text || '').replace(/(\d|am|pm|a\.m\.|p\.m\.)\s*[-–—]\s*(\d)/gi, '$1 to $2'));
    n = n.replace(/\breg\b/g, 'registration').replace(/\b(group|squad|foursome|flight|grp)\s+(\d|one|two|three|four|five|six)\b/g, 'team $2').replace(/\bco ?admin(s?)\b/g, 'coadmin$1');
    for (let i = 0; i < 2; i++) { n = n.replace(PREFIX, '').replace(SUFFIX, '').trim(); }
    return n;
  }
  // very small typo fixer for the key command words (only used when nothing else matched)
  const VOCAB = ['saturday', 'sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'registration', 'announcement', 'announce', 'schedule', 'captain', 'approve', 'remove', 'starting',
    'change', 'update', 'teams', 'tomorrow', 'everyone', 'notify', 'delete', 'submit', 'assign', 'today', 'golfer', 'golfers', 'player', 'players', 'signups', 'cancel', 'registered',
    'tee time', 'shotgun', 'close', 'closes', 'opens', 'unpin', 'audit', 'admins', 'admin', 'scores', 'score', 'finish', 'begin', 'reopen', 'switch', 'pushed', 'earlier', 'later', 'morning', 'afternoon'].map(w => w.split(' ')[0]);
  function typoFix(text) {
    const words = String(text || '').split(/(\s+)/);
    let changed = false;
    const out = words.map(w => {
      const lw = w.toLowerCase().replace(/[^a-z]/g, '');
      if (lw.length < 5 || VOCAB.includes(lw)) return w;
      for (const v of VOCAB) {
        if (v[0] !== lw[0] || Math.abs(v.length - lw.length) > 2) continue;
        if (Core.lev(lw, v) <= (v.length >= 8 ? 2 : 1)) { changed = true; return w.replace(/[A-Za-z]+/, v); }
      }
      return w;
    }).join('');
    return changed ? out : null;
  }

  // ------------------------------------------------------------------------------------------------ schedule
  const OPEN_RE = /\b(open|opens|opened|opening|registration|register|registering|signups?|sign ups?|sign up|sign in|check in|checkin)\b/g;
  const START_RE = /\b(start|starts|started|starting|tee|tees|teeoff|tee off|teeing|shotgun|shot gun|first tee|game time|game times|game|games|golf|play|plays|playing|kick ?off|begin|begins|beginning|close|closes|closed|closing|cutoff|cut off|deadline|lock|locks|locked|end|ends|first group|go off|goes off|time)\b/g;
  function lastIdx(re, s) { let m, last = -1; re.lastIndex = 0; while ((m = re.exec(s))) last = m.index; return last; }
  function roleOf(win) {
    win = win.replace(/\b(?:open|opening|registration|signups?|sign ups?|reg)\s+(?:open\s+)?times?\b/g, 'opens');
    const o = lastIdx(OPEN_RE, win), s = lastIdx(START_RE, win);
    if (o < 0 && s < 0) return null;
    if (/\b(close|closes|closed|closing|cutoff|cut off|deadline|lock|locks|locked)\b/.test(win) && /\b(registration|signups?|sign ups?|sign up|register)\b/.test(win)) return 'start';
    return o > s ? 'open' : 'start';
  }
  const SHIFT_RE = /\b(?:by\s+)?(\d{1,3}|an?|one|two|three|half an?|an? half)\s*(hours?|hrs?|hr|minutes?|mins?)\b/;
  function shiftOf(n) {
    const m = n.match(SHIFT_RE); if (!m) return null;
    const q = { a: 1, an: 1, one: 1, two: 2, three: 3, 'half a': .5, 'half an': .5, 'a half': .5, 'an half': .5 }[m[1]];
    const v = q != null ? q : Number(m[1]); const unit = /^h/.test(m[2]) ? 60 : 1;
    let later = /\b(later|back|push|pushed|delay|delayed|postpone|postponed|slide|bump back|after)\b/.test(n), earlier = /\b(earlier|sooner|move up|moved up|pull|pulled|forward|ahead|bring|before|bump up|advance|up)\b/.test(n);
    if (/\bpush(?:ed)? (?:it )?back\b|\bmove(?:d)? (?:it )?back\b|\bpull(?:ed)? back\b/.test(n)) { later = true; earlier = false; }
    return { minutes: Math.round(v * unit), dir: later && !earlier ? 1 : earlier && !later ? -1 : 0 };
  }
  const SCHED_VERB = /\b(change|set|update|switch|move|push|make|put|edit|fix|adjust|shift|reschedule|bump|delay|postpone|pull|slide|bring|have|let|use|go|do|start|tee|open|close|starts|begin)\b/;
  const TIME_NOUN = /\b(start|starts|starting|start time|tee|tee time|tee times|tee off|teeoff|shotgun|shot gun|first tee|game time|game times|golf time|play time|kick ?off|begin|begins|beginning|first group|go off|goes off|schedule)\b/;
  const REG_NOUN = /\b(registration|register|signups?|sign ups?|sign up|sign in|check in)\b/;
  function parseSchedule(text, ctx, env) {
    const n = clean(text);
    const todayKey = env && env.admin && env.admin.todayWeekday ? env.admin.todayWeekday() : null;
    if (/^(?:show|see|view|list|display|pull up|give me|get)?\s*(?:me\s+)?(?:what s|whats|what is|what are)?\s*(?:the\s+|our\s+|current\s+)?(?:weekly\s+|game\s+|golf\s+)?(?:schedule|game times?|tee times?|game days|start times?|registration times?)(?:\s+(?:this|for the) week)?$/.test(n))
      return { type: 'admin.schedule_show', entities: {}, confidence: 0.97 };
    if (/^(?:when|what|who|where|how|why|is|are|does|did|which|do (?:you|we|they|i|the|our|any|golfers|players))\b/.test(n)) return null;          // questions are lookups
    if (/\b(team|teams|walk ?up|approve|announcement|admin|captain|hole|score|scores|player|golfer)\b/.test(n)) return null;
    const days = daysIn(n, todayKey);
    const toks = timeTokens(n);
    const REGN = REG_NOUN.test(n);
    // ---- a day off
    const rest = n.replace(new RegExp('\\b(?:' + DAY_ALT + '|today|tonight|tomorrow|this|next|every|all|the|a|on|for|game|games|golf|round|play|playing|of|day|days|we|are|is|re|not|no|going|to|be|let|us|lets|please|will|will not|wont|won t|there|isn t|aren t|have|having|hold|holding|any)\\b', 'g'), ' ').replace(/\s+/g, ' ').trim();
    if (days.length && !toks.length && !REGN && /^(?:cancel|cancelled|canceled|turn off|take off|drop|skip|disable|off|scrap|rain ?out|rained out|called off|call off|remove|delete|nix|kill|off the schedule|cancel off|close|closed|end|no|)$/.test(rest) &&
        /\b(no|cancel|cancelled|canceled|turn off|take off|drop|skip|disable|off|scrap|rain ?out|rained out|called off|call off|remove|delete|nix|kill|not playing|no play|close|closed|end)\b/.test(n))
      return { type: 'admin.schedule_set', entities: { days, enable: false }, confidence: 0.93 };
    if (days.length && !toks.length && /\b(not playing|won t play|wont play|aren t playing|isn t happening|isnt happening|is cancelled|is canceled|is off|are off|off this week|rain ?out)\b/.test(n) && !REGN)
      return { type: 'admin.schedule_set', entities: { days, enable: false }, confidence: 0.9 };
    // ---- relative shift: "push back saturday start 30 minutes"
    const sh = shiftOf(n);
    if (sh && !toks.length && (TIME_NOUN.test(n) || REGN || days.length) && SCHED_VERB.test(n) && /\b(start|starts|starting|tee|tee off|shotgun|game|golf|registration|signups?|sign ups?|sign up|time|schedule|opens?)\b/.test(n)) {
      const role = roleOf(n.slice(0, n.search(SHIFT_RE))) || roleOf(n) || 'start';
      return { type: 'admin.schedule_set', entities: { days, enable: true, shift: sh.minutes * (sh.dir || 1), shiftRole: role, shiftNoDir: !sh.dir }, confidence: 0.92 };
    }
    // ---- turn a day on / change a time
    const on = /\b(add|turn on|enable|schedule|we play|we re playing|have a game|hold a game|start playing|lets play|let play|play golf|bring back|restore|put back|reinstate|resume|switch on)\b|\bgame on$/.test(n) && days.length;
    const hasNoun = TIME_NOUN.test(n) || REGN || /\b(game|games|golf|round)\b/.test(n);
    if (!toks.length && !on) {
      // "change the saturday start time" -> ask for the time
      if (days.length && SCHED_VERB.test(n) && (TIME_NOUN.test(n) || /\bregistration (?:time|opens?|closes?)\b/.test(n)) && !/\b(registration|signups?)\b.*\b(now|today)\b/.test(n))
        return { type: 'admin.schedule_set', entities: { days, enable: true, needTime: true }, confidence: 0.75 };
      return null;
    }
    if (toks.length && !(TIME_NOUN.test(n) || REGN || days.length || /\b(game|games|golf)\b/.test(n))) return null;
    if (toks.length && !days.length && !(TIME_NOUN.test(n) || REGN)) return null;
    // roles per token
    const roles = []; let prevEnd = 0;
    toks.forEach((t, i) => {
      const before = n.slice(prevEnd, t.index).split(' ').slice(-7).join(' ');
      const nextStart = i + 1 < toks.length ? toks[i + 1].index : n.length;
      let r = roleOf(before);
      if (!r) r = roleOf(n.slice(t.end, nextStart).split(' ').slice(0, 5).join(' '));
      roles.push(r); prevEnd = t.end;
    });
    if (toks.length === 2 && !roles[1] && !REGN && !/\bopen/.test(n)) { roles[0] = 'open'; roles[1] = 'start'; }     // "game times sat 6:30 to 9"
    if (toks.length === 1 && !roles[0]) roles[0] = 'start';
    if (toks.length >= 2) {
      if (!roles[0] && !roles[1]) { roles[0] = 'open'; roles[1] = 'start'; }
      else if (!roles[0]) roles[0] = roles[1] === 'open' ? 'start' : 'open';
      else if (!roles[1]) roles[1] = roles[0] === 'open' ? 'start' : 'open';
    }
    const e = { days, enable: true, readings: [] };
    toks.forEach((t, i) => {
      const role = roles[i] || 'start';
      let r = resolveTime(t, role);
      e.readings.push({ raw: t.raw, role, value: r.value, guessed: r.guessed });
      e[role] = r.value;
    });
    if (e.open && e.start && mins(e.open) >= mins(e.start)) {     // "9 to 1" etc.: if the tee time was a guess, try its other half of the day
      const rd = e.readings.find(x => x.role === 'start');
      if (rd && rd.guessed && mins(e.start) + 720 < 24 * 60) { e.start = fromMins(mins(e.start) + 720); rd.value = e.start; }
    }
    if (toks.length >= 2 && roles[0] === roles[1]) { delete e.open; delete e.start; const t = toks[toks.length - 1]; const r = resolveTime(t, roles[0]); e[roles[0]] = r.value; e.readings = [{ raw: t.raw, role: roles[0], value: r.value, guessed: r.guessed }]; }
    return { type: 'admin.schedule_set', entities: e, confidence: toks.length ? 0.98 : 0.94 };
  }

  // ------------------------------------------------------------------------------------------------ registration open / close now
  function parseRegistration(text) {
    const n = clean(text);
    if (timeTokens(n).length || shiftOf(n)) return null;          // "registration opens at 6" is the schedule
    if (/^(?:when|what|who|where|how|why|is|are|does|did|which|do (?:you|we|they|i|the|our|any|golfers|players))\b/.test(n)) return null;
    const REG = '(?:the\\s+|our\\s+|todays\\s+|today\\s+)*(?:registration|registrations|register|sign ?ups?|signups?|sign up list|sign in|sign ins|check ?in|the list|list|golfer registration|player registration)';
    const hasReg = /\b(registration|registrations|register|sign ?ups?|signups?|sign up list|sign in|sign ins|check ?in|golfer registration|player registration)\b/.test(n) || (/\bthe list\b/.test(n) && !/\b(on|off|from|to|in|of|onto|into) the list\b/.test(n));
    const LET = /\b(let|allow|allowing|letting)\s+(?:people|golfers|players|guys|everyone|anyone|folks|them)\s+(?:sign ?up|signup|register|sign in|in)\b/;
    if (/\b(stop|quit|no more|don t|dont|prevent|block)\b.*\b(letting|let|allow|allowing)?\s*(?:people|golfers|players|guys|everyone|anyone|folks)?\s*(?:from\s+)?(?:signing ?up|signing in|registering|sign ?ups?|signups?|registrations?)\b/.test(n) && !/\b(automatic|auto)\b/.test(n))
      return { type: 'admin.registration', entities: { mode: 'closed' }, confidence: 0.93 };
    if (LET.test(n) && !/\b(stop|don t|dont|not|no|quit)\b/.test(n)) return { type: 'admin.registration', entities: { mode: 'open' }, confidence: 0.93 };
    if (!hasReg) return null;
    if (/\b(automatic|automatically|auto|normal|schedule|scheduled|default|back to normal|on schedule|resume|reset|clear)\b/.test(n) && !/\b(open|close|closed|lock)\b.*\b(now|early)\b/.test(n))
      return { type: 'admin.registration', entities: { mode: 'automatic' }, confidence: 0.94 };
    const OPENV = /\b(open|opened|reopen|re open|reopened|unlock|unlocked|start|enable|turn on|switch on|allow|activate|launch|begin|go live|on)\b/, CLOSEV = /\b(close|closed|shut|shut down|lock|locked|stop|end|disable|turn off|switch off|cut off|cutoff|finish|done|off|halt|pause|no more|freeze|deactivate)\b/;
    const oi = lastIdx(new RegExp(OPENV.source, 'g'), n), ci = lastIdx(new RegExp(CLOSEV.source, 'g'), n);
    if (ci >= 0 && ci >= oi) return { type: 'admin.registration', entities: { mode: 'closed' }, confidence: 0.96 };
    if (oi >= 0) return { type: 'admin.registration', entities: { mode: 'open' }, confidence: 0.96 };
    return null;
  }

  // ------------------------------------------------------------------------------------------------ players
  const STOPNAME = /\b(the|a|an|to|for|from|on|off|out|of|in|into|onto|today|todays|tonight|game|games|round|list|roster|registration|sign ups?|signups?|sign up list|golf|play|playing|please|pls|team|his|her|their|player|golfer|golfers|players|guy|person|everyone|up|walk|walkup|walkin|new|name|as|is|are|be|being|will|should|can|now|really|just|then|also|too|that|this|and)\b/g;
  const cleanName = s => { const c = String(s || '').replace(STOPNAME, ' ').replace(/\b\d+\b/g, ' ').replace(/\s+/g, ' ').trim(); return daysIn(c).length || (/\b(off|his|her|their)\b/.test(String(s || '')) && /\bteam\b/.test(String(s || ''))) ? '' : c; };
  const WHERE = '(?:from |off |out of |on |in |for |to |into |onto )?(?:the |todays |today s |our |tonights )?(?:today|todays|list|todays list|today list|game|games|todays game|round|todays round|registration|sign ?up list|sign ?ups|signups|roster|todays roster|golf|lineup|field|tonight|tomorrow|schedule)';
  function knownPlayer(env, nameText) {
    const all = env && env.admin && env.admin.allPlayers ? env.admin.allPlayers() : null;
    if (!all) return true;
    return !!Core.matchGolfer(nameText, all).best || (Core.matchGolfer(nameText, all).ambiguous === true);
  }
  function parsePlayers(text, ctx, env) {
    const n = clean(text);
    if (/\b(admin|announcement|registration|schedule)\b/.test(n) && !/\b(approve|remove)\b/.test(n)) return null;
    if (/^(?:when|what|who|where|how|why|is|are|does|did|which|do (?:you|we|they|i|the|our|any|golfers|players))\b/.test(n)) return null;
    // approve everyone
    if (/^(?:approve|accept|admit|ok|okay|allow|confirm|clear|let in|green ?light|pass)\s+(?:all|everyone|everybody|all of them|them all|the rest|all pending|everyone pending|all the pending|all of the pending|pending|the pending|everyone waiting|all waiting|whoever is waiting)(?:\s+(?:players|golfers|guys|people|requests|signups|sign ups))?(?:\s+(?:today|now|for today|in))?$/.test(n) ||
        /^(?:approve|accept|admit|let in|ok|okay)\s+(?:all|every)\w*\s+(?:pending|waiting)/.test(n) || /^(?:let|get)\s+(?:everyone|everybody|them all|all of them)\s+in$/.test(n))
      return { type: 'admin.player_approve_all', entities: {}, confidence: 0.96 };
    let m;
    // add a walk-up (original casing is kept for the name)
    const raw = String(text || '').trim();
    const r = raw.replace(PREFIX_RAW, '').match(/^\s*(?:(?:please|pls)\s+)?(?:add|register|sign ?up|signup|sign in|put|enter|list|include|bring in|check in|create|insert)\s+(?:a\s+|an\s+|another\s+|the\s+)?(?:(?:new|late|walk[- ]?(?:up|in)|extra|guest|visiting)\s+)*(?:player|golfer|guy|person)?\s*(.+?)(?:\s+(?:to|on|onto|in|into|for|under)\s+(?:the\s+)?team\s+(\d{1,2}|one|two|three|four|five|six))?(?:\s+(?:to|on|for|onto|in|into)\s+(?:the\s+)?(?:today|todays?|tonights?)(?:\s+(?:game|list|round|roster|golf|sign ?ups?|registration|lineup))?|\s+(?:to|on|onto|in|into)\s+(?:the\s+)?(?:list|roster|game|round|lineup|field|sign ?up list|registration))?(\s+as\s+(?:the\s+|a\s+)?captain)?(?:\s+(?:for|to)\s+(?:today|todays? (?:game|list)))?\s*[.!]?$/i);
    if (r) {
      const walk = /walk[- ]?(?:up|in)|new player|late (?:player|golfer|sign)|guest/i.test(raw);
      let name = r[1].replace(/["“”]/g, '').replace(/^(?:walk[- ]?(?:up|in)|new player|player|golfer|guest)\s+/i, '').replace(/\s+(?:to|for|on)\s+(?:today|the list)$/i, '').replace(/\s+(?:team\s+\d+)$/i, '').trim();
      const verbAdd = /^(?:please\s+)?(?:add|register|sign ?up|signup|sign in|enter|list|include|bring in|check in|create|insert|put)\b/i.test(raw.replace(PREFIX_RAW, ''));
      if (name && name.length <= 40 && !/\b(game|games|tee|schedule|announcement|admin|captain of|team|teams|registration|signups?|everyone|everybody|hole|score)\b/i.test(name) && !daysIn(norm(name)).length && /^[A-Za-z][A-Za-z .'’-]*$/.test(name) && verbAdd) {
        return { type: 'admin.player_add', entities: { name, team: r[2] ? teamNum(r[2]) : null, captain: !!r[3] }, confidence: walk ? 0.97 : 0.9 };
      }
    }
    // approve one
    m = n.match(/^(?:approve|accept|admit|ok|okay|allow|confirm|green ?light|pass|clear|let in|bless|ok for|okay for)\s+(.+?)(?:\s+(?:in|for today|today|for the game|to play|into the game|for golf|for tonight|to the game))*$/);
    if (m && cleanName(m[1])) return { type: 'admin.player_approve', entities: { nameText: cleanName(m[1]) }, confidence: 0.93 };
    m = n.match(/^let\s+(.+?)\s+(?:play|in|join|tee off|golf|sign up)(?:\s+today)?$/);
    if (m && cleanName(m[1])) return { type: 'admin.player_approve', entities: { nameText: cleanName(m[1]) }, confidence: 0.92 };
    m = n.match(/^(?:set|mark)\s+(.+?)\s+(?:as\s+|to\s+)?approved$/) || n.match(/^(.+?)\s+(?:is|s|can be|should be)\s+approved$/);
    if (m && cleanName(m[1])) return { type: 'admin.player_approve', entities: { nameText: cleanName(m[1]) }, confidence: 0.9 };
    // remove one
    const RM = '(?:remove|delete|drop|kick|scratch|unregister|un register|withdraw|cancel|bounce|boot|bump|cut|take|pull|get rid of|dump|ditch|unapprove|un approve|decline|reject|deny|erase|clear)';
    m = n.match(new RegExp('^' + RM + '\\s+(.+?)\\s+' + WHERE + '$')) || n.match(new RegExp('^(?:take|pull|get)\\s+(.+?)\\s+(?:off|out of|from)\\s+(?:the |todays |today s |our )?(?:list|today|todays list|game|round|roster|sign ?ups|registration|lineup|field)$'));
    if (m && !/\bcaptain\b/.test(m[1]) && cleanName(m[1])) return { type: 'admin.player_remove', entities: { nameText: cleanName(m[1]) }, confidence: 0.94 };
    m = n.match(/^(?:mark|set|put|list|show)\s+(.+?)\s+(?:as\s+)?(?:out|not playing|absent|a no show|no show|withdrawn|cancelled|canceled|out today)$/);
    if (m && cleanName(m[1])) return { type: 'admin.player_remove', entities: { nameText: cleanName(m[1]) }, confidence: 0.92 };
    m = n.match(/^(?:scratch|unregister|withdraw|kick|boot|bounce|unapprove|decline|reject|deny)\s+(.+)$/);
    if (m && cleanName(m[1])) return { type: 'admin.player_remove', entities: { nameText: cleanName(m[1]) }, confidence: 0.93 };
    m = n.match(/^(.+?)\s+(?:is|s|isn t|isnt|can t|cant|cannot|won t|wont|will not|not|no longer|aint|ain t|dropped|dropping|backed|has|had to)\s+(?:be\s+)?(?:out|not playing|playing|coming|here|making it|make it|play|going to (?:play|make it)|able to (?:play|make it)|dropped out|pulling out|bailing|bailed|cancel(?:l)?ed|withdrawn|a no show|no show|not able to play|going to play)(?:\s+today|\s+tonight|\s+anymore)?$/);
    if (m && /\b(not|isn t|isnt|can t|cant|cannot|won t|wont|no longer|out|dropped|dropping|pulling out|bailing|bailed|cancelled|canceled|withdrawn|no show)\b/.test(n) && !/\b(is|s) (?:playing|here|coming)$/.test(n) && cleanName(m[1]) && !/\b(team|captain|admin|registration|everyone|game)\b/.test(m[1])) return { type: 'admin.player_remove', entities: { nameText: cleanName(m[1]) }, confidence: 0.9 };
    m = n.match(/^(?:remove|delete|drop|kick|scratch|cancel|bounce|boot|unregister)\s+(.+)$/);
    if (m && !/\b(captain|hole|score|game|games|team|teams|registration|announcement|admin|schedule)\b/.test(n) && !daysIn(n).length && cleanName(m[1])) return { type: 'admin.player_remove', entities: { nameText: cleanName(m[1]) }, confidence: 0.82 };
    return null;
  }
  const PREFIX_RAW = /^\s*(?:(?:hey|hi|hello|yo|ok|okay|so|um|uh|well|now|alright)[ ,]+)*(?:(?:can|could|would|will)\s+you\s+|i\s+(?:want|need|wanna)\s+(?:you\s+)?to\s+|i['’]?d like to\s+|lets\s+|let['’]?s\s+|go ahead and\s+|just\s+|need to\s+|want to\s+)*/i;

  // ------------------------------------------------------------------------------------------------ teams + captains
  const TN = '(\\d{1,2}|one|two|three|four|five|six)';
  const ON_TEAM = '(?:on|to|onto|into|in|over to|under|with|for|at)\\s+team\\s+' + TN;
  function parseTeams(text, ctx, env) {
    const n = clean(text);
    if (/\b(admin|announcement)\b/.test(n)) return null;
    if (/^(?:when|what|who|where|how|why|is|are|does|did|which|do (?:you|we|they|i|the|our|any|golfers|players))\b/.test(n)) return null;
    let m;
    const CAPV = '(?:make|set|name|pick|choose|appoint|assign|put|promote|designate|select|use|want|crown|elect|nominate|install|give)';
    // clear captain
    if ((m = n.match(new RegExp('^(?:remove|clear|drop|unset|reset|take away|take off|unassign|un assign|get rid of|delete|no|undo|fire|dump)\\s+(?:the\\s+)?(?:team\\s+)?captain\\s+(?:from|of|for|on)\\s+team\\s+' + TN + '$'))) ||
        (m = n.match(new RegExp('^team\\s+' + TN + '\\s+(?:has\\s+)?(?:no|without a?|doesn t need a?|does not need a?)\\s+captain$'))) ||
        (m = n.match(new RegExp('^(?:remove|clear|drop|unset|reset|unassign|un assign|delete|no)\\s+(?:the\\s+)?captain\\s+(?:team\\s+)?' + TN + '$'))))
      return { type: 'admin.captain_clear', entities: { team: teamNum(m[1]) }, confidence: 0.95 };
    if ((m = n.match(/^(?:remove|demote|take|strip|unmake|fire|drop|un captain|uncaptain|unassign)\s+(.+?)\s+(?:as|off as|from being|from|of being|of)\s+(?:the\s+)?(?:team\s+)?captain$/)) ||
        (m = n.match(/^(?:demote|uncaptain|un captain)\s+(.+)$/)) ||
        (m = n.match(/^(.+?)\s+(?:is\s+)?(?:no longer|not)\s+(?:the\s+|a\s+)?(?:team\s+)?captain$/)))
      return { type: 'admin.captain_clear', entities: { nameText: cleanName(m[1]) }, confidence: 0.94 };
    // set captain
    if ((m = n.match(new RegExp('^' + CAPV + '\\s+(?:the\\s+|a\\s+|new\\s+)?(?:team\\s+)?captain\\s+(?:of|for|on)\\s+team\\s+' + TN + '\\s+(?:to\\s+|as\\s+|is\\s+|be\\s+|should be\\s+)?(.+)$'))) ||
        (m = n.match(new RegExp('^(?:the\\s+|new\\s+)?captain\\s+(?:of|for|on)\\s+team\\s+' + TN + '\\s+(?:is|should be|will be|to be|to|=|becomes|goes to)\\s+(.+)$'))) ||
        (m = n.match(new RegExp('^(?:the\\s+)?team\\s+' + TN + '\\s+(?:new\\s+|the\\s+)?captain\\s+(?:is\\s+|to\\s+|should be\\s+|will be\\s+|=\\s*)?(.+)$'))) ||
        (m = n.match(new RegExp('^new captain\\s+(?:for|of|on)\\s+team\\s+' + TN + '\\s+(?:is\\s+)?(.+)$'))))
      return { type: 'admin.captain_set', entities: { team: teamNum(m[1]), nameText: cleanName(m[2]) }, confidence: 0.95 };
    if ((m = n.match(new RegExp('^' + CAPV + '\\s+(.+?)\\s+(?:as\\s+|the\\s+|a\\s+|to be\\s+|our\\s+)*(?:the\\s+)?(?:new\\s+)?(?:team\\s+)?(?:captain|cap)(?:\\s+(?:of|for|on|in)\\s+team\\s+' + TN + ')?(?:\\s+today)?$'))) ||
        (m = n.match(new RegExp('^(.+?)\\s+(?:is|as|should be|will be|to be|becomes|gets to be|can be|shall be|needs to be|has to be|must be|ought to be|gotta be|needs to become|should become|will become|is gonna be|is going to be)\\s+(?:the\\s+|a\\s+|our\\s+)?(?:new\\s+)?(?:team\\s+)?captain(?:\\s+(?:of|for|on|in)\\s+team\\s+' + TN + ')?(?:\\s+today)?$'))) ||
        (m = n.match(new RegExp('^(.+?)\\s+(?:for|as|is)\\s+(?:team\\s+)?captain(?:\\s+(?:of|for|on|in)\\s+team\\s+' + TN + ')?$'))) ||
        (m = n.match(new RegExp('^(.+?)\\s+(?:team\\s+)?captain\\s+(?:of|for|on)\\s+team\\s+' + TN + '$'))))
      { const nt = cleanName(m[1]); if (nt && !/\bcaptain\b/.test(nt)) return { type: 'admin.captain_set', entities: { team: m[2] ? teamNum(m[2]) : null, nameText: nt }, confidence: 0.95 }; }
    // team count (before assign so "make it 4 teams" is not read as a golfer)
    if ((m = n.match(/^(?:we\s+|i\s+|you\s+)?(?:set|use|make it|make|we have|we got|we ve got|play with|change to|change it to|go with|going with|switch to|do|need|want|have|give me|going to have|running|run|use up|put|only)?\s*(?:the\s+)?(?:number of\s+|total\s+)?(?:teams?\s+(?:to\s+|at\s+|of\s+|is\s+|=\s*)?)?(\d|two|three|four|five)\s+teams?(?:\s+(?:today|total|tonight|for today|please))?$/)) ||
        (m = n.match(/^(?:set\s+|change\s+|update\s+)?(?:the\s+)?(?:number of teams|team count|teams|how many teams|teams today|teams tonight|total teams)\s*(?:to\s+|is\s+|are\s+|at\s+|=\s*|:\s*)?(\d|two|three|four|five)$/)))
      return { type: 'admin.team_count', entities: { count: teamNum(m[1]) }, confidence: 0.97 };
    if (/^(?:set |use |go back to |switch to |put |leave |make )?(?:the )?(?:team count|number of teams|teams)?\s*(?:to |back to |on )?(?:auto|automatic|automatically)(?: team count| teams| number of teams)?$/.test(n) && /\bteams?\b|team count/.test(n) ||
        /^(?:let|have) (?:it|the app|the system) (?:pick|choose|set|decide)(?: the)?(?: number of)? teams$/.test(n) || /^team count auto(?:matic)?$/.test(n) || /^auto(?:matic)? teams?$/.test(n))
      return { type: 'admin.team_count', entities: { count: 'auto' }, confidence: 0.94 };
    // submit / lock the teams
    if (/^(?:submit|lock|lock in|lock up|finalize|finalise|confirm|send in|send|finish|complete|publish|post|set|save|approve|close|done with|wrap up|release)\s+(?:the\s+|all\s+|all the\s+|our\s+|todays\s+|today s\s+)*(?:teams|rosters|team rosters|team lists|lineups|team setup|team selection|team assignments|pairings|groups|team list)(?:\s+(?:now|today|for today|in))?$/.test(n) ||
        /^(?:teams|rosters|lineups|pairings)\s+(?:are\s+)?(?:set|done|final|ready|locked|good|finished|complete)$/.test(n) || /^(?:we are|we re|were|im|i m|i am) done (?:with|picking) (?:the )?teams$/.test(n) || /^(?:done|finished) (?:with|picking) (?:the )?teams$/.test(n))
      return { type: 'admin.teams_submit', entities: {}, confidence: 0.94 };
    // take off team
    if ((m = n.match(/^(?:take|remove|pull|unassign|un assign|drop|kick|get)\s+(.+?)\s+(?:off|out of|from)\s+(?:his |her |their |the |a )?(?:current )?team(?:\s+\d{1,2})?$/)) ||
        (m = n.match(/^(?:unassign|un assign)\s+(.+)$/)) || (m = n.match(/^(.+?)\s+(?:has|should have|needs)\s+no\s+team$/)))
      return { type: 'admin.team_assign', entities: { nameText: cleanName(m[1]), team: null }, confidence: 0.93 };
    // assign to team
    const MV = '(?:put|move|assign|place|switch|swap|add|send|shift|transfer|stick|throw|drop|bump|get|slot|stash|plug|reassign|re assign|change|set|make|have|let|move over|group|team up|register|sign up|sign|enter)';
    const repl = nt => ({ nameText: cleanName(nt) });
    if (!/\b(walk ?up|walk ?in|new player|guest)\b/.test(n)) {
      if ((m = n.match(new RegExp('^' + MV + '\\s+(.+?)\\s+' + ON_TEAM + '(?:\\s+(?:today|tonight|please))?$'))) && cleanName(m[1]) && (!/^(?:add|register|sign up|sign|enter)\b/.test(n) || knownPlayer(env, cleanName(m[1]))))
        return { type: 'admin.team_assign', entities: Object.assign(repl(m[1]), { team: teamNum(m[2]) }), confidence: 0.95 };
      if ((m = n.match(new RegExp('^(.+?)\\s+(?:goes|go|should go|should be|will be|to be|is|moves|move|needs to be|belongs|belong|is going|gets moved|gets put|can go|will go|has to be|has to go|must be)?\\s*(?:over\\s+)?' + ON_TEAM + '$'))) && cleanName(m[1]) && !/\b(captain|score|hole|game)\b/.test(m[1]))
        return { type: 'admin.team_assign', entities: Object.assign(repl(m[1]), { team: teamNum(m[2]) }), confidence: 0.96 };
      if ((m = n.match(new RegExp('^team\\s+' + TN + '\\s+(?:gets|takes|needs|wants|gains|should have|has|picks up|will have|adds|add)\\s+(.+)$'))) && cleanName(m[2]))
        return { type: 'admin.team_assign', entities: Object.assign(repl(m[2]), { team: teamNum(m[1]) }), confidence: 0.9 };
      if ((m = n.match(new RegExp('^(.+?)\\s+(team|to team|on team|=|goes to|->|goes on)\\s*' + TN + '$'))) && cleanName(m[1]) && !/\b(captain|score|hole|game|set|make|how|many|number)\b/.test(m[1]) && !/^(?:team|set|make)$/.test(cleanName(m[1])))
        return { type: 'admin.team_assign', entities: Object.assign(repl(m[1]), { team: teamNum(m[3]) }), confidence: m[2] === 'team' ? 0.86 : 0.96 };
    }
    return null;
  }

  // ------------------------------------------------------------------------------------------------ start / end the game
  function parseGame(text) {
    const n = clean(text);
    const nl = norm(String(text || '')).replace(/^(?:please\s+)?/, '');
    if (/^(?:let|lets|let us)\s+(?:start|begin|go|play|tee off|kick off|roll|get started)(?:\s+(?:the\s+)?(?:game|round|golf))?(?:\s+now)?$/.test(nl)) return { type: 'admin.game_start', entities: {}, confidence: 0.95 };
    if (/^(?:when|what|who|where|how|why|is|are|does|did|which|do (?:you|we|they|i|the|our|any|golfers|players))\b/.test(n)) return null;
    if (timeTokens(n).length) return null;
    if (/^(?:start|begin|kick off|kickoff|launch|open|fire up|go live with|get|commence|initiate|activate|turn on|run)\s+(?:the\s+|todays\s+|today s\s+|our\s+|this\s+)*(?:game|round|money game|golf|play|skins|match|day|competition|scoring|live scoring|tournament|event)(?:\s+(?:now|today|up|off|tonight))?$/.test(n) ||
        /^(?:lets|let|let us)\s+(?:start|begin|go|play|tee off|kick off|roll|get started)(?:\s+(?:the\s+)?(?:game|round|golf))?(?:\s+now)?$/.test(n) || /^(?:game on|play ball|tee it up|time to (?:play|start|tee off)|start playing|its time|it s time|we are (?:on|good to go)|we re (?:on|good to go)|go time|start it up|fire it up|tee off|tee off now|kick it off|begin play|get it started|get started|we can start|start now)$/.test(n))
      return { type: 'admin.game_start', entities: {}, confidence: 0.95 };
    if (/^(?:end|stop|finish|wrap up|wrap|close|complete|conclude|shut down|terminate|call|done with|finalize the day on|kill|halt|cut|call off|pause)\s+(?:the\s+|todays\s+|today s\s+|our\s+|this\s+)*(?:game|round|money game|golf|play|skins|match|day|competition|scoring|live scoring|tournament|event)(?:\s+(?:now|today|early|tonight|for today|down|up))?$/.test(n) ||
        /^(?:game over|round over|were done|we are done|we re done|we done|that s a wrap|thats a wrap|call it|call it a day|all done|that s all|thats all|we re finished|we are finished|everyone is done|that s it for today|time to stop|no more golf|done for the day|finished for the day|done for today|wrap it up|shut it down)$/.test(n))
      return { type: 'admin.game_end', entities: {}, confidence: 0.95 };
    return null;
  }

  // ------------------------------------------------------------------------------------------------ score clear
  function parseHoleClear(text) {
    const n = clean(text);
    if (!/\b(clear|delete|reset|wipe|erase|remove|undo|blank|zero|void|scrub|cleared|wiped|erased|reopen|re open|unsubmit|un submit|take out|take back|redo|nuke|throw out|toss|discard|empty|revert)\b/.test(n)) return null;
    if (/\bto\s+\d+\b/.test(n) && !/\bto blank\b/.test(n)) return null;
    const h = n.match(/\bhole\s*#?\s*(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen)\b/) || n.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+hole\b/);
    const t = n.match(/\bteam\s+(\d{1,2}|one|two|three|four|five|six)\b/);
    if (!h) return null;
    const NW = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18 };
    const hole = NW[h[1]] || Number(h[1]);
    if (!t && !/\bteam\b/.test(n) && /\b(captain|player|golfer|score for|chad)\b/.test(n)) return null;
    return { type: 'admin.hole_clear', entities: { team: t ? teamNum(t[1]) : null, hole }, confidence: 0.95 };
  }

  // ------------------------------------------------------------------------------------------------ announcements: list / edit / pin / delete
  const ANN = '(?:announcement|announcements|announcment|anouncement|annoucement|announcemnt|notice|post|message|alert|notification|update|note|blurb|news)';
  function parseAnnouncementAdmin(text, ctx, env) {
    const allAnnouncements = () => { try { return env && env.admin && env.admin.announcements ? env.admin.announcements() || [] : []; } catch (_) { return []; } };
    const raw = String(text || '').trim().replace(PREFIX_RAW, '');
    const n = clean(raw);
    if (/^(?:show|list|see|view|display|get|pull up|check|read|give me|what are|what s|whats|what announcements|any|are there any|open|look at|review|what is|which)\s*(?:me\s+)?(?:all\s+|the\s+|our\s+|any\s+|current\s+|active\s+|posted\s+|all the\s+)*(?:announcements|anouncements|announcment|notices|current announcements|posted announcements|active announcements|posts|messages|news)(?:\s+(?:posted|up|right now|now|out there|we have|on the home screen|live|currently|today))*$/.test(n) || /^(?:announcements|notices)$/.test(n) || /^what(?: s|s)? (?:posted|up on the home screen|on the home screen|currently posted|out there)$/.test(n) || /^(?:what|which) announcements (?:are|do we have)/.test(n))
      return { type: 'admin.announce_list', entities: {}, confidence: 0.94 };
    let m = raw.match(new RegExp('^\\s*(?:please\\s+)?(?:edit|change|update|fix|reword|rewrite|revise|modify|correct|replace|amend|tweak|adjust|redo|rephrase|edit up)\\s+(?:the\\s+|my\\s+|that\\s+|our\\s+|this\\s+)?(?:text of\\s+|message of\\s+|body of\\s+)?(.*?)\\s*' + ANN + '\\s*(?:(?:about|regarding|on|for|called|titled|named|with|re)\\s+(.+?)\\s*)?(?:to say|to read|so it says|so it reads|that says|that reads|saying|should say|should read|message to|text to|body to|to|->|=>|:|-|–|—|with)\\s+([\\s\\S]+)$', 'i')) ||
            raw.match(/^\s*(?:please\s+)?(?:edit|change|update)\s+announcement\s+["“]?(.+?)["”]?\s*(?:to|:|\|)\s*([\s\S]+)$/i);
    if (m) {
      const which = (m.length === 4 ? ((m[1] || '') + ' ' + (m[2] || '')).trim() : m[1]).replace(/^(?:the|my|that|our)\s+/i, '').trim();
      let body = (m.length === 4 ? m[3] : m[2]).trim(), notify = false;
      const nm = body.match(/\s*(?:\(|\s)(?:and\s+)?(?:notify|push|alert|ping)(?:\s+(?:everyone|phones|all))?\)?\s*$/i);
      if (nm) { notify = true; body = body.slice(0, nm.index).trim(); }
      const split = body.match(/^(.{2,60}?)\s*\|\s*([\s\S]+)$/);
      return { type: 'admin.announce_edit', entities: { which, title: split ? split[1].trim() : null, message: split ? split[2].trim() : body, notify }, confidence: 0.95 };
    }
    m = n.match(new RegExp('^(unpin|un pin|unsticky|unstick|unstick|pin|sticky|stick|keep|put|move|pin up|make)\\s+(?:the\\s+|that\\s+|my\\s+|our\\s+)?(.*?)(?:\\s*' + ANN + ')?(?:\\s+(?:to|at|on)\\s+(?:the\\s+)?top(?:\\s+of the (?:page|list|home screen|screen))?|\\s+on top|\\s+up top|\\s+pinned|\\s+sticky|\\s+stuck)?$'));
    if (m && /^(unpin|un pin|unsticky|unstick|pin|sticky|stick|pin up)$/.test(m[1]) || (m && /^(keep|put|move|make)$/.test(m[1]) && /\b(on top|to the top|at the top|up top|pinned|sticky|stuck)\b/.test(n) && /(announcement|notice|post|message)/.test(n)))
      return { type: 'admin.announce_pin', entities: { pinned: !/^(unpin|un pin|unsticky|unstick)$/.test(m[1]) && !/\b(unpin|unpinned|unstick|not pinned|off top|off the top)\b/.test(n), which: m[2].replace(/\b(that|this)\b/g, ' ').trim() }, confidence: 0.93 };
    m = n.match(new RegExp('^(?:delete|remove|take down|cancel|drop|get rid of|kill|clear|trash|erase|pull|retract|take off|nuke|scrap|ditch|dump|unpublish|un publish|take away|junk|toss)\\s+(?:the\\s+|that\\s+|my\\s+|our\\s+|this\\s+|an\\s+|a\\s+)?(.*?)\\s*' + ANN + '(?:\\s+(?:about|regarding|on|for|called|titled|named|re)\\s+(.+))?$')) ||
        n.match(new RegExp('^(?:delete|remove|take down|get rid of|kill|clear|trash|erase|pull|retract|nuke|scrap|unpublish)\\s+' + ANN + '\\s+(?:about\\s+|regarding\\s+|called\\s+|titled\\s+|named\\s+)?(.+)$'));
    if (m) return { type: 'admin.announce_delete', entities: { which: ((m[1] || '') + ' ' + (m[2] || '')).replace(/^(?:about|regarding)\s+/, '').replace(/\s+(?:from|off|out of)\s+(?:the\s+)?$/i, '').replace(/\s+(?:please|pls)$/i, '').trim() }, confidence: 0.95 };
    // ---- extra natural wording (edit / pin / delete)
    const EDITV = '(?:edit|change|update|fix|reword|rewrite|revise|modify|correct|replace|amend|tweak|adjust|redo|rephrase)';
    const SAYS = '(?:to say|to read|so it says|so it reads|that says|that reads|saying|should say|should read|say|says|read|reads|and make it say|and make it read|make it say|make it read|to|:)';
    const det = '(?:the\\s+|my\\s+|that\\s+|our\\s+|this\\s+)?';
    let x;
    // "<which> announcement should say Y" / "make the <which> announcement say Y" / "edit the <which> announcement and make it say Y"
    if ((x = n.match(new RegExp('^(?:please\\s+)?(?:' + EDITV + '\\s+)?' + det + '(.+?)\\s+' + ANN + '\\s+(?:and\\s+)?' + SAYS + '\\s+(.+)$'))) && !/^(?:new|an?|another)$/.test(x[1].trim())
        || (x = raw.match(new RegExp('^\\s*(?:please\\s+)?(?:make|have|let)\\s+' + det + '(.+?)\\s+' + ANN + '\\s+(?:say|read)\\s+([\\s\\S]+)$', 'i')))) {
      return { type: 'admin.announce_edit', entities: { which: x[1].replace(/^(?:please\s+)?(?:make|have|let)\s+/i, '').replace(/^(?:the|my|that|our|this)\s+/i, '').trim(), title: null, message: x[2].replace(/\s+(?:please|pls|thanks|thank you)$/i, '').trim(), notify: false }, confidence: 0.95 };
    }
    // "update lunch to burgers at 1" / "change lunch announcement burgers at 1": needs an existing announcement whose title matches
    if ((x = raw.match(new RegExp('^\\s*(?:please\\s+)?(?:edit|change|update|fix|reword)\\s+(?:the\\s+|my\\s+|that\\s+|our\\s+)?(.+?)(?:\\s+' + ANN + ')?\\s+(?:to\\s+)?([\\s\\S]+)$', 'i')))) {
      const list = allAnnouncements();
      const which = x[1].replace(/^(?:the|my|that|our|this)\s+/i, '').trim();
      if (list.length && which && !/\b(?:time|tee|start|registration|team|captain|score|hole)\b/i.test(which) && findAnnouncement(list, which).one)
        return { type: 'admin.announce_edit', entities: { which, title: null, message: x[2].replace(/^(?:to|say|says)\s+/i, '').trim(), notify: false }, confidence: 0.95 };
    }
    // unpin: "take lunch off the top" / "take the lunch announcement off the top"
    if ((x = n.match(new RegExp('^(?:take|move|remove|pull|unpin|drop)\\s+' + det + '(.*?)(?:\\s*' + ANN + ')?\\s+(?:off|from|down from)\\s+(?:the\\s+)?top$'))))
      return { type: 'admin.announce_pin', entities: { pinned: false, which: x[1].trim() }, confidence: 0.93 };
    // pin: "<which> announcement should be pinned" / "move lunch to the top"
    if ((x = n.match(new RegExp('^' + det + '(.+?)(?:\\s*' + ANN + ')?\\s+(?:should be|needs to be|to be|must be)\\s+(pinned|unpinned|at the top|on top)$'))) && /(announcement|notice|post|message)/.test(n))
      return { type: 'admin.announce_pin', entities: { pinned: x[2] !== 'unpinned', which: x[1].trim() }, confidence: 0.93 };
    if ((x = n.match(/^(?:move|put|send|bring)\s+(?:the\s+)?(.+?)\s+(?:announcement\s+)?to\s+(?:the\s+)?top$/)) && /(announcement|notice|post|message)/.test(n))
      return { type: 'admin.announce_pin', entities: { pinned: true, which: x[1].replace(/\b(?:announcement|notice|post|message)\b/g, '').trim() }, confidence: 0.93 };
    // delete: "take the lunch announcement down" / "the lunch announcement is wrong delete it"
    if ((x = n.match(new RegExp('^(?:take|pull|bring)\\s+' + det + '(.*?)\\s*' + ANN + '\\s+down$'))))
      return { type: 'admin.announce_delete', entities: { which: x[1].trim() }, confidence: 0.95 };
    if ((x = n.match(new RegExp('^' + det + '(.+?)\\s+' + ANN + '\\s+(?:is\\s+)?(?:wrong|old|outdated|bad|incorrect|no good)\\s*[,]?\\s*(?:so\\s+)?(?:delete|remove|kill|drop|trash)\\s+(?:it|that|this)$'))))
      return { type: 'admin.announce_delete', entities: { which: x[1].trim() }, confidence: 0.95 };
    return null;
  }

  // ------------------------------------------------------------------------------------------------ rewrites (broad wording -> the engine's own parsers)
  // The core already owns: admin.announce (post), admin.hole_score, admin.audit, admin.coadmin_*. Rather than duplicate them, loose
  // wordings are rewritten to one canonical sentence the core understands, then parsed by the core. Typos get one fix-up pass.
  const SN = '(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|ace|eagle|birdie|par|bogey|double bogey|double|triple)';
  const HN = '(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen)';
  const SCV = '(?:change|set|fix|update|correct|edit|make|put|record|enter|mark|adjust|switch|give|log|fix up|chang|chnage|reset|redo|amend|modify|replace|write|input|type|add)';
  const NAMEG = '([a-z][a-z .\'-]*?)';
  // ------------------------------------------------------------------------------------------------ announcements: natural wording (no "Title | Message" needed)
  const ANNW = '(?:announcements?|announcments?|anouncements?|annoucements?|announcemnts?|anouncments?|notices?|bulletins?|news)';
  const LOCN = '(?:' + ANNW + '|posts?|announcement board|board|home screen|home page)';
  const EVERYO = '(?:everyone|everybody|all|the league|the group|the guys|the golfers|all golfers|the team|the players|the whole league|them all|people|the members|yall|y all)';
  const POSTV = '(?:put|add|post|write|make|create|publish|send|share|include|insert|stick|drop|place|throw|announce|broadcast|blast|push|enter|type|do)';
  const ANNCUE = new RegExp('\\b(?:' + ANNW + '|announce|post|posts|tell ' + EVERYO + '|let ' + EVERYO + ' know|notify|message ' + EVERYO + '|alert ' + EVERYO + '|home screen)\\b');
  const squash = x => String(x || '').replace(/\s+/g, ' ').trim();
  const POLITE_ANY = /^(?:(?:hey|hi|hello|yo|ok|okay|so|um|uh|well|now|alright)[ ,]+)*(?:(?:please|pls|plz|kindly)\s+)?(?:(?:can|could|would|will)\s+(?:you|u|we)\s+(?:please\s+)?|i\s+(?:want|need|wanna|would like)\s+(?:you\s+)?to\s+|i['’]?d like (?:you )?to\s+|lets\s+|let['’]?s\s+|we\s+(?:need|want|should|have)\s+to\s+|go ahead and\s+|just\s+|need to\s+|want to\s+)*/i;
  // words that are never part of an announcement's text: leading "put/add/…" and connectors
  function tidyAnnText(b) {
    let x = squash(b).replace(/^["“'‘]+|["”'’]+$/g, '').trim();
    for (let i = 0; i < 3; i++) x = x.replace(/^(?:(?:please|pls)\s+)?(?:put|add|post|write|make|create|publish|send|share|include|insert|stick|drop|place|announce|broadcast|blast|push)(?:\s+(?:up|out|in|on))?\s+(?=\S)/i, '')
      .replace(/^(?:(?:a|an|the|this|new|another)\s+)*(?:new\s+)?(?:announcements?|notices?|posts?|messages?)\s*(?=\S)/i, '')
      .replace(/^(?:saying|that says|that reads|which says|says|that|about|with|reading|stating|to say|:|-|–|—)\s+/i, '').trim();
    x = x.replace(/^(?:a|an)\s+(?=\S)/i, '').replace(/\s+(?:message|post|note|notice|announcement)$/i, m => (x.replace(/\s+(?:message|post|note|notice|announcement)$/i, '').trim() ? '' : m));
    x = x.replace(/\s+(?:please|pls|plz|thanks|thank you|thx)$/i, '');
    return x.replace(/[\s.!]+$/, m => (/[!]$/.test(m) ? '!' : '')).trim();
  }
  function splitNotify(b) {
    let notify = false, x = squash(b);
    const pats = [
      /\s*(?:,|and|&|plus)?\s*(?:also\s+)?(?:send|with|plus|and send|then send)\s+(?:out\s+)?(?:a\s+|an\s+)?(?:push|phone alert|notification|alert|ping|text|push notification)(?:\s+(?:to\s+)?(?:everyone|all|everybody))?\s*[.!]?$/i,
      /\s*(?:,|and|&|plus)?\s*(?:ping|alert|notify|text|buzz)\s+(?:everyone|all|everybody|the league|the group|them)\s*[.!]?$/i,
      /\s*(?:,|and|&|plus)?\s*(?:with\s+)?(?:a\s+)?(?:push|phone)\s+(?:notification|alert)\s*[.!]?$/i
    ];
    for (const re of pats) { const m = x.match(re); if (m && m.index > 0) { notify = true; x = x.slice(0, m.index).trim(); } }
    return { body: x, notify };
  }
  const looksLikeOtherCommand = b => /\b(tee time|starting time|start time|registration|sign ?ups?|schedule|team \d|captain|hole \d|admin|audit)\b/i.test(b) || daysIn(norm(b)).length > 0 && /\b(time|tee|start)\b/i.test(b);
  // Where is this announcement text? Returns { body, notify, cue } or null. cue = the sentence clearly talks about announcements/everyone.
  function extractAnnouncement(raw) {
    let t = squash(raw).replace(POLITE_ANY, '').trim().replace(/^(?:please|pls)\s+/i, '');
    t = t.replace(/[\s,]+(?:please|pls|plz|thanks|thank you|thx)\s*[.!]*$/i, '').trim();
    if (!t) return null;
    const addWith = t.match(new RegExp('^(?:update|add to|put in|include in)\\s+(?:the\\s+|our\\s+)?' + ANNW + '\\s+(?:with|to include)\\s+([\\s\\S]+)$', 'i'));
    if (addWith) t = 'post announcement: ' + addWith[1];
    else if (/^(?:edit|change|update|fix|reword|rewrite|revise|modify|correct|replace|delete|remove|take down|pin|unpin|show|list|what|which|when|who|how|is|are|does|did)\b/i.test(t)) return null;
    if (/^(?:show|list|see|view)\b/i.test(t)) return null;
    const LOC = '(?:(?:in|on|into|onto|to|under|at)\\s+(?:the\\s+|our\\s+|my\\s+)?(?:' + ANNW + '|announcement\\s+(?:board|section|list|page))\\b(?:\\s+(?:section|board|list|page|area|feed))?)';
    let m, body = null, cue = false, notify = false;
    // A) location first: "in the announcements put Happy Holidays"
    if ((m = t.match(new RegExp('^' + LOC + '\\s*[,:]?\\s*(?:(?:please|pls)\\s+)?(?:' + POSTV + '(?:\\s+(?:up|out|in))?)?\\s*([\\s\\S]+)$', 'i')))) { body = m[1]; cue = true; }
    // A2) verb + location + body: "add to the announcement board happy holidays"
    else if ((m = t.match(new RegExp('^(?:' + POSTV + '(?:\\s+(?:up|out|in))?)\\s+' + LOC + '\\s*[,:]?\\s*([\\s\\S]+)$', 'i')))) { body = m[1]; cue = true; }
    // B) body then location: "put happy holidays in the announcements" / "happy holidays in the announcements"
    else if ((m = t.match(new RegExp('^([\\s\\S]+?)\\s+' + LOC + '\\s*[.!]?$', 'i')))) { body = m[1]; cue = true; }
    // C) verb + announcement noun + body: "add an announcement happy holidays", "put in an announcement …"
    else if ((m = t.match(new RegExp('^(?:' + POSTV + '(?:\\s+(?:up|out|in))?)\\s+(?:(?:a|an|the|this|new|another|one more)\\s+)*(?:' + ANNW + '|alert|message|note|update|blast|notification|push notification|post)\\s*(?:to\\s+' + EVERYO + '|for\\s+' + EVERYO + ')?\\s*([\\s\\S]*)$', 'i')))) { body = m[1]; cue = true; }
    // D) "announcement: X" / "announce X" / "new announcement X"
    else if ((m = t.match(new RegExp('^(?:new\\s+)?(?:' + ANNW + '|announce)\\s*[:\\-–—]?\\s+([\\s\\S]+)$', 'i'))) || (m = t.match(new RegExp('^(?:new\\s+)?(?:' + ANNW + '|announce)\\s*[:\\-–—]\\s*([\\s\\S]+)$', 'i')))) { body = m[1]; cue = true; }
    // E) "X announcement" (text first): "happy holidays announcement"
    else if ((m = t.match(new RegExp('^([\\s\\S]+?)\\s+(?:' + ANNW + ')\\s*[.!]?$', 'i'))) && !/^(?:the|a|an|show|list)\b/i.test(m[1])) { body = m[1]; cue = true; }
    // F) tell / let everyone know / notify everyone / message everyone
    else if ((m = t.match(new RegExp('^(?:tell|inform|remind|warn|notify|alert|ping|text|message|buzz|push|send|let)\\s+' + EVERYO + '\\s*(?:know\\s*)?(?:that|:|-|–|—|about|to)?\\s*([\\s\\S]+)$', 'i')))) { body = m[1]; cue = true; notify = /^(?:notify|alert|ping|text|message|buzz|push)\b/i.test(t); }
    // G) post/announce/send/broadcast X (to everyone)  — no announcement noun
    else if ((m = t.match(new RegExp('^(?:post|announce|send|broadcast|blast|publish|share)\\s+(?:out\\s+)?([\\s\\S]+?)(?:\\s+(?:to|with|for)\\s+' + EVERYO + ')?\\s*[.!]?$', 'i'))) && !/^(?:the\s+)?(?:teams?|scores?|results?|leaderboard)\b/i.test(m[1])) { body = m[1]; cue = new RegExp('\\b(?:to|with|for)\\s+' + EVERYO + '\\s*[.!]?$', 'i').test(t) || /^announce\b/i.test(t) || /^(?:post|send|broadcast|blast)\s+(?:out\s+)?(?:a\s+|an\s+)?(?:happy|merry|holiday|congrat|welcome|reminder|lunch|dinner|breakfast|rain|weather|cancel|cart|prize|skins|beer|drink)/i.test(t); }
    // H) "put up X" / "send out X"
    else if ((m = t.match(/^(?:put up|send out|post up)\s+(?:a\s+|an\s+)?([\s\S]+)$/i))) { body = m[1]; cue = false; }
    if (body == null) return null;
    const sn = splitNotify(body);
    body = tidyAnnText(sn.body);
    if (sn.notify) notify = true;
    if (!body || /^(?:that|this|it|them|something|anything|stuff)$/i.test(body) || /\b(?:something|anything|stuff)\b/i.test(body) || /^(?:about|regarding|on|for|with)\b|\b(?:about|regarding)$/i.test(body)) return null;
    if (/^(?:(?:in|on|to|for|from|of)\s+)?(?:the\s+|our\s+|todays\s+|today's\s+)?(?:teams?|pairings?|scores?|results?|leaderboard|leader board|standings|schedule|registration|sign ?ups?|roster|list|groups?|payouts?|winnings|audit log|admins?)$/i.test(body)) return null;
    if (/^(?:get rid of|delete|remove|take down|kill|trash|erase|drop|cancel|clear|retract|scrap|nuke|pull)\b/i.test(body)) return null;

    if (looksLikeOtherCommand(body) && !cue) return null;
    if (!/[a-z0-9]/i.test(body) || body.replace(/\b(?:in|on|into|onto|to|at|the|a|an|our|my|of|for|and|put|add|post|please)\b/gi, ' ').trim() === '') return null;
    return { body, notify, cue: cue || ANNCUE.test(norm(t)) };
  }
  // turn the extracted text into the canonical "post announcement: Title | Message"
  function canonicalAnnouncement(x) {
    const b = x.body;
    if (/\|/.test(b)) return 'post announcement: ' + b + (x.notify ? ' and notify' : '');
    const title = autoTitle(b);
    return 'post announcement: ' + title + ' | ' + b + (x.notify ? ' and notify' : '');
  }
  // A sensible title when none was given: the text itself when it is short, else its first few words, else "Announcement".
  function autoTitle(message) {
    const m = squash(message).replace(/[.!?,;:]+$/, '');
    if (!m) return 'Announcement';
    const words = m.split(' ');
    if (m.length <= 40 && words.length <= 7) return m;
    const first = m.split(/(?<=[.!?;:])\s+|\s+[-–—]\s+|,\s+/)[0].replace(/[.!?,;:]+$/, '');
    if (first && first !== m && first.length <= 40 && first.split(' ').length <= 7) return first;
    let t = '';
    for (const w of words.slice(0, 6)) { if ((t + ' ' + w).trim().length > 40) break; t = (t + ' ' + w).trim(); }
    t = t.replace(/\b(?:and|or|the|a|to|of|for|at|in|on|is|with)$/i, '').trim();
    return t && t.split(' ').length >= 2 ? t + '…' : 'Announcement';
  }
  function rewriteAnnounce(raw) {
    const x = extractAnnouncement(raw);
    if (!x) return null;
    // H) "put up X" without any announcement cue: only when X is clearly a message? keep old behaviour: do not guess.
    return canonicalAnnouncement(x);
  }
  function rewriteScore(raw) {
    const n = norm(String(raw || '')).replace(PREFIX_NORM, '');
    const out = (name, h, s) => { if (daysIn(String(name || '')).length) return null; name = String(name || '').replace(/\b(score|scores|strokes|stroke|number|total|s)\s*$/, '').replace(/^(?:the|a|an)\s+/, '').trim(); return name ? 'change ' + name + ' hole ' + h + ' to ' + s : null; };
    let m;
    if ((m = n.match(new RegExp('^' + SCV + '\\s+(?:the\\s+)?' + NAMEG + '\\s+(?:score\\s+|scores\\s+|strokes\\s+|stroke\\s+)?(?:on|for|at|in)\\s+(?:the\\s+)?(?:hole\\s+)?' + HN + '(?:st|nd|rd|th)?(?:\\s+hole)?\\s+(?:to|=|as|should be|was supposed to be|is|->|a|an|at|be)\\s+(?:a\\s+|an\\s+)?' + SN + '$'))))
      return out(m[1], m[2], m[3]);
    if ((m = n.match(new RegExp('^' + SCV + '\\s+(?:the\\s+)?' + NAMEG + '\\s+(?:to\\s+)?(?:a\\s+|an\\s+)?' + SN + '\\s+(?:on|for|at)\\s+(?:the\\s+)?(?:hole\\s+)?' + HN + '(?:st|nd|rd|th)?(?:\\s+hole)?$'))))
      return out(m[1], m[3], m[2]);
    if ((m = n.match(new RegExp('^' + NAMEG + '\\s+(?:got|shot|made|had|scored|carded|took|was|is|has|did|finished with|ended up with|recorded|should have|should be|needs)\\s+(?:a\\s+|an\\s+)?' + SN + '\\s+(?:on|for|at)\\s+(?:the\\s+)?(?:hole\\s+)?' + HN + '(?:st|nd|rd|th)?(?:\\s+hole)?$'))))
      return out(m[1], m[3], m[2]);
    if ((m = n.match(new RegExp('^' + SCV + '\\s+(?:the\\s+)?hole\\s+' + HN + '\\s+(?:score\\s+)?(?:for|of|on)\\s+' + NAMEG + '\\s+(?:to|=|as|should be|at)\\s+(?:a\\s+|an\\s+)?' + SN + '$'))))
      return out(m[2], m[1], m[3]);
    if ((m = n.match(new RegExp('^' + NAMEG + '\\s+(?:on\\s+)?(?:hole\\s+' + HN + '|' + HN + '(?:st|nd|rd|th)\\s+hole)\\s+(?:is|was|to|=|should be|->|:|a|an)\\s+(?:a\\s+|an\\s+)?' + SN + '$'))) && !/\b(team|score|scores)\b/.test(m[1]) && !/^(?:change|set|fix|update|correct|edit|make|put)\b/.test(m[1]))
      return out(m[1], m[2] || m[3], m[4]);
    if ((m = n.match(new RegExp('^' + NAMEG + '\\s+(?:hole|on hole)\\s+' + HN + '\\s+' + SN + '$'))) && !/^(?:change|set|fix|update|correct|edit|make|put)\b/.test(m[1])) return out(m[1], m[2], m[3]);
    return null;
  }
  const PREFIX_NORM = /^(?:(?:hey|hi|hello|yo|ok|okay|so|um|uh|well|now|alright)[ ,]+)*(?:(?:please|pls|plz)\s+)?(?:(?:can|could|would|will)\s+(?:you|u)\s+(?:please\s+)?|i\s+(?:want|need|wanna)\s+(?:you\s+)?to\s+|lets\s+|go ahead and\s+|just\s+|need to\s+|want to\s+)*/;
  function rewriteCoadmin(raw) {
    const n = clean(raw);
    const NM = s => s.replace(/\b(the|a|an|as|to|co|coadmin|admin|please|rights|access|privileges|status)\b/g, ' ').replace(/\s+/g, ' ').trim();
    if (/^(?:who|which|what)\b.*\b(?:admins?|coadmins?|administrators?)\b/.test(n) || /^(?:show|list|see|view|display|get|check|pull up|give me)\s+(?:me\s+)?(?:the\s+|all\s+|our\s+|current\s+)*(?:coadmins?|admins?|administrators|admin list|list of admins)$/.test(n) || /^(?:admins?|coadmins?|admin list|manage admins?|admin roster)$/.test(n))
      return 'list admins';
    let m;
    if ((m = n.match(/^(?:remove|revoke|take|strip|demote|drop|delete|unmake|fire|pull|un admin|cut)\s+(?:the\s+)?(?:coadmin|admin|admin rights|admin access|admin privileges|admin status|admin powers)\s+(?:away\s+)?(?:from|of|for)\s+(.+)$/)) ||
        (m = n.match(/^(?:remove|demote|revoke|take|drop|delete|unmake|fire|strip|cut)\s+(.+?)\s+(?:(?:as|from|off|off of|of)\s+)?(?:the\s+|an?\s+)*(?:coadmins?|admins?|administrators?|admin list|admin rights|admin access|admin privileges|admin status)$/)) ||
        (m = n.match(/^(.+?)\s+(?:is\s+)?(?:no longer|not|shouldn t be|shouldnt be|should not be|isn t|isnt|doesn t need to be|doesnt need to be|cant be|can t be)\s+(?:an?\s+|the\s+)?(?:coadmin|admin|administrator)(?:\s+anymore)?$/)))
      return 'remove ' + NM(m[1]) + ' as admin';
    if ((m = n.match(/^(?:make|add|promote|give|grant|appoint|set|designate|assign|approve|name|let|allow|elevate|upgrade|invite|bless|put|turn)\s+(.+?)\s+(?:to\s+|as\s+|an?\s+|the\s+|into\s+|on\s+)*(?:coadmin|admin|administrator|admin rights|admin access|admin privileges|admin status|admin powers|the admin list|admins|the admins|admin team|the admin team)(?:\s+(?:rights|access|privileges|status|too|also|as well))*$/)) ||
        (m = n.match(/^(?:give|grant|add|let)\s+(?:admin|admin rights|admin access|admin privileges|coadmin)\s+(?:to\s+|for\s+)?(.+)$/)) ||
        (m = n.match(/^(.+?)\s+(?:should be|needs to be|is now|will be|to be|can be|must be|becomes|is going to be|gets to be|should become|needs)\s+(?:an?\s+|the\s+)?(?:coadmin|admin|administrator|admin access|admin rights)$/)) ||
        (m = n.match(/^(?:promote)\s+(.+?)\s+(?:to\s+)?(?:coadmin|admin)$/)))
      return 'make ' + NM(m[1]) + ' an admin';
    return null;
  }
  function rewriteAudit(raw) {
    const n = clean(raw);
    if (/\b(announcement|announcements|schedule)\b/.test(n) || /^(?:post|change|set|update|edit)\b/.test(n)) return null;
    if (/\b(audit|activity log|action log|admin log|admin history|change log|changelog|change history|recent (?:admin )?(?:changes|actions|activity)|latest (?:admin )?(?:changes|actions|activity)|who changed|what changed|what did (?:the )?(?:admins?|they|everyone)|who did what|who made|who edited|what changes|history of changes|admin actions|the log|logs?|what has been changed|what have we changed|what s been changed|changes made|edit history)\b/.test(n)) return 'show the audit log';
    return null;
  }

  // ------------------------------------------------------------------------------------------------ "not sure" -> the closest ADMIN commands
  function readingNote(e) {
    const rd = (e.readings || []);
    if (!rd.length) return '';
    const lbl = { open: 'registration opens', start: 'tee time' };
    const parts = rd.map(r => 'I read "' + r.raw + '" as ' + time12(r.value) + ' (' + lbl[r.role] + ')' + (r.guessed ? ' — no AM/PM given, so I assumed ' + (Number(r.value.slice(0, 2)) < 12 ? 'AM' : 'PM') : ''));
    return parts.join('; ') + '. ';
  }
  // Words that are never a golfer's name on their own (filler / stop words / command words).
  const NAME_STOP = new Set(('a an the in on at to of for from by with into onto up out off and or but if is are was be been am do does did can could would will shall should may might must ' +
    'it its this that these those me my mine us our we you your yours they them their he she his her him i im so just please pls plz thanks thank ok okay hey hi hello yes no not all any some every everyone everybody anyone someone ' +
    'put add post make set change update new tell announce announcement announcements notice message send show list pin unpin delete remove edit fix move push team teams captain captains hole holes score scores ' +
    'registration register game games time times tee start starting schedule today tomorrow tonight day days week morning afternoon evening night now later earlier lunch dinner breakfast here there what when who where how why ' +
    'happy holidays holiday merry christmas xmas new year easter thanksgiving').split(' '));
  // Find a golfer actually named in the text: exact / prefix / typo match against the real golfer list, never a filler word.
  function golferMentioned(text, env) {
    const A = env && env.admin ? env.admin : {};
    const players = (A.allPlayers ? A.allPlayers() : null) || (env && env.golfers ? env.golfers() : []) || [];
    if (!players.length) return null;
    const words = norm(text).split(' ').filter(Boolean);
    let best = null;
    for (let len = Math.min(3, words.length); len >= 1; len--) {
      for (let k = 0; k + len <= words.length; k++) {
        const chunk = words.slice(k, k + len);
        if (chunk.every(w => NAME_STOP.has(w))) continue;
        if (len === 1 && (chunk[0].length < 3 || NAME_STOP.has(chunk[0]))) continue;
        const mm = Core.matchGolfer(chunk.join(' '), players);
        if (mm.best && mm.confidence >= 0.8 && (!best || mm.confidence > best.confidence)) best = { name: String(mm.best.name).trim(), confidence: mm.confidence };
      }
    }
    return best;
  }
  function announcementChipText(body) {
    const b = squash(body);
    if (/\|/.test(b)) return 'Post announcement: ' + b;
    return 'Post announcement: ' + autoTitle(b) + ' | ' + b;
  }
  function suggest(text, env, all) {
    const n = clean(text); const A = env && env.admin ? env.admin : {};
    const todayKey = A.todayWeekday ? A.todayWeekday() : null;
    const days = daysIn(n, todayKey); const toks = timeTokens(n);
    const day = days.length === 1 ? DAY_LABEL[days[0]] : (days.length > 1 && days.length < 7 ? DAY_LABEL[days[0]] : 'Saturday');
    const tm = toks.length ? time12(resolveTime(toks[toks.length - 1], 'start').value) : '10:00 AM';
    const gm = golferMentioned(text, env);
    const who = gm ? gm.name : null;           // only a real golfer named in the text; otherwise no name-based chips
    const ann = extractAnnouncement(text);
    const annLike = !!(ann && ann.cue) || ANNCUE.test(n);
    const cats = [
      { re: /\b(time|times|tee|start|starts|starting|begin|shotgun|schedule|game|golf|clock|hour|hours|morning|afternoon|am|pm|opens?|opening|noon|later|earlier|push|move|every|day|days|week|weekday|weekdays|weekend)\b/g, extra: days.length || toks.length ? 3 : 0,
        chips: () => toks.length || days.length ? ['Set ' + day + ' tee time to ' + tm, 'Registration opens at ' + (toks.length ? tm : '6:00 AM') + ' on ' + day, 'No game on ' + day, 'Show the schedule'] : ['Show the schedule', 'Set Saturday tee time to 10:00 AM', 'Registration opens at 6:00 AM on Saturday'] },
      { re: /\b(registration|register|signups?|sign|open|close|lock|unlock|list)\b/g, chips: () => ['Close registration now', 'Open registration', 'Registration back to automatic'] },
      { re: /\b(announcement|announcements|announce|post|tell|message|notice|notify|pin|unpin|alert|everyone|banner|news)\b/g, extra: annLike ? 4 : 0,
        chips: () => (ann && ann.body ? [announcementChipText(ann.body)] : ['Post announcement: Title | Message']).concat(['Show announcements', 'Pin the lunch announcement']) },
      { re: /\b(approve|remove|add|walk|player|players|golfer|golfers|pending|kick|scratch|sign|register)\b/g,
        chips: () => ['Approve everyone'].concat(who ? ['Approve ' + who, 'Remove ' + who + ' from today'] : []).concat(['Add walk-up Pat Lee to team 2']) },
      { re: /\b(team|teams|captain|captains|roster|rosters|lineup|assign)\b/g,
        chips: () => (who ? ['Put ' + who + ' on team 2', 'Make ' + who + ' captain'] : []).concat(['Set 4 teams', 'Submit teams']) },
      { re: /\b(start|end|game|round|begin|finish|stop|play|over|done|wrap)\b/g, chips: () => ['Start the game', 'End the game'] },
      { re: /\b(hole|score|scores|strokes|stroke|birdie|par|bogey|correct|fix|wrong|clear|wipe)\b/g, chips: () => (who ? ['Change ' + who + ' hole 9 to 5'] : []).concat(['Clear team 2 hole 9']) },
      { re: /\b(admin|admins|coadmin|coadmins|access|rights|privileges|promote|demote)\b/g, chips: () => ['List admins'].concat(who ? ['Make ' + who + ' an admin'] : []) },
      { re: /\b(audit|log|history|changes|changed|activity|actions|who)\b/g, chips: () => ['Show the audit log'] }
    ];
    const scored = cats.map((c, i) => ({ i, c, s: (n.match(c.re) || []).length + (c.extra || 0) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s || a.i - b.i);
    const chips = [];
    // an announcement-looking message: the ready-made "Post announcement: <their text>" goes first
    let annBody = ann && ann.body;
    if (!annBody && annLike) {
      const m = squash(text).match(/\b(?:about|saying|say|that says)\s+(.+)$/i);
      if (m && !/^(?:the\s+)?(?:announcements?|it|this|that)\b/i.test(m[1])) annBody = tidyAnnText(m[1]);
    }
    if (annLike && annBody) chips.push(announcementChipText(annBody));
    for (const x of scored.slice(0, 2)) for (const ch of x.c.chips()) if (chips.length < 5 && !chips.includes(ch)) chips.push(ch);
    if (!chips.length) return ['Show the schedule', 'Set Saturday tee time to 10:00 AM', 'Close registration now', 'Post announcement: Title | Message', 'Help'];
    if (!chips.includes('Help')) chips.push('Help');
    return chips;
  }


  // ------------------------------------------------------------------------------------------------ handlers
  function findAnnouncement(list, which) {
    const q = norm(which || '').replace(/\b(the|that|this|my|our|current|announcement)\b/g, ' ').replace(/\s+/g, ' ').trim();
    const sorted = list.slice().sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    if (!q || /^(latest|last|newest|recent|most recent|it)$/.test(q)) return sorted.length === 1 || /latest|last|newest|recent/.test(q) ? { one: sorted[0] } : { many: sorted };
    const hits = list.filter(a => { const t = norm(a.title); return t.includes(q) || q.split(' ').every(w => t.includes(w) || t.split(' ').some(x => x.length > 3 && Core.lev(x, w) <= 1)); });
    if (hits.length === 1) return { one: hits[0] };
    if (hits.length > 1) return { many: hits };
    return { none: true };
  }
  function pickAnnouncement(intent, list, onPick) {
    if (intent.entities.id) { const a = list.find(x => String(x.id) === String(intent.entities.id)); if (a) return onPick(a); }
    if (!list.length) return { text: 'There are no announcements right now.' };
    const f = findAnnouncement(list, intent.entities.which);
    if (f.one) return onPick(f.one);
    const opts = (f.many || list).slice(0, 6);
    return { text: f.none ? 'I could not find an announcement called "' + intent.entities.which + '". Which one?' : 'Which announcement?', choices: opts.map(a => ({ label: a.title, intent: Object.assign({}, intent, { confidence: 1, entities: Object.assign({}, intent.entities, { id: a.id }) }) })) };
  }
  const yesNo = v => (v ? 'Yes' : 'No');

  // install(assistant, env)                       -> admin surface: parsers + handlers.
  // install(assistant, env, { recognizeOnly: true }) -> regular assistant: only RECOGNIZES admin write commands so the core can
  //   point admins to the Admin Assistant (and refuse everyone else). No handlers are registered, so nothing here can run there.
  const READ_ONLY = { 'admin.schedule_show': 1, 'admin.announce_list': 1 };
  function install(assistant, envArg, opts) {
    const env = envArg || {};
    const A = () => env.admin || {};
    const act = () => env.actions || {};
    const recognizeOnly = !!(opts && opts.recognizeOnly);
    const reg = (name, parser, handlers) => {
      if (!recognizeOnly) return assistant.registerIntent(name, (t, ctx) => parser(t, ctx, env), handlers);
      assistant.registerIntent('admin_recognize_' + name, (t, ctx) => { const r = parser(t, ctx, env); return r && !READ_ONLY[r.type] ? r : null; });
    };

    // ---- loose wording -> the closest canonical command (typos, rewrites). Never writes anything itself.
    let inMeta = false;
    assistant.registerIntent('admin_wording', (t) => {
      if (inMeta) return null;
      const cands = []; const f = typoFix(t);
      if (f) cands.push(f);
      [rewriteAnnounce, rewriteScore, rewriteCoadmin, rewriteAudit].forEach(fn => { const c = fn(t) || (f ? fn(f) : null); if (c && !cands.includes(c)) cands.push(c); });
      let best = null; inMeta = true;
      try { for (const c of cands) { const p = assistant.parse(c).best; if (p && p.type.indexOf('admin.') === 0 && p.confidence >= 0.6 && (!best || p.confidence > best.confidence)) best = p; } } finally { inMeta = false; }
      if (!best || (recognizeOnly && READ_ONLY[best.type])) return null;
      return Object.assign({}, best, { confidence: best.type === 'admin.audit' ? 0.97 : Math.min(0.96, best.confidence) - 0.01 });
    });
    if (!recognizeOnly) env.fallbackChips = (t, all) => suggest(t, env, all);

    // ---- announcements
    reg('announce_admin', parseAnnouncementAdmin, {
      'admin.announce_list': () => {
        const l = A().announcements ? A().announcements() : [];
        return { kind: 'list', title: '📢 Announcements', text: l.length ? l.length + ' announcement' + (l.length === 1 ? '' : 's') + ':' : 'No announcements right now.', items: l.map(a => (a.priority === 'pinned' ? '📌 ' : '') + a.title + ' — ' + a.message), chips: ['Post announcement: Title | Message'] };
      },
      'admin.announce_edit': (intent, raw, T) => pickAnnouncement(intent, A().announcements(), a => {
        const e = intent.entities;
        const title = e.title || a.title, message = e.message;
        if (!message) return { text: 'What should it say? Example: "change the lunch announcement to Lunch is at 1 now".' };
        return T.confirmCard({
          title: 'Edit this announcement?',
          rows: [{ label: 'Title', before: a.title, after: title }, { label: 'Message', before: a.message, after: message }, { label: 'Phone alert', before: '—', after: e.notify ? 'Yes' : 'No' }],
          text: 'Saved with the Run the Game announcement editor.',
          execute: async () => { await act().editAnnouncement({ id: a.id, title, message, notify: !!e.notify }); return { text: 'Announcement updated.' }; },
          audit: { action: 'announcement_edit', subject: title, detail: 'edited', before: { title: a.title, message: a.message }, after: { title, message, notify: !!e.notify } }
        });
      }),
      'admin.announce_pin': (intent, raw, T) => pickAnnouncement(intent, A().announcements(), a => {
        const now = a.priority === 'pinned', want = !!intent.entities.pinned;
        if (now === want) return { text: '"' + a.title + '" is already ' + (want ? 'pinned' : 'not pinned') + '.' };
        return T.confirmCard({
          title: (want ? 'Pin' : 'Unpin') + ' "' + a.title + '"?', rows: [{ label: 'Pinned to the top', before: yesNo(now), after: yesNo(want) }],
          execute: async () => { await act().pinAnnouncement({ id: a.id, pinned: want }); return { text: '"' + a.title + '" is ' + (want ? 'pinned.' : 'unpinned.') }; },
          audit: { action: 'announcement_pin', subject: a.title, detail: want ? 'pinned' : 'unpinned', before: { pinned: now }, after: { pinned: want } }
        });
      }),
      'admin.announce_delete': (intent, raw, T) => pickAnnouncement(intent, A().announcements(), a => T.confirmCard({
        title: 'Remove this announcement?', rows: [{ label: 'Announcement', before: a.title + ' — ' + a.message, after: 'Removed' }],
        warning: 'Golfers will no longer see it.',
        execute: async () => { await act().deleteAnnouncement({ id: a.id }); return { text: '"' + a.title + '" was removed.' }; },
        audit: { action: 'announcement_delete', subject: a.title, detail: 'removed', before: { title: a.title, message: a.message }, after: null }
      }))
    });

    // ---- schedule (game days, registration open time, tee time)
    function scheduleCard(sched, days) {
      return days.map(k => { const d = sched.days[k]; return DAY_LABEL[k] + ': ' + (d && d.enabled ? 'registration ' + time12(d.open) + ', tee time ' + time12(d.start) : 'no game'); });
    }
    reg('schedule', parseSchedule, {
      'admin.schedule_show': () => {
        const s = A().schedule(); const st = A().scheduleState ? A().scheduleState() : null;
        return { kind: 'list', title: '🗓️ Weekly schedule', text: 'Game days and times (Eastern):', items: scheduleCard(s, DAY_KEYS).concat(st && st.override ? ['Today: registration manually ' + (st.override === 'open' ? 'OPENED' : 'CLOSED')] : []), chips: ['Set Saturday tee time to 8:30', 'Registration opens at 6 on Saturday', 'No game on Tuesday', 'Every day 6:00 to 9:30'] };
      },
      'admin.schedule_set': (intent, raw, T) => {
        const e = intent.entities; const cur = A().schedule();
        if (e.needTime) return { text: 'What time? Examples: "set Saturday tee time to 8:30", "registration opens at 6 on Saturday", "every day 6:00 to 9:30".' };
        let days = e.days && e.days.length ? e.days : null;
        if (!days) {
          const on = DAY_KEYS.filter(k => cur.days[k] && cur.days[k].enabled);
          if (on.length === 1) days = on;
          else return { text: 'Which day? Example: "set Saturday tee time to ' + time12(e.start || e.open || '09:30').replace(' AM', '').replace(' PM', '') + '" or "every day".', chips: ['Show the schedule'] };
        }
        if (e.shift && e.shiftNoDir) return { text: 'Earlier or later? Example: "push back the Saturday start 30 minutes" or "move the Saturday start up an hour".' };
        const next = JSON.parse(JSON.stringify(cur));
        const rows = [];
        for (const k of days) {
          const b = cur.days[k] || { enabled: false, open: '06:00', start: '09:30' };
          const a = Object.assign({}, b, { enabled: e.enable !== false });
          if (e.open) a.open = e.open;
          if (e.start) a.start = e.start;
          if (e.shift && a.enabled) { const f = e.shiftRole === 'open' ? 'open' : 'start'; a[f] = fromMins(mins(a[f]) + e.shift); }
          if (a.enabled && mins(a.open) >= mins(a.start)) return { text: 'On ' + DAY_LABEL[k] + ', registration (' + time12(a.open) + ') has to open before the tee time (' + time12(a.start) + '). Try "' + DAY_LABEL[k] + ' 6:00 to ' + time12(a.start).replace(' AM', '').replace(' PM', '') + '".' };
          next.days[k] = a;
          const fmt = d => (d.enabled ? 'Registration ' + time12(d.open) + ' · Tee ' + time12(d.start) : 'No game');
          if (fmt(a) !== fmt(b)) rows.push({ label: DAY_LABEL[k], before: fmt(b), after: fmt(a) });
        }
        if (!rows.length) return { text: 'That is already the schedule. Nothing to change.' };
        next.cards = null;
        return T.confirmCard({
          title: 'Change the game schedule?', rows,
          text: readingNote(e) + 'This is the weekly schedule, so it applies to every ' + days.map(k => DAY_LABEL[k]).join(' / ') + '. Registration closes at the tee time (Eastern). Saved with the Run the Game scheduler.',
          execute: async () => { await act().saveSchedule(next); return { text: 'Schedule saved.' }; },
          audit: { action: 'schedule_change', subject: days.map(k => DAY_LABEL[k]).join(', '), detail: 'weekly schedule', before: Object.fromEntries(days.map(k => [k, cur.days[k]])), after: Object.fromEntries(days.map(k => [k, next.days[k]])) }
        });
      }
    });

    // ---- registration open / close now
    reg('registration', parseRegistration, {
      'admin.registration': (intent, raw, T) => {
        const st = A().scheduleState(); const mode = intent.entities.mode;
        const label = s => ({ open: 'Open', closed: 'Closed', not_open: 'Not open yet', no_game: 'No game today' }[s] || s);
        const after = mode === 'automatic' ? st.automatic : mode;
        if ((mode === 'automatic' && !st.override) || (mode !== 'automatic' && st.override === mode)) return { text: 'Registration is already ' + (mode === 'automatic' ? 'following the schedule' : (mode === 'open' ? 'manually open' : 'manually closed')) + ' today.' };
        return T.confirmCard({
          title: mode === 'open' ? 'Open registration now?' : mode === 'closed' ? 'Close registration now?' : 'Put registration back on the schedule?',
          rows: [{ label: 'Registration today', before: label(st.state) + (st.override ? ' (manual)' : ''), after: label(after) + (mode === 'automatic' ? ' (schedule)' : ' (manual)') }],
          text: mode === 'automatic' ? 'It follows the weekly times again (' + time12(st.openTime) + '–' + time12(st.startTime) + ').' : 'This only changes today. Tomorrow follows the schedule again.',
          execute: async () => { await act().setRegistration(mode); return { text: mode === 'open' ? 'Registration is open.' : mode === 'closed' ? 'Registration is closed.' : 'Registration follows the schedule again.' }; },
          audit: { action: 'registration_override', subject: 'Registration (' + (st.ymd || 'today') + ')', detail: mode, before: { state: st.state, override: st.override || null }, after: { state: after, override: mode === 'automatic' ? null : mode } }
        });
      }
    });

    // ---- players for today
    const all = () => (A().allPlayers ? A().allPlayers() : []);
    const statusWord = s => ({ approved: 'Approved', pending: 'Pending', declined: 'Declined' }[s] || s || '—');
    reg('players', parsePlayers, {
      'admin.player_approve': (intent, raw, T) => T.pickGolfer(intent, all(), g => {
        const p = all().find(x => String(x.id) === String(g.id)) || g;
        if (p.status === 'approved') return { text: p.name + ' is already approved for today.' };
        return T.confirmCard({ title: 'Approve ' + p.name + ' for today?', rows: [{ label: p.name, before: statusWord(p.status), after: 'Approved' }],
          execute: async () => { await act().approvePlayer({ id: p.id }); return { text: p.name + ' is approved.' }; },
          audit: { action: 'player_approve', subject: p.name, detail: 'approved for today', before: { status: p.status }, after: { status: 'approved' } } });
      }),
      'admin.player_approve_all': (intent, raw, T) => {
        const pend = all().filter(p => p.status === 'pending');
        if (!pend.length) return { text: 'Nobody is waiting for approval.' };
        return T.confirmCard({ title: 'Approve ' + pend.length + ' pending golfer' + (pend.length === 1 ? '' : 's') + '?', rows: pend.map(p => ({ label: p.name, before: 'Pending', after: 'Approved' })),
          execute: async () => { for (const p of pend) await act().approvePlayer({ id: p.id }); return { text: pend.length + ' approved.' }; },
          audit: { action: 'player_approve', subject: pend.map(p => p.name).join(', '), detail: 'approved all pending', before: { pending: pend.length }, after: { approved: pend.length } } });
      },
      'admin.player_remove': (intent, raw, T) => T.pickGolfer(intent, all(), g => {
        const p = all().find(x => String(x.id) === String(g.id)) || g;
        return T.confirmCard({ title: 'Remove ' + p.name + ' from today?', rows: [{ label: p.name, before: statusWord(p.status) + (p.team ? ' · Team ' + p.team : '') + (p.is_captain ? ' · captain' : ''), after: 'Not playing today' }],
          warning: p.team ? 'Their team and any scores they entered today are affected.' : '', text: 'Their profile and league history are not touched.',
          execute: async () => { await act().removePlayer({ id: p.id }); return { text: p.name + ' was removed from today.' }; },
          audit: { action: 'player_remove', subject: p.name, detail: 'removed from today', before: { status: p.status, team: p.team || null, captain: !!p.is_captain }, after: null } });
      }),
      'admin.player_add': (intent, raw, T) => {
        const e = intent.entities;
        if (all().some(p => norm(p.name) === norm(e.name))) return { text: e.name + ' is already on today\'s list.' };
        const teams = A().teams ? A().teams() : [];
        if (e.team && !teams.some(t => Number(t.id) === Number(e.team))) return { text: 'There is no Team ' + e.team + ' today.' };
        const like = Core.matchGolfer(e.name, env.golfers ? env.golfers() : []);
        return T.confirmCard({ title: 'Add ' + e.name + ' to today?', rows: [{ label: e.name, before: 'Not signed up', after: 'Approved' + (e.team ? ' · Team ' + e.team : '') + (e.captain ? ' · captain' : '') }],
          text: like.best && norm(like.best.name) === norm(e.name) ? 'Uses their existing league profile.' : 'New name: a league profile is created the same way the "Add player" screen does.',
          execute: async () => { await act().addPlayer({ name: e.name, teamId: e.team, captain: !!e.captain }); return { text: e.name + ' was added.' }; },
          audit: { action: 'player_add', subject: e.name, detail: 'walk-up added', before: null, after: { status: 'approved', team: e.team || null, captain: !!e.captain } } });
      }
    });

    // ---- teams + captains
    const approved = () => all().filter(p => p.status === 'approved');
    function teamCheck(n) { const teams = A().teams ? A().teams() : []; return teams.some(t => Number(t.id) === Number(n)) ? null : { text: 'There is no Team ' + n + ' today (' + teams.length + ' teams).' }; }
    reg('teams', parseTeams, {
      'admin.team_assign': (intent, raw, T) => T.pickGolfer(intent, approved(), g => {
        const p = approved().find(x => String(x.id) === String(g.id)) || g; const to = intent.entities.team;
        if (to != null) { const bad = teamCheck(to); if (bad) return bad; }
        if (String(p.team || '') === String(to || '')) return { text: p.name + ' is already ' + (to ? 'on Team ' + to : 'not on a team') + '.' };
        return T.confirmCard({ title: (to ? 'Move ' + p.name + ' to Team ' + to : 'Take ' + p.name + ' off their team') + '?',
          rows: [{ label: 'Team', before: p.team ? 'Team ' + p.team : 'None', after: to ? 'Team ' + to : 'None' }].concat(p.is_captain ? [{ label: 'Captain', before: 'Yes', after: 'No' }] : []),
          warning: p.is_captain ? p.name + ' is a captain; moving them clears that.' : '', text: 'Saved with the Players screen team assignment.',
          execute: async () => { await act().assignTeam({ playerId: p.id, teamId: to }); return { text: p.name + (to ? ' is on Team ' + to + '.' : ' is off the team.') }; },
          audit: { action: 'team_assign', subject: p.name, detail: to ? 'Team ' + to : 'no team', before: { team: p.team || null, captain: !!p.is_captain }, after: { team: to || null, captain: false }, teamId: to } });
      }),
      'admin.captain_set': (intent, raw, T) => T.pickGolfer(intent, approved(), g => {
        const p = approved().find(x => String(x.id) === String(g.id)) || g;
        const to = intent.entities.team || p.team;
        if (!to) return { text: p.name + ' is not on a team yet. Say "make ' + p.name.split(' ')[0] + ' captain of team 2".' };
        const bad = teamCheck(to); if (bad) return bad;
        const team = A().teams().find(t => Number(t.id) === Number(to));
        const old = team && team.captainId ? approved().find(x => String(x.id) === String(team.captainId)) : null;
        if (old && String(old.id) === String(p.id)) return { text: p.name + ' is already captain of Team ' + to + '.' };
        return T.confirmCard({ title: 'Make ' + p.name + ' captain of Team ' + to + '?',
          rows: [{ label: 'Team ' + to + ' captain', before: old ? old.name : 'None', after: p.name }].concat(String(p.team || '') !== String(to) ? [{ label: p.name + "'s team", before: p.team ? 'Team ' + p.team : 'None', after: 'Team ' + to }] : []),
          text: (old ? old.name + ' stays on the team as a player. ' : '') + 'Saved with the existing captain assignment.',
          execute: async () => { await act().setCaptain({ teamId: to, playerId: p.id }); return { text: p.name + ' is captain of Team ' + to + '.' }; },
          audit: { action: 'captain_set', subject: p.name, detail: 'Team ' + to, before: { captain: old ? old.name : null }, after: { captain: p.name }, teamId: to } });
      }),
      'admin.captain_clear': (intent, raw, T) => {
        const run = (teamId, name) => {
          const team = (A().teams() || []).find(t => Number(t.id) === Number(teamId));
          const cap = team && team.captainId ? approved().find(x => String(x.id) === String(team.captainId)) : null;
          const capName = cap ? cap.name : name;
          if (!team || (!cap && !name)) return { text: 'Team ' + teamId + ' has no captain.' };
          return T.confirmCard({ title: 'Clear the captain of Team ' + teamId + '?', rows: [{ label: 'Team ' + teamId + ' captain', before: capName, after: 'None' }], text: capName + ' stays on the team as a player.',
            execute: async () => { await act().setCaptain({ teamId, playerId: null }); return { text: 'Team ' + teamId + ' has no captain now.' }; },
            audit: { action: 'captain_set', subject: capName, detail: 'captain cleared · Team ' + teamId, before: { captain: capName }, after: { captain: null }, teamId } });
        };
        if (intent.entities.team) { const bad = teamCheck(intent.entities.team); return bad || run(intent.entities.team); }
        return T.pickGolfer(intent, approved(), g => { const p = approved().find(x => String(x.id) === String(g.id)) || g; return p.is_captain && p.team ? run(p.team, p.name) : { text: p.name + ' is not a captain.' }; });
      },
      'admin.team_count': (intent, raw, T) => {
        const cur = A().teamCount(); const c = intent.entities.count;
        if (c !== 'auto' && (c < 2 || c > 5)) return { text: 'Pick 2 to 5 teams.' };
        const fmt = x => (x.mode === 'auto' ? 'Automatic (' + x.num + ')' : x.num + ' teams');
        const after = c === 'auto' ? { mode: 'auto', num: cur.autoNum } : { mode: 'manual', num: c };
        if (fmt(after) === fmt(cur)) return { text: 'Already ' + fmt(cur) + '.' };
        return T.confirmCard({ title: 'Change today\'s team count?', rows: [{ label: 'Teams today', before: fmt(cur), after: fmt(after) }],
          warning: cur.submitted ? 'Teams were already submitted; changing the count reopens team setup.' : '', text: 'Saved with the Teams screen team-count setting.',
          execute: async () => { await act().setTeamCount(c); return { text: 'Team count saved: ' + fmt(after) + '.' }; },
          audit: { action: 'team_count', subject: 'Team count', detail: fmt(after), before: cur, after } });
      },
      'admin.teams_submit': (intent, raw, T) => {
        const teams = A().teams ? A().teams() : [];
        if (!teams.length) return { text: 'No teams to submit yet.' };
        const open = teams.filter(t => !t.submitted);
        if (!open.length) return { text: 'All rosters are already submitted.' };
        return T.confirmCard({ title: 'Submit all team rosters?', rows: open.map(t => ({ label: t.name, before: 'Not submitted', after: 'Submitted' })),
          text: 'Same as "Submit Teams" on the Teams screen.',
          execute: async () => { await act().submitTeams(); return { text: 'Rosters submitted.' }; },
          audit: { action: 'teams_submit', subject: open.map(t => t.name).join(', '), detail: 'rosters submitted', before: { submitted: false }, after: { submitted: true } } });
      }
    });

    // ---- game start / end
    reg('game', parseGame, {
      'admin.game_start': (intent, raw, T) => A().gameStarted() ? { text: 'The game is already started.' } : T.confirmCard({ title: 'Start the game?', rows: [{ label: 'Game', before: 'Not started', after: 'Started' }],
        execute: async () => { await act().startGame(); return { text: 'Game started.' }; }, audit: { action: 'game_start', subject: 'Game', detail: 'started', before: { started: false }, after: { started: true } } }),
      'admin.game_end': (intent, raw, T) => !A().gameStarted() ? { text: 'The game is not running.' } : T.confirmCard({ title: 'End the game?', rows: [{ label: 'Game', before: 'Started', after: 'Ended' }],
        text: 'This does not finalize results to league history (that stays on the Final Results screen).',
        execute: async () => { await act().endGame(); return { text: 'Game ended.' }; }, audit: { action: 'game_end', subject: 'Game', detail: 'ended', before: { started: true }, after: { started: false } } })
    });

    // ---- clear one hole for a team (today)
    reg('hole_clear', parseHoleClear, {
      'admin.hole_clear': (intent, raw, T) => {
        const e = intent.entities;
        if (!e.team) return { text: 'Which team? Example: "clear team 2 hole 9".' };
        if (e.hole < 1 || e.hole > 18) return { text: 'Holes are 1–18.' };
        const bad = teamCheck(e.team); if (bad) return bad;
        const h = env.hole.read(e.team, e.hole);
        if (!h.submitted) return { text: 'Team ' + e.team + ' has no score on hole ' + e.hole + '.' };
        const names = Object.fromEntries(approved().map(p => [String(p.id), p.name]));
        const pts = env.points(h.playerScores, h.par);
        const totals = env.teamTotals(e.team); const side = e.hole <= 9 ? 'front' : 'back';
        return T.confirmCard({ title: 'Clear ' + h.teamName + ' hole ' + e.hole + '?',
          rows: [{ label: 'Hole ' + e.hole + ' scores', before: Object.keys(h.playerScores).map(id => (names[id] || 'Golfer') + ' ' + h.playerScores[id]).join(', '), after: 'Not entered' },
                 { label: h.teamName + ' ' + (side === 'front' ? 'Front' : 'Back') + ' / Total', before: totals[side] + ' / ' + totals.total, after: (totals[side] - pts) + ' / ' + (totals.total - pts) }],
          warning: 'The team will need to enter this hole again.', text: "Today's round only. Same as \"Clear hole\" on the Score corrections screen.",
          execute: async () => { await act().clearHole({ teamId: e.team, hole: e.hole }); return { text: h.teamName + ' hole ' + e.hole + ' was cleared.' }; },
          audit: { action: 'hole_clear', subject: h.teamName + ' · hole ' + e.hole, detail: 'cleared', before: { scores: h.playerScores, hole_points: pts }, after: null, teamId: e.team, golfDate: env.todayKey ? env.todayKey() : null } });
      }
    });
    return assistant;
  }

  const HELP_CHIPS = ['Post announcement: Lunch | Burgers at noon', 'Show announcements', 'Set Saturday tee time to 8:30', 'Registration opens at 6 on Saturday',
    'Show the schedule', 'Close registration now', 'Approve Chad', 'Add walk-up Pat Lee to team 2', 'Put Chad on team 2', 'Make Chad captain',
    'Set 4 teams', 'Submit teams', 'Change Chad hole 9 to 5', 'Clear team 2 hole 9', 'Start the game', 'Show the audit log'];
  const api = { install, HELP_CHIPS, suggest, timeTokens, resolveTime, clean, parsers: { parseSchedule, parseRegistration, parsePlayers, parseTeams, parseGame, parseHoleClear, parseAnnouncementAdmin }, timesIn, daysIn, time12, DAY_KEYS, extractAnnouncement, autoTitle };
  root.MGCAdminCommands = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
