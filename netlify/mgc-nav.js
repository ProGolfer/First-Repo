/* Money Game Central — app navigation (visual layer only).
   Adds a bottom tab bar on phones and a side rail on desktop. Every button calls the app's existing
   navigation functions (quickNavGo / toggleQuickNav); nothing here reads or writes data. */
(function (root) {
  'use strict';
  const doc = root.document;
  if (!doc || doc.getElementById('mgc-nav')) return;

  // view id -> nav key, so the current screen is highlighted
  const VIEW_KEY = {
    'view-home': 'home', 'view-game': 'myteam', 'view-player-scorecard': 'money', 'view-money-central': 'money',
    'view-leaderboard': 'money', 'view-season-center': 'season', 'view-profile': 'profile',
    'view-universal-player-profile': 'playersearch', 'view-player-search': 'playersearch', 'view-league-records': 'records',
    'view-hall-of-fame': 'hall', 'view-trophy-room': 'trophies', 'view-stats': 'stats',
    'view-admin': 'admin', 'view-admin-dashboard': 'admin'
  };
  const MAIN = [['home', '🏠', 'Home'], ['myteam', '⛳', 'My Team'], ['money', '🏆', 'Money Game'], ['season', '🏅', 'Season']];
  const EXTRA = [['League', [['profile', '👤', 'My Profile'], ['playersearch', '🔎', 'Player Search'], ['records', '📖', 'League Records'],
    ['hall', '🏛️', 'Hall of Fame'], ['trophies', '🏆', 'Trophy Room'], ['stats', '📊', 'Statistics']]],
    ['Club', [['notifications', '🔔', 'Notifications'], ['admin', '🔒', 'Admin']]]];

  const btn = ([key, icon, label]) =>
    `<button type="button" class="mgc-nav-btn" data-nav="${key}"><span class="mgc-nav-ic" aria-hidden="true">${icon}</span><span>${label}</span></button>`;

  function build() {
    const nav = doc.createElement('nav');
    nav.id = 'mgc-nav';
    nav.className = 'mgc-nav';
    nav.setAttribute('aria-label', 'Main');
    nav.innerHTML =
      '<div class="mgc-nav-brand"><div class="mgc-nav-logo">⛳</div><div><b>Cliffside</b><small>Money Game Central</small></div></div>' +
      '<div class="mgc-nav-label mgc-nav-extra">Saturday</div>' +
      MAIN.map(btn).join('') +
      `<button type="button" class="mgc-nav-btn mgc-nav-more" data-nav="menu"><span class="mgc-nav-ic" aria-hidden="true">☰</span><span>Menu</span></button>` +
      EXTRA.map(([title, items]) => `<div class="mgc-nav-extra"><div class="mgc-nav-label">${title}</div>${items.map(btn).join('')}</div>`).join('') +
      '<div class="mgc-nav-foot">Cliffside Golf Club · Saturday Money Game</div>';
    nav.addEventListener('click', ev => {
      const b = ev.target.closest('[data-nav]');
      if (!b) return;
      const key = b.getAttribute('data-nav');
      if (key === 'menu') { if (typeof root.toggleQuickNav === 'function') root.toggleQuickNav(); return; }
      if (typeof root.quickNavGo === 'function') root.quickNavGo(key);
      root.scrollTo({ top: 0, behavior: 'smooth' });
    });
    doc.body.appendChild(nav);
    return nav;
  }

  function sync(nav) {
    const shown = doc.querySelector('.container > .card:not(.hidden)');
    const key = shown ? VIEW_KEY[shown.id] : null;
    nav.querySelectorAll('.mgc-nav-btn').forEach(b => b.classList.toggle('active', !!key && b.getAttribute('data-nav') === key));
  }

  function start() {
    const nav = build();
    sync(nav);
    const container = doc.querySelector('.container');
    if (container && root.MutationObserver) {
      new root.MutationObserver(() => sync(nav)).observe(container, { subtree: true, attributes: true, attributeFilter: ['class'] });
    }
  }

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start); else start();
})(typeof window !== 'undefined' ? window : globalThis);
