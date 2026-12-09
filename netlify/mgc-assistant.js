/* Money Game Central — hybrid assistant (MGC-18, free tier).
 *
 * One chat panel. Everything goes through the same pipeline:
 *     text -> parse() -> intent { type, entities, confidence } -> handler -> reply
 * Built-in handlers (free, no network beyond the app's own database reads):
 *   search / navigate, golfer lookups (stats, last results, season wins), today's teams and scores, rules, schedule,
 *   and admin commands (post an announcement, change a hole score, co-admins, audit log).
 * Admin commands NEVER write directly. They return a confirm card (before -> after). Only Confirm runs them, through
 * the app's EXISTING save paths (saveAnnouncement, the admin "Score corrections" save), and every confirmed action
 * writes an audit entry (who, what, before, after, when).
 * AI: an `aiProvider` slot is called only for requests no built-in handler understands (or writing / analysis).
 * It ships DISABLED: no key, no network. Connecting AI later = config + one adapter with { name, enabled, complete() }.
 * Anything an AI adapter suggests that is an action comes back as an intent and goes through the same permission
 * and confirm path as a typed command.
 * The scoring engine is only READ (calculateHolePointsForScores for the before/after preview); never changed here.
 */
(function (root) {
  'use strict';

  // ============================================================================================ text helpers
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function norm(s) {
    return String(s || '').toLowerCase().replace(/[’']/g, "'").replace(/'s\b/g, '').replace(/[^a-z0-9#:'\s-]/g, ' ')
      .replace(/[-']/g, ' ').replace(/\s+/g, ' ').trim();
  }
  // Optimal-string-alignment distance (edits + swapped neighbours: "stast" -> "stats").
  function lev(a, b) {
    a = String(a); b = String(b);
    if (a === b) return 0;
    const m = a.length, n = b.length;
    if (!m) return n; if (!n) return m;
    const d = Array.from({ length: m + 1 }, (_, i) => { const r = new Array(n + 1).fill(0); r[0] = i; return r; });
    for (let j = 0; j <= n; j++) d[0][j] = j;
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
    return d[m][n];
  }
  // typo tolerance: 1 edit for 4-6 letters, 2 for 7+
  const allowed = w => (w.length >= 7 ? 2 : w.length >= 4 ? 1 : 0);
  const close = (word, target) => word === target || (Math.abs(word.length - target.length) <= 2 && lev(word, target) <= Math.min(allowed(word), allowed(target)));

  // words -> concept (synonyms). Multi-word phrases are checked first.
  const CONCEPTS = {
    stats: ['stats', 'stat', 'statistics', 'numbers', 'record', 'average', 'avg', 'career', 'how good', 'doing this season'],
    wins: ['wins', 'win', 'won', 'victories', 'season wins'],
    last: ['last round', 'last results', 'last result', 'recent', 'last game', 'last week', 'how did', 'latest round', 'last time'],
    leaderboard: ['leaderboard', 'leader board', 'standings', 'rankings', 'ranking', 'leaders', 'top players'],
    season: ['season center', 'season', 'this season', 'season stats'],
    schedule: ['schedule', 'tee time', 'tee times', 'hours', 'when does registration', 'registration open', 'what time', 'sign up time', 'signup time', 'cutoff'],
    scorecard: ['scorecard', 'score card', 'card', 'live score', 'live scoring', 'enter scores', 'my team'],
    rules: ['rules', 'how does it work', 'how it works', 'points system', 'how are points', 'how do payouts', 'payout rules', 'tie rules', 'best 3', 'best three'],
    profile: ['profile', 'player page', 'golfer page', 'bio'],
    history: ['history', 'past rounds', 'old rounds', 'results history', 'league history'],
    money: ['money game', 'payouts', 'payout', 'pot', 'money'],
    teams: ['teams', 'team', 'todays teams', 'who is on', 'whos on', 'groups', 'pairings'],
    scores: ['scores', 'score', 'todays scores', 'how are we doing', 'live standings', 'who is winning', 'whos winning', 'winning'],
    hall: ['hall of fame', 'hall', 'records', 'record book'],
    trophies: ['trophies', 'trophy room', 'awards'],
    players: ['players', 'whos playing', 'who is playing', 'signed up', 'sign ups', 'signups', 'roster'],
    register: ['register', 'sign me up', 'sign up', 'registration'],
    home: ['home', 'main page', 'home screen'],
    notifications: ['notifications', 'alerts', 'bell'],
    admin: ['run the game', 'admin', 'admin panel', 'settings'],
    audit: ['audit log', 'audit', 'admin log', 'what changed', 'change log', 'changelog', 'who changed'],
    admins: ['admins', 'co admins', 'coadmins', 'co admin', 'coadmin', 'administrators', 'admin list'],
    help: ['help', 'what can you do', 'commands', 'examples', 'how do i use']
  };
  const NAV_WORDS = ['open', 'go to', 'goto', 'show', 'show me', 'take me to', 'bring up', 'pull up', 'view', 'see', 'find', 'look up', 'lookup', 'search', 'where is', 'navigate to'];
  const STOP = new Set(['what', 'whats', 'what is', 'is', 'are', 'the', 'a', 'an', 'me', 'my', 'for', 'of', 'to', 'on', 'in', 'please', 'pls', 'can', 'you', 'i', 'show', 'open', 'get', 'give', 'tell', 'about', 'how', 'hows', 'does', 'do', 'did', 'and', 'with', 'at', 'go', 'take', 'see', 'find', 'look', 'up', 'pull', 'bring', 'view', 'search', 'whos', 'who', 'has', 'have', 'many', 'much', 'this', 'that', 'his', 'her', 'their', 'stats', 'today', 'todays', 'now', 'hey', 'hi', 'assistant', 'mgc']);

  const NO_FUZZ = new Set(['hole', 'holes', 'whole']);
  function conceptsIn(text) {
    const n = ' ' + norm(text) + ' ';
    const words = norm(text).split(' ').filter(Boolean);
    const found = {};
    const put = (c, v) => { found[c] = Math.max(found[c] || 0, v); };
    for (const [concept, list] of Object.entries(CONCEPTS)) {
      for (const phrase of list) if (phrase.includes(' ') && n.includes(' ' + phrase + ' ')) put(concept, 1);
    }
    for (const w of words) {
      let exact = false;
      for (const [concept, list] of Object.entries(CONCEPTS)) if (list.includes(w)) { put(concept, 1); exact = true; }
      if (exact || w.length < 4 || NO_FUZZ.has(w)) continue;
      // typo: only the single closest concept word counts
      let best = null;
      for (const [concept, list] of Object.entries(CONCEPTS)) {
        for (const phrase of list) {
          if (phrase.includes(' ') || phrase.length < 4 || !close(w, phrase)) continue;
          const d = lev(w, phrase);
          if (!best || d < best.d) best = { concept, d };
        }
      }
      if (best) put(best.concept, 0.8);
    }
    return found;
  }
  const isConceptWord = w => Object.values(CONCEPTS).some(l => l.includes(w)) ||
    (w.length >= 4 && Object.values(CONCEPTS).some(l => l.some(p => !p.includes(' ') && p.length >= 4 && close(w, p))));

  // ============================================================================================ golfer names
  // golfers: [{ id, name, ... }]. Returns { best, candidates:[{golfer, score}], confidence }.
  function matchGolfer(query, golfers) {
    const q = norm(query).replace(/\b(stats?|profile|scorecard|card|wins?|results?|last|round|average)\b/g, ' ').replace(/\s+/g, ' ').trim();
    if (!q) return { best: null, candidates: [], confidence: 0 };
    const qTokens = q.split(' ');
    const scored = [];
    for (const g of golfers || []) {
      const full = norm(g.name);
      if (!full) continue;
      const toks = full.split(' ');
      let s = 0;
      if (full === q) s = 1;
      else if (toks[0] === q) s = 0.95;                                   // first name
      else if (toks.length > 1 && toks[toks.length - 1] === q) s = 0.9;   // last name
      else if (q.length >= 3 && full.startsWith(q)) s = 0.88;
      else if (qTokens.length > 1 && qTokens.every(t => toks.some(x => x === t || (t.length >= 3 && x.startsWith(t))))) s = 0.9;
      else {
        // typo tolerance on the whole name and on each part
        const parts = [full].concat(toks);
        let bestRatio = 0;
        for (const p of parts) {
          const d = lev(q, p);
          const ratio = 1 - d / Math.max(q.length, p.length);
          if (d <= allowed(q) + (p === full ? 1 : 0)) bestRatio = Math.max(bestRatio, ratio);
        }
        if (bestRatio) s = Math.min(0.85, 0.45 + bestRatio * 0.45);
      }
      if (s > 0) scored.push({ golfer: g, score: s });
    }
    scored.sort((a, b) => b.score - a.score || String(a.golfer.name).localeCompare(String(b.golfer.name)));
    // one entry per distinct name
    const seen = new Set(); const candidates = scored.filter(c => { const k = norm(c.golfer.name); if (seen.has(k)) return false; seen.add(k); return true; });
    const top = candidates[0];
    if (!top) return { best: null, candidates: [], confidence: 0 };
    const ambiguous = candidates.length > 1 && candidates[1].score >= top.score - 0.02;
    return { best: ambiguous ? null : top.golfer, candidates: candidates.slice(0, 4), confidence: ambiguous ? top.score * 0.6 : top.score, ambiguous };
  }

  // Strip command words and return what is probably the golfer's name.
  function nameChunk(text) {
    return norm(text).split(' ').filter(w => !STOP.has(w) && !isConceptWord(w) && !NAV_WORDS.includes(w) && !/^\d+$/.test(w)).join(' ');
  }

  // ============================================================================================ parsers
  // Each parser: (text, ctx) -> null | { type, entities, confidence }
  const NUMWORD = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18 };
  const SCORE_WORD = { ace: 1, eagle: -2, birdie: -1, par: 0, bogey: 1, 'double bogey': 2, double: 2, triple: 3 };
  const numOf = s => (s == null ? null : (/^\d+$/.test(s) ? Number(s) : (NUMWORD[s] != null ? NUMWORD[s] : null)));
  const NUM = '(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen)';
  const DATE_HINT = /\b(yesterday|last (saturday|sat|week|round|time)|\d{1,2}\/\d{1,2}(\/\d{2,4})?|(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.? \d{1,2}|on (mon|tues|wednes|thurs|fri|satur|sun)day)\b/;

  function parseHoleEdit(text) {
    const n = norm(text);
    const verb = /\b(change|chnage|chage|set|fix|update|make|correct|edit|put|record|enter|switch)\b/.test(n);
    const h = n.match(new RegExp('\\b(?:hole|hol|whole|#)\\s*#?\\s*' + NUM + '\\b')) || n.match(new RegExp('\\b' + NUM + '(?:st|nd|rd|th)? hole\\b'));
    if (!h) return null;
    const hole = numOf(h[1]);
    let strokes = null, rel = null;
    const to = n.slice(h.index + h[0].length).match(new RegExp('\\b(?:to|=|as|is|was|a|an|got|shot|made)\\s+(?:a |an )?' + NUM + '\\b')) ||
               n.match(new RegExp('\\b(?:to|=|got|shot|made|had)\\s+(?:a |an )?' + NUM + '\\b'));
    if (to) strokes = numOf(to[1]);
    if (strokes == null) {
      const w = n.match(/\b(?:to|as|is|a|an|got|made)\s+(?:a |an )?(double bogey|ace|eagle|birdie|par|bogey|double|triple)\b/);
      if (w) rel = SCORE_WORD[w[1]];
    }
    if (strokes == null && rel == null) return verb ? { type: 'admin.hole_score', entities: { hole, strokes: null, nameText: nameChunk(n.replace(h[0], ' ')) }, confidence: 0.7 } : null;
    let nameText = n.replace(h[0], ' ').replace(to ? to[0] : '', ' ')
      .replace(/\b(change|chnage|chage|set|fix|update|make|correct|edit|put|record|enter|switch|score|scores|on|for|from|to|his|her|the|a|an|on|in|round|today|todays|please|double bogey|ace|eagle|birdie|par|bogey|double|triple|strokes?)\b/g, ' ')
      .replace(DATE_HINT, ' ').replace(/\s+/g, ' ').trim();
    const lowered = String(text || '').toLowerCase();
    const dm = lowered.match(DATE_HINT);
    nameText = nameText.replace(/\b\d+\b/g, ' ').replace(/\s+/g, ' ').trim();
    return { type: 'admin.hole_score', entities: { hole, strokes, relToPar: rel, nameText, otherRound: dm && !/\btoday\b/.test(lowered) ? dm[0] : null }, confidence: verb ? 0.97 : 0.85 };
  }

  const adminCmds = () => root.MGCAdminCommands || null;   // loaded after this file in the browser; lazy on purpose (it depends on this core)
  function parseAnnouncement(text) {
    const raw = String(text || '').trim();
    const m = raw.match(/^\s*(?:please\s+)?(?:(?:post|send|make|create|publish|put up|add|write|share)\s+(?:an?\s+|this\s+|the\s+|new\s+)?(?:announcement|anouncement|annoucement|announcment|notice|message to everyone|league message)|announce)\b\s*(?:that\s+)?[:\-–—]?\s*([\s\S]*)$/i);
    if (!m) return null;
    let body = (m[1] || '').trim().replace(/^(?:saying|that says|that reads|which says|stating|reading|with the message|to say)\s+/i, '').replace(/^["“](.*)["”]$/s, '$1').trim();
    let notify = false;
    const nm = body.match(/\s*(?:\(|\s)(?:and\s+)?(?:notify|push|alert)(?:\s+(?:everyone|phones|all))?\)?\s*$/i);
    if (nm) { notify = true; body = body.slice(0, nm.index).trim(); }
    let title = '', message = body;
    const split = body.match(/^(.{2,60}?)\s*(?:\||\s[-–—]\s|:\s)\s*([\s\S]+)$/);
    if (split) { title = split[1].trim(); message = split[2].trim(); }
    else if (body) {
      const first = body.split(/(?<=[.!?])\s+/)[0];
      title = first.length <= 60 && first !== body ? first.replace(/[.!?]+$/, '') : (adminCmds() && adminCmds().autoTitle ? adminCmds().autoTitle(body) : '📢 League announcement');
    }
    return { type: 'admin.announce', entities: { title, message, notify }, confidence: 0.97 };
  }

  function parseCoadmin(text) {
    const n = norm(text);
    if (/\b(list|show|who are|whos|who is)\b.*\b(co )?admins?\b/.test(n) || /^(co )?admins?$/.test(n) || /\bmanage (co )?admins?\b/.test(n) || /^co admins?/.test(n))
      return { type: 'admin.coadmin_list', entities: {}, confidence: 0.95 };
    let m = n.match(/^(?:please )?(?:make|add|approve|promote|give)\s+(.+?)\s+(?:an?\s+|as\s+(?:an?\s+)?|to\s+)?(?:co )?admin(?:istrator)?(?:\s+(?:rights|access|privileges))?$/) ||
            n.match(/^(?:add|approve)\s+(?:co )?admin\s+(.+)$/);
    if (m) return { type: 'admin.coadmin_add', entities: { nameText: m[1].replace(/\b(an?|as|admin|co)\b/g, ' ').trim() }, confidence: 0.95 };
    m = n.match(/^(?:please )?(?:remove|revoke|take away|demote|delete|drop)\s+(.+?)\s+(?:as\s+|from\s+)?(?:an?\s+)?(?:co )?admin(?:istrator)?(?:\s+(?:rights|access|privileges))?$/) ||
        n.match(/^(?:remove|revoke)\s+(?:co )?admin\s+(?:from\s+)?(.+)$/) ||
        n.match(/^(?:take|remove)\s+(?:co )?admin(?:\s+(?:rights|access))?\s+(?:away\s+)?from\s+(.+)$/);
    if (m) return { type: 'admin.coadmin_remove', entities: { nameText: m[1].replace(/\b(an?|as|admin|co|rights|access|from)\b/g, ' ').trim() }, confidence: 0.95 };
    return null;
  }

  function parseAudit(text) {
    const c = conceptsIn(text);
    return c.audit ? { type: 'admin.audit', entities: {}, confidence: 0.9 * c.audit + 0.05 } : null;
  }

  function parseHelp(text) {
    const n = norm(text);
    if (/^(help|\?|what can you do|commands|examples|how do i use (this|you)|menu)$/.test(n) || /\bwhat can you do\b/.test(n)) return { type: 'help', entities: {}, confidence: 0.99 };
    return null;
  }

  // Writing / analysis requests are the only ones meant for the (future) AI provider.
  function parseAiKind(text) {
    const n = norm(text);
    if (/^(write|draft|compose|summari[sz]e|analy[sz]e|explain why|compare|predict|recap|roast|make up|come up with|translate|rewrite|reword|brainstorm)\b/.test(n) || /\b(funny|poem|story|trash talk)\b/.test(n))
      return { kind: /^(analy|compare|predict|explain|summar)/.test(n) ? 'analysis' : 'writing' };
    return null;
  }

  const NAV_TARGETS = ['leaderboard', 'season', 'schedule', 'scorecard', 'rules', 'history', 'money', 'hall', 'trophies', 'players', 'register', 'home', 'notifications', 'admin'];

  function parseLookupOrNav(text, ctx) {
    const n = norm(text);
    const c = conceptsIn(text);
    const navVerb = NAV_WORDS.some(v => (' ' + n + ' ').includes(' ' + v + ' '));
    const golfers = ctx.golfers ? ctx.golfers() : [];
    const chunk = nameChunk(text);
    let gm = chunk ? matchGolfer(chunk, golfers) : { best: null, candidates: [], confidence: 0 };
    if (chunk && !gm.best && !gm.ambiguous && /s\b/.test(chunk)) gm = matchGolfer(chunk.replace(/s\b/g, ''), golfers);   // possessive typed without the apostrophe
    const nameHit = gm.best || (gm.ambiguous && gm.candidates.length) ? gm : null;
    const out = [];
    const ent = nameHit ? { golfer: gm.best, candidates: gm.candidates, nameText: chunk } : {};
    const nameConf = nameHit ? gm.confidence : 0;

    if (nameHit) {
      if (c.wins && !c.stats) out.push({ type: 'lookup.season_wins', entities: ent, confidence: 0.6 + 0.35 * nameConf });
      if (c.last) out.push({ type: 'lookup.last_results', entities: ent, confidence: 0.62 + 0.35 * nameConf });
      if (c.profile) out.push({ type: 'nav.profile', entities: ent, confidence: 0.62 + 0.35 * nameConf });
      if (c.scorecard) out.push({ type: 'nav.scorecard', entities: ent, confidence: 0.6 + 0.35 * nameConf });
      if (c.teams) out.push({ type: 'lookup.team_of', entities: ent, confidence: 0.58 + 0.35 * nameConf });
      if (c.stats || /\bstats?\b/.test(n) || /\bhow (is|s|has)\b/.test(n)) out.push({ type: 'lookup.stats', entities: ent, confidence: 0.6 + 0.37 * nameConf });
      // just a name ("Chad", "chad?") -> their stats, lower confidence
      if (!out.length) out.push({ type: 'lookup.stats', entities: ent, confidence: 0.35 + 0.4 * nameConf });
    }
    // Things about today's round
    const todayish = /\b(today|todays|right now|now|current|live)\b/.test(n);
    if (c.teams && !nameHit) out.push({ type: 'lookup.today_teams', entities: {}, confidence: 0.6 + 0.25 * c.teams + (todayish ? 0.1 : 0) });
    if (c.scores && !nameHit && !c.scorecard) out.push({ type: 'lookup.today_scores', entities: {}, confidence: 0.55 + 0.25 * c.scores + (todayish ? 0.12 : 0) });
    if (c.players && !nameHit && !navVerb) out.push({ type: 'lookup.today_players', entities: {}, confidence: 0.75 * c.players });
    if (c.stats && !nameHit && /\b(my|me|i)\b/.test(n)) out.push({ type: 'lookup.stats', entities: { self: true }, confidence: 0.82 });
    // Plain screens
    for (const t of NAV_TARGETS) {
      if (!c[t]) continue;
      if (nameHit && (t === 'scorecard' || t === 'history')) continue;
      let conf = 0.5 + 0.3 * c[t] + (navVerb ? 0.15 : 0);
      if (t === 'money' && c.scores) conf -= 0.1;
      if (t === 'register' && c.schedule) conf -= 0.2;
      out.push({ type: t === 'rules' || t === 'schedule' ? 'lookup.' + t : 'nav.' + t, entities: {}, confidence: Math.min(0.95, conf) });
    }
    if (c.profile && !nameHit && /\b(my|me)\b/.test(n)) out.push({ type: 'nav.my_profile', entities: {}, confidence: 0.85 });
    return out;
  }

  // ============================================================================================ the assistant
  const THRESHOLD = 0.6;

  // The default AI slot: disabled, no key, no network. Replace with setAiProvider(adapter) later.
  function disabledAiProvider() {
    return {
      name: 'none', enabled: false,
      // eslint-disable-next-line no-unused-vars
      async complete(_req) { throw new Error('AI is not connected.'); }
    };
  }

  function createAssistant(env) {
    // MGC-19: one engine, two surfaces. 'public' = the regular 💬 assistant (search, stats, navigation; admin
    // commands are NOT run there, admins are pointed to the Admin Assistant). 'admin' = the gold Admin Assistant,
    // only for admins Gabe assigned who are signed in with their own login (role.verified).
    const surface = env.surface === 'admin' ? 'admin' : 'public';
    env = env || {};
    let aiProvider = disabledAiProvider();
    const pending = new Map();          // confirm cards waiting for Confirm/Cancel
    let seq = 0;
    let followUp = null;                // e.g. waiting for an announcement message
    const parsers = [
      { name: 'admin_assistant', fn: t => (/\badmin (assistant|bot|chat|helper)\b/i.test(t) ? { type: 'nav.admin_assistant', entities: {}, confidence: 0.97 } : null) },
      { name: 'help', fn: parseHelp },
      { name: 'announcement', fn: parseAnnouncement },
      { name: 'coadmin', fn: parseCoadmin },
      { name: 'hole', fn: parseHoleEdit },
      { name: 'audit', fn: parseAudit },
      { name: 'lookup', fn: parseLookupOrNav }
    ];
    const handlers = {};

    const ctx = {
      golfers: () => (env.golfers ? env.golfers() : []),
      today: () => (env.todayPlayers ? env.todayPlayers() : []),
      role: () => (env.role ? env.role() : { isAdmin: false, isOwner: false, actor: 'Guest', verified: false, mode: 'guest' })
    };

    function parse(text) {
      const all = [];
      for (const p of parsers) {
        let r = null;
        try { r = p.fn(text, ctx); } catch (_) { r = null; }
        if (!r) continue;
        (Array.isArray(r) ? r : [r]).forEach(x => x && all.push(x));
      }
      all.sort((a, b) => b.confidence - a.confidence);
      return { best: all[0] || null, all };
    }

    function suggestions() {
      if (surface === 'admin' && typeof env.adminHelpChips === 'function') { try { return env.adminHelpChips().slice(0, 5); } catch (_) {} }
      return ["What's Chad's stats", 'Open the leaderboard', "Today's teams", 'Rules', 'When does registration open'];
    }

    function fallback(text, all) {
      if (surface === 'admin' && typeof env.fallbackChips === 'function') {
        let chips = null; try { chips = env.fallbackChips(text, all); } catch (_) {}
        if (chips && chips.length) return { text: "I'm not sure what you meant" + (text ? ' by "' + String(text).slice(0, 60) + '"' : '') + '. Did you mean one of these admin commands? (Tap one — nothing changes until you Confirm.)', chips, kind: 'fallback' };
      }
      const near = (all || []).filter(x => x.confidence >= 0.35).slice(0, 3).map(describeIntent).filter(Boolean);
      const lines = near.length ? near : suggestions();
      return { text: "I'm not sure what you meant" + (text ? ' by "' + String(text).slice(0, 60) + '"' : '') + '. Try one of these:', chips: lines, kind: 'fallback' };
    }

    function describeIntent(i) {
      const g = i.entities && (i.entities.golfer || (i.entities.candidates && i.entities.candidates[0] && i.entities.candidates[0].golfer));
      const nm = g ? g.name : '';
      switch (i.type) {
        case 'lookup.stats': return nm ? nm + "'s stats" : 'My stats';
        case 'lookup.season_wins': return nm + "'s season wins";
        case 'lookup.last_results': return nm + "'s last results";
        case 'nav.profile': return 'Open ' + nm + "'s profile";
        case 'lookup.today_teams': return "Today's teams";
        case 'lookup.today_scores': return "Today's scores";
        case 'nav.leaderboard': return 'Open the leaderboard';
        case 'nav.season': return 'Open the Season Center';
        case 'lookup.schedule': return 'Registration schedule';
        case 'lookup.rules': return 'Rules';
        default: return '';
      }
    }

    async function handle(text, opts) {
      opts = opts || {};
      const raw = String(text || '').trim();
      if (!raw) return { text: 'Type a question or a command. Try "help".', chips: suggestions() };
      if (followUp && !opts.intent) {
        const f = followUp; followUp = null;
        if (!/^(cancel|stop|never ?mind|no)$/i.test(raw)) return f(raw);
        return { text: 'OK, cancelled.' };
      }
      let intent = opts.intent || null;
      let all = [];
      if (!intent) { const p = parse(raw); intent = p.best; all = p.all; }
      // On the regular (public) surface admin commands are only recognized (no handler); run() redirects or refuses them.
      if (intent && intent.confidence >= THRESHOLD && (handlers[intent.type] || (surface === 'public' && intent.type.indexOf('admin.') === 0))) return run(intent, raw);
      // Nothing built in fits. Writing / analysis (or anything unmatched) is what the AI slot is for.
      const ai = parseAiKind(raw);
      if (aiProvider && aiProvider.enabled === true && typeof aiProvider.complete === 'function') {
        try {
          const res = await aiProvider.complete({ text: raw, kind: ai ? ai.kind : 'unmatched', context: env.aiContext ? env.aiContext() : {} });
          if (res && res.intent && handlers[res.intent.type]) return run(Object.assign({ confidence: 1, entities: {} }, res.intent), raw);
          if (res && res.text) return { text: String(res.text), kind: 'ai' };
        } catch (_) { /* fall through to the built-in fallback */ }
      }
      if (ai) return { text: 'Writing and analysis need the AI helper, which is not connected yet. I can still look things up and run league commands:', chips: suggestions(), kind: 'ai-off' };
      return fallback(raw, all);
    }

    function adminAllowed(role) { return !!(role && role.isAdmin && role.verified); }
    async function run(intent, raw) {
      const h = handlers[intent.type];
      if (intent.type.indexOf('admin.') === 0) {
        const role = ctx.role();
        if (surface === 'public') {
          // Admin commands never run in the regular assistant (MGC-19). Admins are pointed to the Admin Assistant.
          if (adminAllowed(role)) return { text: 'That is an admin command. Use the gold 🛡️ Admin Assistant for it.', kind: 'redirect', actions: [{ label: 'Open Admin Assistant', nav: { target: 'admin_assistant', text: raw } }] };
          if (role.isAdmin) return { text: 'Admin commands are in the Admin Assistant, which is only for admins Gabe assigned, signed in with their own email. The admin password still opens the Run the Game screens.', kind: 'refused' };
          return { text: 'Only league admins can do that. If you help run the game, ask Gabe to make you a co-admin.', kind: 'refused' };
        }
        if (!adminAllowed(role)) return { text: 'The Admin Assistant is only for admins Gabe assigned, signed in with their own email.', kind: 'refused' };
      }
      return h(intent, raw, tools);
    }

    // ---- confirm cards
    function confirmCard(spec) {
      const id = 'c' + (++seq);
      pending.set(id, spec);
      return { kind: 'confirm', id, title: spec.title, rows: spec.rows, warning: spec.warning || '', text: spec.text || '' };
    }
    async function confirm(id) {
      const spec = pending.get(id);
      if (!spec) return { text: 'That request already finished or was cancelled.' };
      pending.delete(id);
      const role = ctx.role();                      // permissions are checked again at the moment of writing
      if (!role.isAdmin || (surface === 'admin' && !role.verified) || (spec.ownerOnly && !role.isOwner)) return { text: 'Only league admins can do that.', kind: 'refused' };
      let result;
      try { result = await spec.execute(role); }
      catch (err) { return { text: 'Could not finish: ' + (err && err.message ? err.message : String(err)), kind: 'error' }; }
      const entry = { action: spec.audit.action, subject: spec.audit.subject, detail: spec.audit.detail, before: spec.audit.before, after: spec.audit.after,
        actor: role.actor, verified: !!role.verified, mode: role.mode, golfDate: spec.audit.golfDate || null, teamId: spec.audit.teamId || null, at: new Date().toISOString() };
      let logged = null;
      try { logged = env.backend && env.backend.logAction ? await env.backend.logAction(entry) : null; } catch (_) { logged = null; }
      return { text: (result && result.text) || 'Done.', kind: 'done', audit: logged ? (logged.where || 'saved') : 'not saved', after: result && result.after };
    }
    function cancel(id) { const had = pending.delete(id); return { text: had ? 'Cancelled. Nothing was changed.' : 'Nothing to cancel.' }; }

    // ---- golfer resolution with "did you mean"
    function pickGolfer(intent, list, onPick) {
      const e = intent.entities || {};
      if (e.golfer) return onPick(e.golfer);
      const m = e.candidates && e.candidates.length ? { best: null, candidates: e.candidates, ambiguous: e.candidates.length > 1 } : matchGolfer(e.nameText || '', list);
      if (m.best && !m.ambiguous) return onPick(m.best);
      if (m.candidates && m.candidates.length) {
        return { text: 'Which golfer did you mean?', choices: m.candidates.map(c => ({ label: c.golfer.name, intent: Object.assign({}, intent, { confidence: 1, entities: Object.assign({}, e, { golfer: c.golfer, candidates: null }) }) })) };
      }
      return { text: 'I could not find a golfer named "' + (e.nameText || '') + '".', chips: ['Players signed up today', 'Open the Hall of Fame'] };
    }

    // ================================================================== built-in handlers
    const tools = { confirmCard: s => confirmCard(s), pickGolfer: (i, l, f) => pickGolfer(i, l, f), ctx, env, surface };
    handlers.help = () => surface === 'admin' ? ({
      text: 'Admin Assistant. Every change shows a Before → After card and only happens when you tap Confirm. Examples:',
      chips: (env.adminHelpChips ? env.adminHelpChips() : ['Post announcement: Lunch | Burgers at noon', 'Change Chad hole 9 to 5', 'Show the audit log'])
        .concat(ctx.role().isOwner ? ['List admins', 'Make Chad an admin'] : [])
    }) : ({
      text: 'I can look things up and open screens. Examples:' + (adminAllowed(ctx.role()) ? '\nAdmin commands live in the gold 🛡️ Admin Assistant.' : ''),
      chips: ["What's Chad's stats", "How many wins does Chad have", "Chad's last round", 'Open the leaderboard', 'Season center', "Today's teams", 'Who is winning today', 'Rules', 'When does registration open']
        .concat(adminAllowed(ctx.role()) ? ['Open Admin Assistant'] : [])
    });

    function statsOf(golfer) { return env.stats ? env.stats(golfer) : null; }

    handlers['lookup.stats'] = intent => {
      if (intent.entities && intent.entities.self) {
        const me = env.me ? env.me() : null;
        if (!me) return { text: "I don't know who you are on this phone yet. Register for today or sign in, then ask again." };
        return statsReply(me);
      }
      return pickGolfer(intent, ctx.golfers(), statsReply);
    };
    function statsReply(golfer) {
      const s = statsOf(golfer);
      if (!s) return { text: 'No stats for ' + golfer.name + ' yet.' };
      return {
        kind: 'stats', golfer: { id: golfer.id, name: golfer.name }, stats: s,
        text: golfer.name + ': ' + s.rounds + ' round' + (s.rounds === 1 ? '' : 's') + ', ' + s.seasonWins + ' season win' + (s.seasonWins === 1 ? '' : 's') + '.',
        actions: [{ label: 'Open full profile', nav: { target: 'profile', id: golfer.id } }]
      };
    }
    handlers['lookup.season_wins'] = intent => pickGolfer(intent, ctx.golfers(), g => {
      const s = statsOf(g); if (!s) return { text: 'No rounds for ' + g.name + ' yet.' };
      return { text: g.name + ' has ' + s.seasonWins + ' win' + (s.seasonWins === 1 ? '' : 's') + ' this season (' + s.season + ') and ' + s.careerWins + ' career win' + (s.careerWins === 1 ? '' : 's') + '. A Total tie (push) does not count as a win.', actions: [{ label: 'Open full profile', nav: { target: 'profile', id: g.id } }] };
    });
    handlers['lookup.last_results'] = intent => pickGolfer(intent, ctx.golfers(), g => {
      const s = statsOf(g); if (!s || !s.recent.length) return { text: g.name + ' has no completed rounds yet.' };
      return { kind: 'stats', golfer: { id: g.id, name: g.name }, stats: s, text: g.name + "'s last round: " + s.recent[0].label + '.', actions: [{ label: 'Open full profile', nav: { target: 'profile', id: g.id } }] };
    });
    handlers['lookup.team_of'] = intent => pickGolfer(intent, ctx.today().length ? ctx.today() : ctx.golfers(), g => {
      const t = env.teamOf ? env.teamOf(g) : null;
      return t ? { text: g.name + ' is on ' + t.name + (t.captain ? ' (captain: ' + t.captain + ')' : '') + '. Teammates: ' + t.members.join(', ') + '.' } : { text: g.name + ' is not on a team today.' };
    });
    handlers['nav.profile'] = intent => pickGolfer(intent, ctx.golfers(), g => ({ text: 'Opening ' + g.name + "'s profile.", nav: { target: 'profile', id: g.id } }));
    handlers['nav.scorecard'] = intent => pickGolfer(intent, ctx.today().length ? ctx.today() : ctx.golfers(), g => {
      const onToday = ctx.today().find(p => String(p.id) === String(g.id) || (p.league_player_id && String(p.league_player_id) === String(g.id)) || norm(p.name) === norm(g.name));
      return onToday ? { text: 'Opening ' + onToday.name + "'s scorecard.", nav: { target: 'scorecard', id: onToday.id } } : { text: g.name + " isn't playing today, so there's no live scorecard. Their past rounds are on their profile.", actions: [{ label: 'Open profile', nav: { target: 'profile', id: g.id } }] };
    });
    handlers['nav.admin_assistant'] = () => {
      if (!adminAllowed(ctx.role())) return { text: 'The Admin Assistant is only for admins Gabe assigned, signed in with their own email.', kind: 'refused' };
      return surface === 'admin' ? { text: "You're in the Admin Assistant. Type \"help\" for commands." } : { text: 'Opening the Admin Assistant.', nav: { target: 'admin_assistant' } };
    };
    handlers['nav.my_profile'] = () => ({ text: 'Opening your profile.', nav: { target: 'my_profile' } });
    const SCREEN = { leaderboard: 'the leaderboard', season: 'the Season Center', history: 'league history', money: 'the Money Game', hall: 'the Hall of Fame', trophies: 'the Trophy Room', players: "today's players", register: 'registration', home: 'home', notifications: 'notifications', admin: 'Run the Game', scorecard: 'your live scorecard' };
    Object.keys(SCREEN).forEach(t => { handlers['nav.' + t] = () => ({ text: 'Opening ' + SCREEN[t] + '.', nav: { target: t } }); });
    handlers['lookup.today_teams'] = () => { const t = env.todayTeams ? env.todayTeams() : []; return t.length ? { kind: 'teams', teams: t, text: t.length + ' team' + (t.length === 1 ? '' : 's') + ' today.' } : { text: 'Teams have not been picked yet today.' }; };
    handlers['lookup.today_scores'] = () => { const s = env.todayScores ? env.todayScores() : []; return s.length ? { kind: 'scores', scores: s, text: 'Live Best 3 points (Front / Back / Total).', actions: [{ label: 'Open the Money Game', nav: { target: 'money' } }] } : { text: 'No scores yet today.' }; };
    handlers['lookup.today_players'] = () => { const p = ctx.today(); return { text: p.length ? p.length + ' golfers are signed up today: ' + p.map(x => x.name).join(', ') + '.' : 'Nobody is signed up yet today.', actions: [{ label: "Open today's players", nav: { target: 'players' } }] }; };
    handlers['lookup.rules'] = () => ({ kind: 'rules', text: 'How the Money Game works:', lines: [
      'Points per hole: eagle or better 4, birdie 3, par 2, bogey 1, double bogey or worse 0.',
      "Each team's best 3 players count on every hole (Best 3).",
      'Pot: $20 a player. 25% Front 9, 25% Back 9, 50% Total.',
      'Highest team points wins each piece.',
      'Tie for the best score on a piece = push: everyone gets that piece back ($5 Front, $5 Back, $10 Total).',
      'A tie for the best Total means no Money Game winner (no season win).'] });
    handlers['lookup.schedule'] = () => { const s = env.schedule ? env.schedule() : null; return s ? { text: s.text, actions: ctx.role().isAdmin ? [{ label: 'Change times (Run the Game)', nav: { target: 'rtg_registration' } }] : [] } : { text: 'The registration schedule is not available right now.' }; };

    // ---- admin: announcement
    handlers['admin.announce'] = intent => {
      const e = intent.entities || {};
      if (!e.message) {
        followUp = msg => handlers['admin.announce']({ type: 'admin.announce', confidence: 1, entities: parseAnnouncement('post announcement: ' + msg).entities });
        return { text: 'What should the announcement say? (Use "Title | message" to set a title.)' };
      }
      const title = e.title || '📢 League announcement';
      return confirmCard({
        title: 'Post this announcement?',
        rows: [{ label: 'Title', before: '—', after: title }, { label: 'Message', before: '—', after: e.message }, { label: 'Phone alert', before: '—', after: e.notify ? 'Yes, notify everyone' : 'No (add "and notify" to alert phones)' }],
        text: 'Everyone will see it on the home screen.',
        execute: async () => { await env.actions.postAnnouncement({ title, message: e.message, notify: !!e.notify }); return { text: 'Announcement posted: "' + title + '".' }; },
        audit: { action: 'announcement_post', subject: title, detail: e.message, before: null, after: { title, message: e.message, notify: !!e.notify } }
      });
    };

    // ---- admin: hole score
    handlers['admin.hole_score'] = intent => {
      const e = intent.entities || {};
      if (e.otherRound) return { text: 'Hole-by-hole scores are only kept for today\'s round. Past rounds (' + e.otherRound + ') are saved as totals in league history, so I can only change today\'s holes.' };
      if (!e.hole || e.hole < 1 || e.hole > 18) return { text: 'Which hole (1–18)? Example: "change Chad hole 9 to 5".' };
      if (e.strokes == null && e.relToPar == null) return { text: 'What score? Example: "change Chad hole ' + e.hole + ' to 5".' };
      const today = ctx.today();
      if (!today.length) return { text: 'Nobody is playing today, so there is no round to change.' };
      return pickGolfer(intent, today, g => {
        const player = today.find(p => String(p.id) === String(g.id)) || g;
        if (!player.team) return { text: player.name + ' is not on a team today.' };
        const hole = env.hole.read(player.team, e.hole);
        const strokes = e.strokes != null ? e.strokes : hole.par + e.relToPar;
        if (!(strokes >= 1 && strokes <= 15)) return { text: 'A hole score has to be between 1 and 15.' };
        if (!hole.submitted) return { text: "Hole " + e.hole + " hasn't been entered yet for " + hole.teamName + '. Enter it on the scorecard first; I only correct holes that are already saved.' };
        const oldStrokes = hole.playerScores[player.id];
        if (oldStrokes == null) return { text: player.name + ' has no score on hole ' + e.hole + ' yet.' };
        if (Number(oldStrokes) === strokes) return { text: player.name + ' already has a ' + strokes + ' on hole ' + e.hole + '. Nothing to change.' };
        const afterScores = Object.assign({}, hole.playerScores, { [player.id]: strokes });
        const beforePts = env.points(hole.playerScores, hole.par), afterPts = env.points(afterScores, hole.par);
        const totals = env.teamTotals(player.team);
        const delta = afterPts - beforePts;
        const side = e.hole <= 9 ? 'front' : 'back';
        const beforeT = { front: totals.front, back: totals.back, total: totals.total };
        const afterT = Object.assign({}, beforeT, { [side]: beforeT[side] + delta, total: beforeT.total + delta });
        return confirmCard({
          title: 'Change ' + player.name + "'s hole " + e.hole + '?',
          rows: [
            { label: 'Hole ' + e.hole + ' (par ' + hole.par + ')', before: String(oldStrokes), after: String(strokes) },
            { label: hole.teamName + ' hole points (Best 3)', before: String(beforePts), after: String(afterPts) },
            { label: hole.teamName + ' ' + (side === 'front' ? 'Front' : 'Back') + ' / Total', before: beforeT[side] + ' / ' + beforeT.total, after: afterT[side] + ' / ' + afterT.total }
          ],
          text: "Today's round. Saved with the same score-correction save the Run the Game screen uses.",
          execute: async () => { await env.actions.setHoleScore({ teamId: player.team, hole: e.hole, playerId: player.id, strokes }); return { text: player.name + ' hole ' + e.hole + ' is now ' + strokes + '. ' + hole.teamName + ' hole points: ' + afterPts + '.' }; },
          audit: { action: 'hole_score_edit', subject: player.name + ' · hole ' + e.hole, detail: hole.teamName, before: { strokes: Number(oldStrokes), hole_points: beforePts, team: beforeT }, after: { strokes, hole_points: afterPts, team: afterT }, teamId: player.team, golfDate: env.todayKey ? env.todayKey() : null }
        });
      });
    };

    // ---- admin: audit log
    handlers['admin.audit'] = async () => {
      const list = env.backend && env.backend.listActions ? await env.backend.listActions(30) : { rows: [], where: 'none' };
      return { kind: 'audit', rows: list.rows || [], where: list.where, text: (list.rows || []).length ? 'Latest admin actions:' : 'No admin actions logged yet.' };
    };

    // ---- owner: co-admins
    function ownerOnly() { const r = ctx.role(); return r.isOwner ? null : { text: 'Only the league owner (Gabe) can manage co-admins' + (r.mode === 'password' ? '. Sign in with your email first; the admin password alone does not identify you.' : '.'), kind: 'refused' }; }
    handlers['admin.coadmin_list'] = async () => {
      const r = ctx.role();
      const list = env.backend && env.backend.listAdmins ? await env.backend.listAdmins() : { rows: [] };
      return { kind: 'admins', rows: list.rows || [], canManage: !!r.isOwner, note: list.note || '', text: (list.rows || []).length ? 'League admins:' : 'No admins found.' };
    };
    async function coadminChange(intent, makeAdmin) {
      const refused = ownerOnly(); if (refused) return refused;
      const candidates = env.backend && env.backend.adminCandidates ? await env.backend.adminCandidates() : ctx.golfers();
      return pickGolfer(intent, candidates, g => {
        if (makeAdmin && g.isAdmin) return { text: g.name + ' is already an admin.' };
        if (!makeAdmin && !g.isAdmin) return { text: g.name + ' is not an admin.' };
        if (!makeAdmin && g.isOwner) return { text: g.name + ' is the league owner and always stays admin.' };
        if (g.linked === false) return { text: g.name + ' has to sign in once with their own email before they can be an admin, so the audit log knows it is them.' };
        return confirmCard({
          title: (makeAdmin ? 'Make ' : 'Remove ') + g.name + (makeAdmin ? ' a co-admin?' : ' as co-admin?'),
          rows: [{ label: 'Admin', before: makeAdmin ? 'No' : 'Yes', after: makeAdmin ? 'Yes — same admin powers as Gabe (except managing admins)' : 'No' }],
          text: makeAdmin ? g.name + ' will be able to post announcements, fix scores, and use Run the Game. Every change is logged with their name.' : g.name + ' keeps their profile and history.',
          ownerOnly: true,
          execute: async () => { await env.backend.setAdmin(g, makeAdmin); return { text: g.name + (makeAdmin ? ' is now a co-admin.' : ' is no longer an admin.') }; },
          audit: { action: makeAdmin ? 'coadmin_grant' : 'coadmin_revoke', subject: g.name, detail: makeAdmin ? 'co-admin approved' : 'co-admin removed', before: { is_admin: !makeAdmin }, after: { is_admin: makeAdmin } }
        });
      });
    }
    handlers['admin.coadmin_add'] = intent => coadminChange(intent, true);
    handlers['admin.coadmin_remove'] = intent => coadminChange(intent, false);

    return {
      handle, confirm, cancel, parse, handlers, parsers,
      pendingCount: () => pending.size,
      // Pluggable pieces
      surface,
      registerIntent(name, parser, handler) { parsers.push({ name, fn: parser }); if (handler) Object.assign(handlers, handler); },
      setAiProvider(p) {
        if (!p || typeof p.complete !== 'function' || typeof p.name !== 'string') throw new Error('AI provider needs { name, enabled, complete(request) }');
        aiProvider = p; return p;
      },
      aiProvider: () => aiProvider,
      threshold: THRESHOLD
    };
  }

  const api = { createAssistant, matchGolfer, norm, lev, conceptsIn, parseHoleEdit, parseAnnouncement, parseCoadmin, disabledAiProvider, esc, CONCEPTS };
  root.MGCAssistantCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
