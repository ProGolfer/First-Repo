/* Money Game Central — block database writes on preview / non-production hosts.
   Reads still work. Production hostname is unchanged. Never used to print keys. */
(function (root) {
  'use strict';
  const LIVE_HOST = 'golf-money-game-live.netlify.app';
  // Default deny: on a preview only these read-only server functions may run.
  // Anything else (saves, registers, approvals, marks-as-read, unregister, ...) is blocked.
  const READ_RPC = {
    _weekly_schedule: true,
    registration_status: true,
    current_golfer_id: true,
    my_claim_status: true,
    my_golfer_profile: true,
    is_league_owner: true,        // assistant (read-only)
    admin_recent_actions: true,   // assistant (read-only)
    admin_list_admins: true,      // assistant (read-only)
    check_profile_name: true,
    admin_list_profiles: true,
    admin_list_claim_requests: true,
    admin_captain_board: true,
    my_captain_today: true,
    my_notifications: true,
    my_push_status: true
  };

  function hostname() {
    try { return String((root.location && root.location.hostname) || ''); } catch (_) { return ''; }
  }

  function isLiveHost(host) {
    return host === LIVE_HOST;
  }

  function writesBlocked(host) {
    // Demo mode runs on an in-memory fake database (see mgc-demo.js): there is no real database to protect there.
    if (root.MGCDemo && root.MGCDemo.active) return false;
    host = host == null ? hostname() : host;
    if (!host || host === 'localhost' || host === '127.0.0.1') return false;
    return !isLiveHost(host);
  }

  function isWriteRpc(name) {
    return !READ_RPC[String(name || '')];
  }

  function blockedResult() {
    const err = { message: 'This preview is read-only. Nothing was saved to the live league.', code: 'MGC_PREVIEW_READONLY' };
    const p = Promise.resolve({ data: null, error: err });
    const chain = new Proxy({}, {
      get(_, prop) {
        if (prop === 'then') return p.then.bind(p);
        if (prop === 'catch') return p.catch.bind(p);
        if (prop === 'finally') return p.finally.bind(p);
        return function () { return chain; };
      }
    });
    return chain;
  }

  let lastFlash = 0;
  function flash(msg) {
    try {
      const now = Date.now();
      if (now - lastFlash < 3000) return;   // one notice at a time, not one per blocked call
      lastFlash = now;
      if (typeof root.showToast === 'function') root.showToast('Preview is read-only', 'Nothing was saved to the live league.');
      else if (typeof root.alert === 'function') root.alert(msg);
    } catch (_) {}
  }

  function showBanner() {
    const doc = root.document;
    if (!doc || !doc.body || doc.getElementById('mgc-preview-banner')) return;
    const el = doc.createElement('div');
    el.id = 'mgc-preview-banner';
    el.setAttribute('role', 'status');
    el.style.cssText = 'position:sticky;top:0;z-index:9999;background:#7c2d12;color:#fff7ed;font:700 13px/1.35 system-ui,sans-serif;padding:8px 12px;text-align:center;';
    el.textContent = 'Preview — you can open screens and test Back, but nothing you save, register, or score is written to the live league.';
    doc.body.insertBefore(el, doc.body.firstChild);
  }

  function protect(client) {
    if (!client || !writesBlocked()) return client;
    const origFrom = typeof client.from === 'function' ? client.from.bind(client) : null;
    const origRpc = typeof client.rpc === 'function' ? client.rpc.bind(client) : null;
    if (origFrom) {
      client.from = function (table) {
        const q = origFrom(table);
        ['insert', 'update', 'upsert', 'delete'].forEach(m => {
          q[m] = function () {
            flash('Preview is read-only. Nothing was saved to the live league.');
            return blockedResult();
          };
        });
        return q;
      };
    }
    if (origRpc) {
      client.rpc = function (name, args, opts) {
        if (isWriteRpc(name)) {
          flash('Preview is read-only. Nothing was saved to the live league.');
          return blockedResult();
        }
        return origRpc(name, args, opts);
      };
    }
    if (client.storage && typeof client.storage.from === 'function') {
      const origStorage = client.storage.from.bind(client.storage);
      client.storage.from = function (bucket) {
        const b = origStorage(bucket);
        ['upload', 'update', 'remove', 'move', 'copy', 'createSignedUploadUrl'].forEach(m => {
          b[m] = function () { flash('Preview is read-only. Nothing was saved to the live league.'); return blockedResult(); };
        });
        return b;
      };
    }
    if (client.functions && typeof client.functions.invoke === 'function') {
      client.functions.invoke = function () { flash('Preview is read-only. Nothing was saved to the live league.'); return blockedResult(); };
    }
    try { showBanner(); } catch (_) {}
    return client;
  }

  function start() {
    if (!writesBlocked()) return;
    if (root.supabaseClient) root.supabaseClient = protect(root.supabaseClient);
    if (root.document && root.document.body) showBanner();
    else if (root.document) root.document.addEventListener('DOMContentLoaded', showBanner);
  }

  const api = { LIVE_HOST, writesBlocked, isWriteRpc, protect, showBanner, start };
  root.MGCPreviewGuard = api;
  if (root.document && root.document.readyState === 'loading') {
    root.document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})(typeof window !== 'undefined' ? window : globalThis);
