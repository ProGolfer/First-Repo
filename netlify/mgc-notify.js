/* Money Game Central — Phase 5: notifications that clear, announcements linked to notifications, phone alerts.
   - Signed-in golfers: the bell list, read state and "Clear all" are saved on the server per golfer, so they stay
     cleared on every phone and computer. Golfers only see notifications meant for them; nothing older than 14 days.
   - Not signed in: the app's existing per-device bell keeps working (index.html), now with the same rules.
   - Announcements: admins publish through the server, which also posts a linked notification; tapping it opens it.
   - Phone alerts: "Turn on alerts" asks the phone for permission only after a tap, then saves this phone for the
     signed-in golfer. Sending happens in the send-push Edge Function (not deployed until Gabe approves).
   Nothing here touches scores, Best 3, payouts or leaderboards. */
(function (root) {
  'use strict';
  const doc = root.document;
  const SNOOZE_KEY = 'mgc_alerts_snooze_until';
  const state = {
    available: null,            // null = not checked yet, false = server functions not installed, true = ready
    unread: 0,
    push: { checked: false, subscribed: false, devices: 0, busy: false, message: '', resaved: false }
  };

  const client = () => root.supabaseClient;
  const accounts = () => root.MGCAccounts;
  const linked = () => !!(accounts() && accounts().isLinked && accounts().isLinked());
  const isAdmin = () => linked() && !!(accounts().isAdmin && accounts().isAdmin());
  const appStateRef = () => { try { return typeof appState !== 'undefined' ? appState : root.appState; } catch (_) { return root.appState; } };
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const el = id => (doc && doc.getElementById ? doc.getElementById(id) : null);
  function isMissingFunction(err) {
    const m = String((err && err.message) || '');
    return (err && err.code === 'PGRST202') || /Could not find the function|does not exist/i.test(m);
  }
  async function rpc(name, args) {
    const { data, error } = await client().rpc(name, args || {});
    if (error) throw error;
    return data;
  }
  const serverMode = () => state.available !== false && linked() && !!client();
  function friendly(err) {
    const m = String((err && err.message) || err || '');
    if (/not_admin/.test(m)) return 'Only admins can do that. Sign in with your admin golfer account.';
    if (/not_signed_in/.test(m)) return 'Sign in first.';
    if (/title_and_message_required/.test(m)) return 'Add a title and message first.';
    if (/expires_in_past/.test(m)) return 'Expiration must be in the future.';
    if (/not_found/.test(m)) return 'That item is no longer there.';
    if (/bad_subscription/.test(m)) return 'This phone gave an unexpected alert setup. Try again.';
    return 'Something went wrong. Please try again.';
  }

  // ---- bell (used by index.html when signed in) ----------------------------------------------------------------
  // Returns the server list (rows shaped like the notifications table, plus is_read), or null when the server
  // functions are not available / not signed in, so index.html falls back to its per-device list.
  async function fetchList() {
    if (!serverMode()) return null;
    try {
      const r = await rpc('my_notifications', { p_limit: 50 });
      state.available = true;
      state.unread = Number(r && r.unread) || 0;
      return (r && r.items) || [];
    } catch (err) {
      if (isMissingFunction(err)) { state.available = false; return null; }
      throw err;
    }
  }
  async function call(name, args) {
    if (!serverMode()) return false;
    try { await rpc(name, args); return true; }
    catch (err) { if (isMissingFunction(err)) state.available = false; else if (root.console) root.console.warn('MGCNotify ' + name, err && err.message); return false; }
  }
  const markRead = id => call('mark_notification_read', { p_id: Number(id) });
  const clearOne = id => call('clear_notification', { p_id: Number(id) });
  const markAllRead = () => call('mark_all_notifications_read');
  const clearAll = () => call('clear_all_notifications');

  // ---- announcements (admins) ----------------------------------------------------------------------------------
  // Returns true when the server handled it (and posted the linked notification), false to let the old path run.
  async function saveAnnouncement(payload, editId, notify) {
    if (!serverMode()) return false;
    const id = editId && !String(editId).startsWith('local-') ? Number(editId) : null;
    try {
      const out = await rpc('admin_save_announcement', {
        p_id: id, p_title: payload.title, p_message: payload.message, p_priority: payload.priority || 'normal',
        p_expires_at: payload.expires_at || null, p_notify: !!notify
      });
      state.available = true;
      return out || true;
    } catch (err) {
      if (isMissingFunction(err)) { state.available = false; return false; }
      throw new Error(friendly(err));
    }
  }
  async function setPinned(id, pinned) {
    if (!serverMode() || String(id).startsWith('local-')) return false;
    try { await rpc('admin_set_announcement_pinned', { p_id: Number(id), p_pinned: !!pinned }); return true; }
    catch (err) { if (isMissingFunction(err)) { state.available = false; return false; } throw new Error(friendly(err)); }
  }
  async function deleteAnnouncement(id) {
    if (!serverMode() || String(id).startsWith('local-')) return false;
    try { await rpc('admin_delete_announcement', { p_id: Number(id) }); return true; }
    catch (err) { if (isMissingFunction(err)) { state.available = false; return false; } throw new Error(friendly(err)); }
  }

  // Tapping an announcement notification (bell or phone alert) opens it in a sheet.
  function sheetHtml(a) {
    if (!a) {
      return '<div class="mgc-ann-sheet-card" role="dialog" aria-modal="true" aria-label="Announcement">' +
        '<div class="mgc-ann-kicker">📢 Announcement</div><h3>No longer posted</h3>' +
        '<p>This announcement was removed or has expired.</p>' +
        '<button type="button" class="btn btn-secondary" onclick="MGCNotify.closeAnnouncement()">Close</button></div>';
    }
    const when = a.created_at ? new Date(a.created_at).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
    const tag = a.priority === 'important' ? '<span class="mgc-ann-tag hot">🔥 Important</span>' : (a.pinned || a.priority === 'pinned') ? '<span class="mgc-ann-tag">📌 Pinned</span>' : '';
    return '<div class="mgc-ann-sheet-card" role="dialog" aria-modal="true" aria-label="Announcement">' +
      '<div class="mgc-ann-kicker">📢 Announcement ' + tag + '</div>' +
      '<h3>' + esc(a.title) + '</h3>' +
      '<p>' + esc(a.message).replace(/\n/g, '<br>') + '</p>' +
      (when ? '<div class="mgc-ann-when">Posted ' + esc(when) + '</div>' : '') +
      '<button type="button" class="btn btn-primary" onclick="MGCNotify.closeAnnouncement()">Got it</button></div>';
  }
  function openAnnouncement(id) {
    if (!doc || !doc.body) return null;
    const list = (appStateRef() && appStateRef().announcements) || [];
    const a = list.find(x => String(x.id) === String(id)) || null;
    let sheet = el('mgc-ann-sheet');
    if (!sheet) {
      sheet = doc.createElement('div'); sheet.id = 'mgc-ann-sheet'; sheet.className = 'mgc-ann-sheet';
      sheet.addEventListener('click', e => { if (e.target === sheet) closeAnnouncement(); });
      doc.body.appendChild(sheet);
    }
    sheet.innerHTML = sheetHtml(a);
    sheet.classList.add('open');
    return a;
  }
  function closeAnnouncement() { const s = el('mgc-ann-sheet'); if (s) s.classList.remove('open'); }

  // ---- phone alerts ----------------------------------------------------------------------------------------------
  const nav = () => root.navigator || {};
  const pushSupported = () => !!(nav().serviceWorker && 'PushManager' in root && 'Notification' in root);
  const isIOS = () => /iPad|iPhone|iPod/.test(nav().userAgent || '') || (nav().platform === 'MacIntel' && nav().maxTouchPoints > 1);
  const isStandalone = () => !!((root.matchMedia && root.matchMedia('(display-mode: standalone)').matches) || nav().standalone);
  const permission = () => ('Notification' in root ? root.Notification.permission : 'unsupported');
  const publicKey = () => root.MGC_PUSH_PUBLIC_KEY || '';
  function keyBytes(b64) {
    const pad = '='.repeat((4 - (b64.length % 4)) % 4);
    const raw = root.atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  async function registration() {
    if (!pushSupported()) return null;
    const existing = await nav().serviceWorker.getRegistration('/');
    if (existing) return existing;
    await nav().serviceWorker.register('/mgc-sw.js', { scope: '/' });
    return nav().serviceWorker.ready;
  }
  async function currentSubscription() {
    if (!pushSupported()) return null;
    const reg = await nav().serviceWorker.getRegistration('/');
    return reg ? reg.pushManager.getSubscription() : null;
  }
  async function saveSubscription(sub) {
    const j = sub.toJSON ? sub.toJSON() : sub;
    const out = await rpc('save_push_subscription', {
      p_endpoint: j.endpoint, p_p256dh: j.keys && j.keys.p256dh, p_auth: j.keys && j.keys.auth, p_user_agent: nav().userAgent || ''
    });
    state.push.devices = Number(out && out.devices) || 0;
  }
  async function refreshPush() {
    state.push.checked = false;
    if (!linked() || !client() || !publicKey()) { render(); return; }
    try {
      const s = await rpc('my_push_status');
      state.available = true;
      state.push.devices = Number(s && s.devices) || 0;
      const sub = await currentSubscription().catch(() => null);
      state.push.subscribed = !!sub && permission() === 'granted';
      // Keep this phone tied to whoever is signed in now (also refreshes "last seen").
      if (sub && state.push.subscribed && !state.push.resaved) { state.push.resaved = true; await saveSubscription(sub).catch(() => {}); }
      state.push.checked = true;
    } catch (err) {
      if (isMissingFunction(err)) state.available = false;
    }
    render();
  }
  // Must be called from a tap: phones only show the "Allow notifications?" prompt after a user gesture.
  async function enablePush() {
    if (state.push.busy) return false;
    state.push.busy = true; state.push.message = ''; render();
    try {
      if (!pushSupported()) throw new Error(isIOS() ? 'ios_home_screen' : 'unsupported');
      const perm = await root.Notification.requestPermission();
      if (perm !== 'granted') { state.push.message = perm === 'denied' ? 'Alerts are blocked. You can allow them in this site’s settings.' : 'No problem — tap Turn on alerts any time.'; return false; }
      const reg = await registration();
      let sub = await reg.pushManager.getSubscription();
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey()) });
      await saveSubscription(sub);
      state.push.subscribed = true; state.push.resaved = true;
      state.push.message = 'Alerts are on for this phone.';
      try { await reg.showNotification('Alerts are on ✅', { body: 'You’ll get league announcements here.', icon: '/icon-192.png', tag: 'mgc-welcome' }); } catch (_) {}
      return true;
    } catch (err) {
      const m = String((err && err.message) || '');
      state.push.message = m === 'ios_home_screen' ? 'On iPhone, add the app to your Home Screen first (see steps above).'
        : m === 'unsupported' ? 'This browser can’t show alerts. Try Chrome on Android, or the Home Screen app on iPhone.'
        : friendly(err);
      return false;
    } finally { state.push.busy = false; render(); }
  }
  async function disablePush() {
    if (state.push.busy) return false;
    state.push.busy = true; render();
    try {
      const sub = await currentSubscription();
      if (sub) { const endpoint = sub.endpoint; await sub.unsubscribe().catch(() => {}); await rpc('delete_push_subscription', { p_endpoint: endpoint }).catch(() => {}); }
      state.push.subscribed = false; state.push.message = 'Alerts are off for this phone.';
      return true;
    } finally { state.push.busy = false; render(); }
  }
  function snooze(days) {
    try { root.localStorage.setItem(SNOOZE_KEY, String(Date.now() + (days || 7) * 86400e3)); } catch (_) {}
    render();
  }
  const snoozed = () => { try { return Number(root.localStorage.getItem(SNOOZE_KEY) || 0) > Date.now(); } catch (_) { return false; } };

  // Which "Turn on alerts" card to show (or none).
  function cardState() {
    if (!publicKey() || state.available === false) return 'hidden';
    if (!linked()) return pushSupported() || isIOS() ? 'signin' : 'hidden';
    if (!state.push.checked) return 'hidden';
    if (state.push.subscribed) return state.push.message ? 'on' : 'hidden';
    if (isIOS() && !isStandalone()) return snoozed() ? 'hidden' : 'ios';
    if (!pushSupported()) return 'hidden';
    if (permission() === 'denied') return snoozed() ? 'hidden' : 'blocked';
    return snoozed() && !state.push.message ? 'hidden' : 'offer';
  }
  function cardHtml(kind) {
    const msg = state.push.message ? '<div class="mgc-alerts-msg" role="status">' + esc(state.push.message) + '</div>' : '';
    const head = (title, sub) => '<div class="mgc-alerts-top"><div class="mgc-alerts-icon" aria-hidden="true">🔔</div><div>' +
      '<div class="mgc-alerts-kicker">Phone alerts</div><div class="mgc-alerts-title">' + title + '</div>' +
      '<div class="mgc-alerts-sub">' + sub + '</div></div></div>';
    const later = '<button type="button" class="mgc-alerts-later" onclick="MGCNotify.snooze(7)">Not now</button>';
    if (kind === 'signin') return '<div class="mgc-alerts">' + head('Get alerts on this phone', 'Sign in so announcements reach you on every device.') +
      '<div class="mgc-alerts-actions"><button type="button" class="mgc-alerts-btn" onclick="MGCAccounts.open()">Sign in</button></div></div>';
    if (kind === 'ios') return '<div class="mgc-alerts">' + head('Alerts on iPhone', 'Apple only allows alerts from the Home Screen app (iOS 16.4 or newer).') +
      '<ol class="mgc-alerts-steps"><li>Tap <b>Share</b> <span aria-hidden="true">⬆️</span> in Safari</li><li>Tap <b>Add to Home Screen</b></li>' +
      '<li>Open <b>Money Game</b> from your Home Screen and tap <b>Turn on alerts</b></li></ol>' +
      '<div class="mgc-alerts-actions">' + later + '</div>' + msg + '</div>';
    if (kind === 'blocked') return '<div class="mgc-alerts">' + head('Alerts are blocked', 'This phone said no earlier. To allow them: browser menu → Settings → Site settings → Notifications → allow this site.') +
      '<div class="mgc-alerts-actions">' + later + '</div></div>';
    if (kind === 'on') return '<div class="mgc-alerts on">' + head('Alerts are on ✅', 'You’ll get announcements on this phone, even when the app is closed.') + '</div>';
    return '<div class="mgc-alerts">' + head('Turn on alerts', 'Get announcements, "you\'re captain" and a buzz when it\'s your turn to pick' + (isAdmin() ? ', plus new registrations,' : '') + ' on this phone, even when the app is closed.') +
      '<div class="mgc-alerts-actions"><button type="button" class="mgc-alerts-btn" onclick="MGCNotify.enablePush()"' + (state.push.busy ? ' disabled' : '') + '>' +
      (state.push.busy ? 'Turning on…' : 'Turn on alerts') + '</button>' + later + '</div>' + msg + '</div>';
  }
  function pushRowHtml() {
    if (!publicKey() || state.available === false || !linked() || !state.push.checked) return '';
    if (state.push.subscribed) return '<div class="mgc-push-row"><span>📱 Alerts on this phone: <b>On</b></span><button type="button" onclick="MGCNotify.disablePush()">Turn off</button></div>';
    if (!pushSupported()) return '';
    return '<div class="mgc-push-row"><span>📱 Alerts on this phone: <b>Off</b></span><button type="button" onclick="MGCNotify.enablePush()">Turn on</button></div>';
  }
  function render() {
    const card = el('mgc-alerts-card');
    if (card) card.innerHTML = (k => (k === 'hidden' ? '' : cardHtml(k)))(cardState());
    const row = el('mgc-push-row');
    if (row) row.innerHTML = pushRowHtml();
  }

  // ---- deep links from phone alerts: /?announcement=ID&notification=ID ----------------------------------------
  async function handleLink(href) {
    let u; try { u = new URL(href, root.location.origin); } catch (_) { return; }
    const aid = u.searchParams.get('announcement'); const nid = u.searchParams.get('notification');
    const open = u.searchParams.get('open');
    if (!aid && !nid) return;
    if (nid) await markRead(nid);
    if (open === 'draft') {
      for (let i = 0; i < 20 && !((appStateRef() || {}).players || []).length; i++) await new Promise(r => setTimeout(r, 250));
      openDraft();
    } else if (open === 'scorecard' && g('showView')) {
      g('showView')('view-game');
    } else if (aid) {
      for (let i = 0; i < 20 && !((appStateRef() || {}).announcements || []).length; i++) await new Promise(r => setTimeout(r, 250));
      openAnnouncement(aid);
    } else if (typeof root.toggleNotificationCenter === 'function') root.toggleNotificationCenter(true);
    try { root.history.replaceState(null, '', u.pathname); } catch (_) {}
  }

  // ---- targeted alerts: "your turn to pick" (Phase 5c) -----------------------------------------------------------
  // How turn detection works: the draft order is built in the browser (buildSharedDraftOrder) and the pick number is
  // simply how many non-captain players are already on a team. Every time the app reloads shared data (realtime or the
  // 15-second sync) we look at who is on the clock. (1) If it's THIS device's captain, show a banner + vibrate + beep,
  // once per pick. (2) A signed-in captain/admin device tells the server once per pick (notify_draft_turn); the server
  // re-counts the picks, keeps one alert per pick number per day and sends it only to that captain (bell + phone).
  const DRAFT_VIBRATE = [300, 120, 300, 120, 700];
  const turn = { shownKey: null, sentKeys: {}, serverOff: false, hidden: false };
  const g = name => (typeof root[name] === 'function' ? root[name] : null);

  function draftSnapshot() {
    try {
      const slotFn = g('getCurrentDraftSlot'), pickedFn = g('getDraftPickedPlayers');
      if (!slotFn || !pickedFn) return null;
      const st = appStateRef() || {};
      if (st.teamsSubmitted) return null;
      const slot = slotFn();
      if (!slot) return null;
      const pickIndex = pickedFn().length;
      const today = g('getTodayKey') ? g('getTodayKey')() : new Date().toISOString().slice(0, 10);
      return { teamId: String(slot.teamId), pickIndex, round: slot.round, today };
    } catch (_) { return null; }
  }

  // The team this device captains today (captain QR scanned, or my own player row is a captain), else null.
  // Admin "override" does not count: that is not anyone's turn.
  function myCaptainTeam() {
    try {
      const team = g('getCaptainDraftTeam') && g('getCaptainDraftTeam')();
      if (!team) return null;
      if (g('getCaptainAccessTeam') && g('getCaptainAccessTeam')()) return team;
      const me = (g('getCaptainAccessPlayer') && g('getCaptainAccessPlayer')()) || (g('getMyPlayer') && g('getMyPlayer')());
      if (!me) return null;
      return ((g('isCaptainPlayer') && g('isCaptainPlayer')(me)) || String(team.captain_id || '') === String(me.id)) ? team : null;
    } catch (_) { return null; }
  }
  function isMyTurn(snap) { const t = myCaptainTeam(); return !!(snap && t && String(t.id) === snap.teamId); }

  function beep() {
    try {
      const AC = root.AudioContext || root.webkitAudioContext; if (!AC) return;
      const ctx = turn.audio || (turn.audio = new AC());
      if (ctx.state === 'suspended' && ctx.resume) ctx.resume();
      [0, 0.22].forEach((t, i) => {
        const o = ctx.createOscillator(), v = ctx.createGain();
        o.type = 'sine'; o.frequency.value = i ? 988 : 784;
        v.gain.setValueAtTime(0.0001, ctx.currentTime + t);
        v.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + t + 0.02);
        v.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t + 0.2);
        o.connect(v); v.connect(ctx.destination); o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.22);
      });
    } catch (_) {}
  }

  function turnBannerHtml(snap) {
    let teamName = 'your team';
    try { teamName = (g('getTeamName') && g('getTeamName')(snap.teamId)) || teamName; } catch (_) {}
    return `<div class="mgc-turn" role="alert" aria-live="assertive">
      <div class="mgc-turn-icon">⏰</div>
      <div class="mgc-turn-text"><div class="mgc-turn-kicker">You're on the clock</div>
        <div class="mgc-turn-title">Your turn to pick!</div>
        <div class="mgc-turn-sub">${esc(teamName)} · pick #${snap.pickIndex + 1}</div></div>
      <button type="button" class="mgc-turn-go" onclick="MGCNotify.openDraft()">Pick now →</button>
      <button type="button" class="mgc-turn-x" aria-label="Hide" onclick="MGCNotify.hideTurnBanner()">✕</button>
    </div>`;
  }

  function showTurnBanner(snap, alertNow) {
    if (!doc || !doc.body) return;
    let host = el('mgc-turn-host');
    if (!host) { host = doc.createElement('div'); host.id = 'mgc-turn-host'; doc.body.appendChild(host); }
    host.innerHTML = turnBannerHtml(snap);
    host.className = 'show';
    // Phone: push the page down by the banner's height so it never covers the page header.
    try {
      doc.body.classList.add('mgc-turn-on');
      const h = host.firstElementChild && host.firstElementChild.getBoundingClientRect ? host.firstElementChild.getBoundingClientRect().height : 0;
      if (h && doc.documentElement && doc.documentElement.style) doc.documentElement.style.setProperty('--mgc-turn-h', Math.ceil(h + 16) + 'px');
    } catch (_) {}
    if (alertNow) {
      try { if (nav() && typeof nav().vibrate === 'function') nav().vibrate(DRAFT_VIBRATE); } catch (_) {}
      beep();
    }
  }
  function hideTurnBanner() { const host = el('mgc-turn-host'); if (host) { host.className = ''; host.innerHTML = ''; } try { doc.body.classList.remove('mgc-turn-on'); } catch (_) {} turn.hidden = true; }
  function openDraft() {
    hideTurnBanner();
    try { if (typeof root.toggleNotificationCenter === 'function') root.toggleNotificationCenter(false); } catch (_) {}
    // Team picks still need today's captain QR (or admin override) on this device, exactly as before.
    if (g('canAccessCaptainPage') && !g('canAccessCaptainPage')()) {
      if (g('showView')) g('showView')('view-home');
      if (g('showToast')) g('showToast')('⏰ Team picks', 'Scan today\'s captain QR from the admin to open team picks on this phone.');
      return;
    }
    if (g('showCaptainTeamsPage')) g('showCaptainTeamsPage')(); else if (g('showView')) g('showView')('view-captain-teams');
  }

  async function tellServer(snap) {
    if (turn.serverOff || !serverMode()) return null;
    const key = snap.today + ':' + snap.pickIndex;
    if (turn.sentKeys[key]) return turn.sentKeys[key];
    turn.sentKeys[key] = 'pending';
    try {
      const r = await rpc('notify_draft_turn', { p_team_id: Number(snap.teamId), p_pick_index: snap.pickIndex });
      turn.sentKeys[key] = (r && r.reason) || 'done';
    } catch (err) {
      if (isMissingFunction(err)) turn.serverOff = true;                       // DB change not applied yet: in-app only
      turn.sentKeys[key] = /not_allowed/.test(String(err && err.message)) ? 'not_allowed' : 'error';
      if (turn.sentKeys[key] === 'error') delete turn.sentKeys[key];           // retry on the next sync
    }
    return turn.sentKeys[key];
  }

  // Called by index.html after every shared-data refresh. Never throws, never changes the draft.
  async function checkDraftTurn() {
    const snap = draftSnapshot();
    const host = el('mgc-turn-host');
    if (!snap) { if (host && host.className) hideTurnBanner(); turn.shownKey = null; return { state: 'idle' }; }
    const mine = isMyTurn(snap);
    const key = snap.today + ':' + snap.pickIndex + ':' + snap.teamId;
    if (mine) {
      if (turn.shownKey !== key) { turn.shownKey = key; turn.hidden = false; showTurnBanner(snap, true); }
      else if (!turn.hidden && !(host && host.className)) showTurnBanner(snap, false);
    } else if (host && host.className) { hideTurnBanner(); turn.hidden = false; }
    // Only a captain or admin device may announce the turn on the server (the server checks this too).
    const mayTell = isAdmin() || !!myCaptainTeam();
    const server = mayTell ? await tellServer(snap) : null;
    return { state: mine ? 'my_turn' : 'waiting', key, server };
  }

  const CSS = `
  .mgc-alerts{position:relative;margin:0 0 14px;padding:16px;border-radius:20px;border:1px solid rgba(233,196,106,.32);
    background:radial-gradient(420px 180px at 100% 0%,rgba(233,196,106,.14),transparent 60%),linear-gradient(180deg,rgba(13,29,22,.94),rgba(6,15,11,.97));}
  .mgc-alerts.on{border-color:rgba(74,222,128,.4)}
  .mgc-alerts-top{display:flex;gap:12px;align-items:flex-start}
  .mgc-alerts-icon{flex:none;width:44px;height:44px;border-radius:14px;display:grid;place-items:center;font-size:22px;
    background:linear-gradient(135deg,#f6d98b,#b8892f);box-shadow:0 8px 22px -8px rgba(233,196,106,.6)}
  .mgc-alerts-kicker{font:700 10.5px/1 Inter,system-ui,sans-serif;letter-spacing:.18em;text-transform:uppercase;color:#e9c46a;margin-bottom:5px}
  .mgc-alerts-title{font:800 22px/1.05 'Barlow Condensed',system-ui,sans-serif;letter-spacing:.02em;color:#fff;text-transform:uppercase}
  .mgc-alerts-sub{color:#b7c6bc;font-size:13.5px;line-height:1.4;margin-top:4px}
  .mgc-alerts-steps{margin:12px 0 0 18px;padding:0;color:#dfe8e2;font-size:13.5px;line-height:1.6}
  .mgc-alerts-actions{display:flex;gap:10px;align-items:center;margin-top:14px;flex-wrap:wrap}
  .mgc-alerts-btn{appearance:none;border:0;border-radius:13px;padding:12px 18px;font:800 15px/1 Inter,system-ui,sans-serif;cursor:pointer;
    color:#1a1205;background:linear-gradient(135deg,#f6d98b,#e9c46a 45%,#b8892f);box-shadow:0 10px 24px -10px rgba(233,196,106,.7)}
  .mgc-alerts-btn[disabled]{opacity:.6}
  .mgc-alerts-later{appearance:none;background:none;border:0;color:#93a69b;font:600 13px Inter,system-ui,sans-serif;cursor:pointer;padding:8px}
  .mgc-alerts-msg{margin-top:10px;color:#cfe9d6;font-size:13px}
  .mgc-push-row{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-top:12px;padding:10px 12px;border-radius:12px;
    background:rgba(2,8,5,.55);border:1px solid rgba(255,255,255,.07);font-size:13px;color:#cfd9d3}
  .mgc-push-row button{appearance:none;border:1px solid rgba(233,196,106,.4);background:rgba(233,196,106,.1);color:#f6d98b;border-radius:10px;padding:7px 12px;font-weight:700;cursor:pointer}
  .notification-item .mgc-open-link{display:inline-block;margin-top:6px;color:#e9c46a;font-weight:700;font-size:12.5px}
  .mgc-ann-sheet{position:fixed;inset:0;z-index:10050;display:none;align-items:flex-end;justify-content:center;background:rgba(0,0,0,.55);backdrop-filter:blur(4px)}
  .mgc-ann-sheet.open{display:flex}
  .mgc-ann-sheet-card{width:min(560px,100%);margin:0;padding:22px 20px calc(20px + env(safe-area-inset-bottom));border-radius:22px 22px 0 0;
    background:linear-gradient(180deg,#0f2419,#06110b);border:1px solid rgba(233,196,106,.3);box-shadow:0 -20px 60px rgba(0,0,0,.6)}
  .mgc-ann-sheet-card h3{font:800 30px/1 'Barlow Condensed',system-ui,sans-serif;color:#fff;margin:6px 0 10px;text-transform:uppercase}
  .mgc-ann-sheet-card p{color:#dfe8e2;font-size:16px;line-height:1.5;margin:0 0 12px}
  .mgc-ann-kicker{font:700 11px/1 Inter,system-ui,sans-serif;letter-spacing:.16em;text-transform:uppercase;color:#e9c46a;display:flex;gap:8px;align-items:center}
  .mgc-ann-tag{letter-spacing:.04em;text-transform:none;background:rgba(233,196,106,.12);border:1px solid rgba(233,196,106,.35);border-radius:999px;padding:3px 8px;color:#f6d98b}
  .mgc-ann-tag.hot{background:rgba(248,113,113,.12);border-color:rgba(248,113,113,.4);color:#fecaca}
  .mgc-ann-when{color:#93a69b;font-size:12.5px;margin-bottom:14px}
  @media (min-width:761px){.mgc-ann-sheet{align-items:center}.mgc-ann-sheet-card{border-radius:22px}}
  #mgc-turn-host{position:fixed;left:0;right:0;top:calc(env(safe-area-inset-top,0px) + 10px);z-index:9999;display:none;padding:0 12px;pointer-events:none}
  #mgc-turn-host.show{display:block}
  @media (max-width:899px){body.mgc-turn-on{padding-top:var(--mgc-turn-h,112px)!important;transition:padding-top .25s ease}}
  @media (min-width:900px){#mgc-turn-host{left:auto;right:24px;top:16px;width:min(540px,calc(100vw - 320px));padding:0}}
  .mgc-turn{pointer-events:auto;max-width:560px;margin:0 auto;display:grid;grid-template-columns:auto 1fr auto auto;gap:10px;align-items:center;
    padding:14px 12px 14px 14px;border-radius:20px;border:2px solid #f6d98b;color:#fff;
    background:linear-gradient(135deg,#7a5a12,#b8892f 55%,#e9c46a);box-shadow:0 18px 40px -12px rgba(233,196,106,.75);
    animation:mgcTurnIn .35s ease-out, mgcTurnPulse 1.1s ease-in-out .35s 4}
  .mgc-turn-icon{width:46px;height:46px;border-radius:14px;display:grid;place-items:center;font-size:26px;background:rgba(6,19,13,.35);animation:mgcTurnShake .5s ease-in-out .3s 3}
  .mgc-turn-kicker{font:800 10.5px/1 Inter,system-ui,sans-serif;letter-spacing:.18em;text-transform:uppercase;color:#1b1406;opacity:.85}
  .mgc-turn-title{font:900 25px/1 'Barlow Condensed',system-ui,sans-serif;letter-spacing:.02em;text-transform:uppercase;color:#0b0f0c;margin-top:3px}
  .mgc-turn-sub{font-size:13px;color:#22180a;font-weight:700;margin-top:3px}
  .mgc-turn-go{border:0;border-radius:14px;padding:11px 13px;font:800 14px/1 Inter,system-ui,sans-serif;background:#06130d;color:#f6d98b;cursor:pointer;white-space:nowrap}
  .mgc-turn-x{border:0;background:transparent;color:#1b1406;font-size:16px;cursor:pointer;padding:6px}
  @keyframes mgcTurnIn{from{transform:translateY(-30px);opacity:0}to{transform:none;opacity:1}}
  @keyframes mgcTurnPulse{0%,100%{box-shadow:0 18px 40px -12px rgba(233,196,106,.75)}50%{box-shadow:0 0 0 6px rgba(246,217,139,.45),0 18px 50px -8px rgba(233,196,106,.95)}}
  @keyframes mgcTurnShake{0%,100%{transform:rotate(0)}25%{transform:rotate(-14deg)}75%{transform:rotate(14deg)}}
  .mgc-for-me{display:inline-block;margin:0 0 4px;font:800 10px/1 Inter,system-ui,sans-serif;letter-spacing:.14em;text-transform:uppercase;
    color:#0b0f0c;background:#e9c46a;border-radius:999px;padding:4px 7px}`;

  function init() {
    if (doc && doc.head && !el('mgc-notify-css')) {
      const s = doc.createElement('style'); s.id = 'mgc-notify-css'; s.textContent = CSS; doc.head.appendChild(s);
    }
    try {
      if (pushSupported()) {
        nav().serviceWorker.addEventListener('message', e => { if (e.data && e.data.type === 'mgc-open') handleLink(e.data.url); });
        if (permission() === 'granted') nav().serviceWorker.register('/mgc-sw.js', { scope: '/' }).catch(() => {});
      }
    } catch (_) {}
    render();
    if (root.location && /[?&](announcement|notification)=/.test(root.location.search || '')) {
      setTimeout(() => handleLink(root.location.href), 800);
    }
  }

  const api = {
    state: () => state, fetchList, markRead, clearOne, markAllRead, clearAll, serverMode,
    saveAnnouncement, setPinned, deleteAnnouncement, openAnnouncement, closeAnnouncement,
    refresh: refreshPush, render, enablePush, disablePush, snooze, handleLink,
    checkDraftTurn, openDraft, hideTurnBanner, DRAFT_VIBRATE,
    _html: { card: cardHtml, cardState, pushRow: pushRowHtml, sheet: sheetHtml, turnBanner: turnBannerHtml }, _turn: turn
  };
  root.MGCNotify = api;
  if (typeof root.addEventListener === 'function') {
    if (doc && doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init); else init();
  }
})(typeof window !== 'undefined' ? window : globalThis);
