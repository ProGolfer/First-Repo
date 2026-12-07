/* Money Game Central — block database writes on preview / non-production hosts.
   Reads still work. Production hostname is unchanged. Never used to print keys. */
(function (root) {
  'use strict';
  const LIVE_HOST = 'golf-money-game-live.netlify.app';
  const WRITE_RPC = {
    save_weekly_schedule: true,
    register_for_today: true,
    create_my_profile: true,
    claim_legacy_profile: true,
    admin_approve_claim: true,
    admin_reject_claim: true,
    admin_unlink_profile: true,
    admin_relink_profile: true,
    admin_set_admin: true,
    admin_assign_captain: true,
    admin_save_announcement: true,
    admin_delete_announcement: true,
    admin_set_announcement_pinned: true,
    admin_set_registration_window: true,
    delete_push_subscription: true,
    clear_all_notifications: true,
    clear_notification: true
  };

  function hostname() {
    try { return String((root.location && root.location.hostname) || ''); } catch (_) { return ''; }
  }

  function isLiveHost(host) {
    return host === LIVE_HOST;
  }

  function writesBlocked(host) {
    host = host == null ? hostname() : host;
    if (!host || host === 'localhost' || host === '127.0.0.1') return false;
    return !isLiveHost(host);
  }

  function isWriteRpc(name) {
    const n = String(name || '');
    if (WRITE_RPC[n]) return true;
    if (/^(save|register|create|claim|delete|clear|process|notify)_/.test(n)) return true;
    if (/^admin_(set|save|delete|approve|reject|unlink|relink|assign)_/.test(n)) return true;
    return false;
  }

  function blockedResult() {
    const err = { message: 'This preview is read-only. Nothing was saved to the live league.', code: 'MGC_PREVIEW_READONLY' };
    const p = Promise.resolve({ data: null, error: err });
    const chain = {
      then: p.then.bind(p),
      catch: p.catch.bind(p),
      finally: p.finally.bind(p),
      select() { return chain; },
      eq() { return chain; },
      in() { return chain; },
      is() { return chain; },
      match() { return chain; },
      order() { return chain; },
      limit() { return chain; },
      single() { return chain; },
      maybeSingle() { return chain; }
    };
    return chain;
  }

  function flash(msg) {
    try {
      if (typeof root.showToast === 'function') root.showToast(msg, 'warn');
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
