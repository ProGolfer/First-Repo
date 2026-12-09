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
    mon: ['monday', 'mondays', 'mon'], tue: ['tuesday', 'tuesdays', 'tue', 'tues'], wed: ['wednesday', 'wednesdays', 'wed', 'weds'],
    thu: ['thursday', 'thursdays', 'thu', 'thur', 'thurs'], fri: ['friday', 'fridays', 'fri'], sat: ['saturday', 'saturdays', 'sat', 'sats'],
    sun: ['sunday', 'sundays', 'sun']
  };
  function dayOfWord(w) {
    for (const k of DAY_KEYS) if (DAY_WORDS[k].includes(w)) return k;
    if (w.length >= 5) for (const k of DAY_KEYS) if (Core.lev(w, DAY_WORDS[k][0]) <= 2 || Core.lev(w, DAY_WORDS[k][1]) <= 1) return k;
    return null;
  }
  // Returns the weekday keys a sentence talks about ([] = none named).
  function daysIn(n, todayKey) {
    const out = new Set();
    if (/\b(every ?day|daily|all week|each day|all days|7 days|seven days)\b/.test(n)) DAY_KEYS.forEach(k => out.add(k));
    if (/\bweekdays?\b/.test(n)) ['mon', 'tue', 'wed', 'thu', 'fri'].forEach(k => out.add(k));
    if (/\bweekends?\b/.test(n)) ['sat', 'sun'].forEach(k => out.add(k));
    if (todayKey && /\btoday\b/.test(n)) out.add(todayKey);
    if (todayKey && /\btomorrow\b/.test(n)) out.add(DAY_KEYS[(DAY_KEYS.indexOf(todayKey) + 1) % 7]);
    n.split(' ').forEach(w => { const k = dayOfWord(w); if (k) out.add(k); });
    return DAY_KEYS.filter(k => out.has(k));
  }
  const pad = v => String(v).padStart(2, '0');
  // "8:30", "8:30am", "8am", "8 30 am", "noon", "13:15". No am/pm: 5–11 = AM, 12 = noon, 1–4 = PM (golf hours).
  const TIME_RE = /\b(noon|(\d{1,2})(?::(\d{2})|\s(\d{2})(?=\s*(?:am|pm|a m|p m)\b))?\s*(am|pm|a m|p m|a|p)?)\b/g;
  function timesIn(n) {
    const out = [];
    const clean = n.replace(/\bteam\s+\d+\b/g, ' ').replace(/\bhole\s+\d+\b/g, ' ');
    let m; TIME_RE.lastIndex = 0;
    while ((m = TIME_RE.exec(clean))) {
      if (m[1] === 'noon') { out.push('12:00'); continue; }
      let h = Number(m[2]); const min = m[3] || m[4] || '00'; const ap = (m[5] || '').replace(/\s/g, '');
      if (!m[3] && !m[4] && !ap && !/\b(at|to|from|until|till|by|opens?|time|tee|starts?|closes?|is|be|-)\s*$/.test(clean.slice(0, m.index)) && !/^\s*(-|to|until|till)\b/.test(clean.slice(m.index + m[0].length))) continue; // a bare number needs "at 8" / "6 to 9"
      if (h > 23 || Number(min) > 59) continue;
      if (ap.startsWith('p') && h < 12) h += 12;
      else if (ap.startsWith('a') && h === 12) h = 0;
      else if (!ap && h >= 1 && h <= 4) h += 12;
      out.push(pad(h) + ':' + pad(min));
    }
    return out;
  }
  function time12(hhmm) {
    if (!hhmm) return '—';
    const [h, m] = hhmm.split(':').map(Number);
    return ((h % 12) || 12) + ':' + pad(m) + ' ' + (h < 12 ? 'AM' : 'PM');
  }
  const mins = hhmm => { const [h, m] = String(hhmm).split(':').map(Number); return h * 60 + m; };
  const TEAM_RE = /\bteam\s+(\d{1,2}|one|two|three|four|five|six)\b/;
  const NUMW = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
  const teamNum = s => (s == null ? null : (NUMW[s] || Number(s)));

  // ------------------------------------------------------------------------------------------------ parsers
  const SCHEDULE_WORDS = /\b(tee ?times?|tee ?off|tee at|golf (start|starts|time|at)|start ?time|starts? at|game ?times?|games? (at|start|starts|time)|golf at|schedule|registration (opens?|open time|starts?|closes?|close time|cutoff)|sign ?ups? (opens?|open|close|closes)|signups? (opens?|closes?)|open time|opens at|cutoff|cut off|close time|(close|closes|closing|cut off|cutoff for|open|opens|opening) (the )?(registration|sign ?ups?|signups?))\b/;
  function parseSchedule(text, ctx, env) {
    const n = norm(String(text || '').replace(/(\d|am|pm|a\.m\.|p\.m\.)\s*[-–—]\s*(\d)/gi, '$1 to $2'));
    const todayKey = env && env.admin && env.admin.todayWeekday ? env.admin.todayWeekday() : null;
    if (/^(show|see|view|list|what s|whats|what is|what are)?\s*(the\s+)?(weekly\s+|game\s+)?(schedule|game times|tee times|game days)(\s+(this|for the) week)?$/.test(n))
      return { type: 'admin.schedule_show', entities: {}, confidence: 0.97 };   // beats the public schedule lookup on the admin surface
    const days = daysIn(n, todayKey);
    // day off / day on
    let m = n.match(/^(?:please )?(?:no (?:game|golf)|cancel(?: the)?(?: game)?|turn off|remove|take off|drop|skip|disable)(?:\s+(?:on|for))?\s+(.+?)(?:\s+game)?(?:\s+games)?$/);
    if (m && days.length && !timesIn(n).length && !/\bfrom\b/.test(n) && !/\b(registration|sign ?ups?|announcement|admin|captain|team)\b/.test(n))
      return { type: 'admin.schedule_set', entities: { days, enable: false }, confidence: 0.93 };
    const t = timesIn(n);
    const wantsOn = /^(?:please )?(?:add|turn on|enable|start|schedule|we play|play)\b.*\b(game|games|golf)?\b/.test(n) && days.length && !/\b(announcement|admin|captain|team|walk ?up)\b/.test(n);
    if (!SCHEDULE_WORDS.test(n) && !(wantsOn && (t.length || /\b(game|games|golf)\b/.test(n))) && !(days.length && t.length)) return null;
    if (/\b(team|teams|walk ?up|approve)\b/.test(n)) return null;
    if (/\b(announcement|admin|captain|hole)\b/.test(n)) return null;
    const e = { days, enable: true };
    const range = n.match(/(?:from\s+)?(noon|\d{1,2}(?::\d{2})?\s*(?:am|pm|a|p)?)\s*(?:-|to|until|till|thru|through)\s*(noon|\d{1,2}(?::\d{2})?\s*(?:am|pm|a|p)?)\b/);
    if ((range || !/\b(opens?|open time|tee|start|close|closes|cutoff)\b/.test(n)) && t.length >= 2) { e.open = t[0]; e.start = t[1]; }
    else if (range && t.length >= 2) { e.open = t[0]; e.start = t[1]; }
    else if (t.length) {
      if (/\b(registration|sign ?ups?|signups?|register(ing)?)\s+(opens?|open time|starts?)\b|\bopen time\b|\bopens at\b|\b(open|opens|opening) (the )?(registration|sign ?ups?|signups?)\b/.test(n)) e.open = t[0];
      else e.start = t[0];                                         // tee time = golf start = registration closes
    }
    if (!t.length && !wantsOn) return { type: 'admin.schedule_set', entities: Object.assign(e, { needTime: true }), confidence: 0.75 };
    return { type: 'admin.schedule_set', entities: e, confidence: 0.94 };
  }
  function parseRegistration(text) {
    const n = norm(text);
    if (timesIn(n).length) return null;                            // "registration opens at 6" is the schedule
    const REG = '(?:the\\s+)?(?:registration|registrations|sign ?ups?|signups?|sign up list|the list)';
    if (new RegExp('^(?:please )?(?:open|reopen|re open|unlock|start)\\s+' + REG + '(?:\\s+(?:now|early|today|back up|again|up))?$').test(n))
      return { type: 'admin.registration', entities: { mode: 'open' }, confidence: 0.96 };
    if (new RegExp('^(?:please )?(?:close|lock|stop|end|shut)\\s+' + REG + '(?:\\s+(?:now|early|today|down))?$').test(n))
      return { type: 'admin.registration', entities: { mode: 'closed' }, confidence: 0.96 };
    if (/\b(registration|sign ?ups?|signups?)\b.*\b(automatic|auto|normal|schedule|back to normal)\b/.test(n) || /^(reset|clear) (the )?(registration|sign ?ups?)( override)?$/.test(n))
      return { type: 'admin.registration', entities: { mode: 'automatic' }, confidence: 0.94 };
    return null;
  }
  function parsePlayers(text) {
    const n = norm(text);
    if (/\b(admin|announcement)\b/.test(n)) return null;
    if (/^(?:please )?approve (?:all|everyone|everybody|all pending|all the pending|the pending)(?: players| golfers)?(?: today)?$/.test(n))
      return { type: 'admin.player_approve_all', entities: {}, confidence: 0.95 };
    let m = n.match(/^(?:please )?approve\s+(.+?)(?:\s+for today|\s+today)?$/);
    if (m) return { type: 'admin.player_approve', entities: { nameText: m[1] }, confidence: 0.93 };
    m = n.match(/^(?:please )?(?:remove|delete|drop|take|kick|scratch|unregister|cancel)\s+(.+?)\s+(?:from|off|out of)\s+(?:today|todays list|today list|the list|the game|todays game|today game|the round|registration|the sign ?up list|todays round)$/) ||
        n.match(/^(?:please )?(?:scratch|unregister)\s+(.+)$/);
    if (m) return { type: 'admin.player_remove', entities: { nameText: m[1] }, confidence: 0.94 };
    m = n.match(/^(?:please )?(?:remove|delete|drop|kick)\s+(.+)$/);
    if (m && !/\b(captain|hole|score|game|games|team|teams|registration)\b/.test(n) && !daysIn(n).length) return { type: 'admin.player_remove', entities: { nameText: m[1] }, confidence: 0.8 };
    // walk-up: keep the name as typed
    const r = String(text || '').trim().match(/^\s*(?:please\s+)?(?:add|register|sign up|signup|sign in)\s+(?:a\s+)?(?:walk[- ]?(?:up|in)\s+|player\s+|golfer\s+|new player\s+)?(.+?)(?:\s+(?:to|on|for)\s+team\s+(\d{1,2}))?(?:\s+(?:for|to)\s+(?:today|todays? (?:game|list)))?(\s+as\s+(?:the\s+)?captain)?\s*[.!]?$/i);
    if (r && !/\b(game|games|tee|schedule|announcement|admin|captain of)\b/i.test(r[1]) && !daysIn(norm(r[1])).length) {
      const name = r[1].replace(/\s+(?:to|for)\s+today$/i, '').replace(/["“”]/g, '').trim();
      if (name && name.length <= 40) return { type: 'admin.player_add', entities: { name, team: r[2] ? Number(r[2]) : null, captain: !!r[3] }, confidence: /walk[- ]?(?:up|in)|new player/i.test(text) ? 0.97 : 0.9 };
    }
    return null;
  }
  function parseTeams(text) {
    const n = norm(text);
    if (/\b(admin|announcement)\b/.test(n)) return null;
    let m;
    if ((m = n.match(/^(?:please )?(?:make|set|name|pick|choose)\s+(?:the\s+)?captain\s+(?:of|for)\s+team\s+(\d{1,2}|one|two|three|four|five|six)\s+(?:to\s+|as\s+|is\s+)?(.+)$/)))
      return { type: 'admin.captain_set', entities: { team: teamNum(m[1]), nameText: m[2] }, confidence: 0.95 };
    if ((m = n.match(/^(?:please )?(?:make|set|name|pick)\s+(.+?)\s+(?:the\s+)?(?:team\s+)?captain(?:\s+(?:of|for|on)\s+team\s+(\d{1,2}|one|two|three|four|five|six))?(?:\s+today)?$/)))
      return { type: 'admin.captain_set', entities: { team: teamNum(m[2]), nameText: m[1] }, confidence: 0.95 };
    if ((m = n.match(/^(?:please )?(?:remove|clear|drop|no)\s+(?:the\s+)?captain\s+(?:from|of|for|on)\s+team\s+(\d{1,2}|one|two|three|four|five|six)$/)))
      return { type: 'admin.captain_clear', entities: { team: teamNum(m[1]) }, confidence: 0.95 };
    if ((m = n.match(/^(?:please )?(?:remove|demote|take)\s+(.+?)\s+(?:as|off as|from)\s+captain$/)))
      return { type: 'admin.captain_clear', entities: { nameText: m[1] }, confidence: 0.94 };
    if (!/\b(walk ?up|walk ?in|new player)\b/.test(n) && (m = n.match(/^(?:please )?(?:put|move|assign|place|switch|swap|add)\s+(.+?)\s+(?:on|to|onto|into|in|over to)\s+team\s+(\d{1,2}|one|two|three|four|five|six)$/)))
      return { type: 'admin.team_assign', entities: { nameText: m[1], team: teamNum(m[2]) }, confidence: 0.95 };
    if ((m = n.match(/^(?:please )?(?:take|remove|pull)\s+(.+?)\s+(?:off|from|out of)\s+(?:his |her |their )?(?:team(?:\s+\d{1,2})?)$/)))
      return { type: 'admin.team_assign', entities: { nameText: m[1], team: null }, confidence: 0.93 };
    if ((m = n.match(/^(?:please )?(?:set|use|make it|make|we have|play with|change to|go with|switch to)?\s*(?:the\s+)?(?:number of\s+)?(?:teams?\s+(?:to\s+)?)?(\d|two|three|four|five)\s+teams?(?:\s+today)?$/)) ||
        (m = n.match(/^(?:please )?(?:set\s+)?(?:the\s+)?(?:number of teams|team count)\s+(?:to\s+)?(\d|two|three|four|five)$/)))
      return { type: 'admin.team_count', entities: { count: teamNum(m[1]) }, confidence: 0.94 };
    if (/^(?:please )?(?:set |use |go back to |switch to )?(?:the\s+)?(?:auto|automatic) (?:team count|teams|number of teams)$/.test(n) || /^team count (?:auto|automatic)$/.test(n))
      return { type: 'admin.team_count', entities: { count: 'auto' }, confidence: 0.94 };
    if (/^(?:please )?(?:submit|lock|lock in|finalize|confirm)\s+(?:the\s+|all\s+)?(?:teams|rosters|team rosters|all rosters)(?:\s+now)?$/.test(n))
      return { type: 'admin.teams_submit', entities: {}, confidence: 0.94 };
    return null;
  }
  function parseGame(text) {
    const n = norm(text);
    if (/^(?:please )?(?:start|begin|kick off|tee off)\s+(?:the\s+)?(?:game|round|money game|todays game|play)(?:\s+now)?$/.test(n)) return { type: 'admin.game_start', entities: {}, confidence: 0.95 };
    if (/^(?:please )?(?:end|stop|finish|close)\s+(?:the\s+)?(?:game|money game|todays game)(?:\s+now)?$/.test(n)) return { type: 'admin.game_end', entities: {}, confidence: 0.95 };
    return null;
  }
  function parseHoleClear(text) {
    const n = norm(text);
    const m = n.match(/^(?:please )?(?:clear|delete|reset|wipe|erase|remove|undo)\s+(?:the\s+)?(?:scores?\s+(?:for|on)\s+)?(?:team\s+(\d{1,2})\s+)?(?:s\s+)?hole\s+(\d{1,2})(?:\s+(?:score|scores))?(?:\s+(?:for|on|from)\s+team\s+(\d{1,2}))?$/);
    if (!m) return null;
    return { type: 'admin.hole_clear', entities: { team: Number(m[1] || m[3]) || null, hole: Number(m[2]) }, confidence: 0.95 };
  }
  function parseAnnouncementAdmin(text) {
    const raw = String(text || '').trim();
    const n = norm(raw);
    if (/^(?:show|list|see|view)\s+(?:the\s+|all\s+)?(?:announcements|anouncements|current announcements)$/.test(n) || n === 'announcements')
      return { type: 'admin.announce_list', entities: {}, confidence: 0.94 };
    let m = raw.match(/^\s*(?:please\s+)?(?:edit|change|update|fix|reword)\s+(?:the\s+)?(.*?)\s*announcement\s*(?:to say|to read|to|say|message to|text to)?\s*[:\-–—]?\s+([\s\S]+)$/i) ||
            raw.match(/^\s*(?:please\s+)?(?:edit|change|update)\s+announcement\s+["“]?(.+?)["”]?\s*(?:to|:|\|)\s*([\s\S]+)$/i);
    if (m) {
      let body = m[2].trim(), notify = false;
      const nm = body.match(/\s*(?:\(|\s)(?:and\s+)?(?:notify|push|alert)(?:\s+(?:everyone|phones|all))?\)?\s*$/i);
      if (nm) { notify = true; body = body.slice(0, nm.index).trim(); }
      const split = body.match(/^(.{2,60}?)\s*\|\s*([\s\S]+)$/);
      return { type: 'admin.announce_edit', entities: { which: m[1].trim(), title: split ? split[1].trim() : null, message: split ? split[2].trim() : body, notify }, confidence: 0.95 };
    }
    m = n.match(/^(?:please )?(unpin|pin)\s+(?:the\s+)?(.*?)(?:\s*announcement)?$/);
    if (m) return { type: 'admin.announce_pin', entities: { pinned: m[1] === 'pin', which: m[2] }, confidence: 0.93 };
    m = n.match(/^(?:please )?(?:delete|remove|take down|cancel|drop|get rid of)\s+(?:the\s+)?(.*?)\s*announcement$/) ||
        n.match(/^(?:please )?(?:delete|remove|take down)\s+announcement\s+(.+)$/);
    if (m) return { type: 'admin.announce_delete', entities: { which: m[1] }, confidence: 0.95 };
    return null;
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
        const next = JSON.parse(JSON.stringify(cur));
        const rows = [];
        for (const k of days) {
          const b = cur.days[k] || { enabled: false, open: '06:00', start: '09:30' };
          const a = Object.assign({}, b, { enabled: e.enable !== false });
          if (e.open) a.open = e.open;
          if (e.start) a.start = e.start;
          if (a.enabled && mins(a.open) >= mins(a.start)) return { text: 'On ' + DAY_LABEL[k] + ', registration (' + time12(a.open) + ') has to open before the tee time (' + time12(a.start) + '). Try "' + DAY_LABEL[k] + ' 6:00 to ' + time12(a.start).replace(' AM', '').replace(' PM', '') + '".' };
          next.days[k] = a;
          const fmt = d => (d.enabled ? 'Registration ' + time12(d.open) + ' · Tee ' + time12(d.start) : 'No game');
          if (fmt(a) !== fmt(b)) rows.push({ label: DAY_LABEL[k], before: fmt(b), after: fmt(a) });
        }
        if (!rows.length) return { text: 'That is already the schedule. Nothing to change.' };
        next.cards = null;
        return T.confirmCard({
          title: 'Change the game schedule?', rows,
          text: 'Registration opens at the first time and closes at the tee time (Eastern). Saved with the Run the Game scheduler.',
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
  const api = { install, HELP_CHIPS, parsers: { parseSchedule, parseRegistration, parsePlayers, parseTeams, parseGame, parseHoleClear, parseAnnouncementAdmin }, timesIn, daysIn, time12, DAY_KEYS };
  root.MGCAdminCommands = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
