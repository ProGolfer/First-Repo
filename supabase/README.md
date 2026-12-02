# Supabase — Money Game Central

**Applied to the live project:** `add_players_auth_user_id` (2026-11-11), the four Phase 2 files (2026-11-18), and Phase 3
`20261127120000_phase3_register_today.sql` (2026-11-27 ~8:49 AM ET, live version 20261127134947, with Gabe's OK, after a verified backup),
and Phase 4 `20261127140000_phase4_admins_captains.sql` (2026-11-30 ~11:22 AM PT, live version 20261130192250, with Gabe's OK, after a verified backup; owner = Gabe).
Anything added later is NOT applied until Gabe says so.
Apply in filename order, one at a time, only with Gabe's OK.

| File | What it does | Touches existing data? |
|---|---|---|
| `20261111174043_add_players_auth_user_id.sql` | ALREADY APPLIED (2026-11-11). Kept so the repo matches the database. | no |
| `20261118120000_phase2_golfer_accounts.sql` | New tables `golfer_accounts` (sign-in ↔ golfer link, admin flag) and `profile_claim_log`; both RLS-locked. A guard that stops a golfer with rounds or a sign-in link from being deleted. | no |
| `20261118120100_phase2_player_profiles_fk.sql` | `player_profiles.player_id` now points at the permanent `league_players` instead of the nightly `players` table. Table has 0 rows. | no |
| `20261118120200_phase2_profile_functions.sql` | Sign-in-only functions: `my_golfer_profile`, `check_profile_name`, `create_my_profile`, `claim_legacy_profile`, `admin_list_profiles`, `admin_unlink_profile`, `admin_relink_profile` (+ helpers). | no |
| `20261118184500_phase2_suggest_similar_names.sql` | APPLIED. "Did you mean …?" look-alike name check. | no |
| `20261127120000_phase3_register_today.sql` | APPLIED 2026-11-27. New tables `registration_windows` (open/lock time per golf date, default 6:00–9:30 ET) and `registration_log`; both RLS-locked. Sign-in-only functions `registration_status`, `register_for_today`, `unregister_for_today`, admin-only `admin_set_registration_window`. Adds the signed-in golfer to `players` as `approved` (no team); old-form golfers stay `pending`. When an admin changes today's times it also writes them into `settings` (key `app`) so the old screens match. | adds rows only when golfers register; never edits scores or history |
| `20261127140000_phase4_admins_captains.sql` | APPLIED 2026-11-30. New tables `league_owners` (filled with whoever is admin at install = Gabe; owner can never lose admin or be unlinked), `daily_captains` (captain per golf date + team, kept forever), `admin_audit_log`; all RLS-locked. Safety trigger on `golfer_accounts` (owner + last admin protected on every path). Trigger on `teams.captain_id` records every captain change, never blocks it. Functions `admin_set_admin`, `admin_captain_board`, `admin_assign_captain`, `my_captain_today`. | no existing rows edited |

`seed/admin-gabe-after-claim.sql` is NOT a migration. Run it by hand once, after Gabe has signed in and linked "Gabe".

`checks/legacy-mapping-check.sql` is read-only. Run it before and after applying; every number and hash must match.

## Undo (only if ever needed; removes new objects only, never league data)
```sql
-- Phase 4
drop trigger if exists teams_record_captain_trg on public.teams;
drop trigger if exists golfer_accounts_protect_admins_trg on public.golfer_accounts;
drop function if exists public.my_captain_today(), public.admin_assign_captain(integer, uuid), public.admin_captain_board(),
  public.admin_set_admin(uuid, boolean), public.teams_record_captain(), public.golfer_accounts_protect_admins();
drop table if exists public.admin_audit_log, public.daily_captains, public.league_owners;
-- Phase 3
drop function if exists public.admin_set_registration_window(time, time, boolean, date), public.unregister_for_today(),
  public.register_for_today(), public.registration_status(), public._todays_player_row(uuid, uuid),
  public._registration_state(date), public._registration_window(date), public.mgc_golf_date(), public._mgc_now();
drop table if exists public.registration_log, public.registration_windows;
-- Phase 2
drop function if exists public.admin_relink_profile(uuid, text), public.admin_unlink_profile(uuid), public.admin_list_profiles(),
  public.claim_legacy_profile(text), public.create_my_profile(text), public.check_profile_name(text), public.my_golfer_profile(),
  public._profile_json(uuid), public._require_signed_in(), public.is_golfer_admin(), public.current_golfer_id(), public.norm_golfer_name(text);
drop trigger if exists league_players_protect_history_row on public.league_players;
drop trigger if exists league_players_protect_history_truncate on public.league_players;
drop function if exists public.league_players_protect_history();
drop table if exists public.profile_claim_log, public.golfer_accounts;
-- (M7 can stay; it only fixes a wrong foreign key on an empty table.)
```

## Auth settings the magic link needs (Dashboard → Authentication) — not changed by any file here
See the Phase 2 report: Site URL, Redirect URLs, email provider/SMTP, email template.

## Tests
`cd tests && npm install && npm test` — PGlite (Postgres in Node) with fake golfers only. 122 tests as of Phase 5.

## Phase 5 — notifications, announcements, phone alerts
Status: step 1 APPLIED live 2026-11-30 ~5:18 PM ET as migration 20261130221833 (backup
/workspace/mgc-private/backups/2026-11-30T171812-0500). Steps 2–5 still waiting for Gabe's OK.
Files:
- `migrations/20261130160000_phase5_notifications_push.sql` — additive: tables `announcements` (everyone reads, admins write via
  functions), `notification_reads`, `notification_state`, `push_subscriptions` (RLS on, no policies); nullable
  `notifications.announcement_id`; functions `my_notifications`, `mark_notification_read`, `clear_notification`,
  `mark_all_notifications_read`, `clear_all_notifications`, `admin_save_announcement`, `admin_set_announcement_pinned`,
  `admin_delete_announcement`, `save_push_subscription`, `delete_push_subscription`, `my_push_status`, and (service role only)
  `push_targets`, `push_report`. Undo SQL is at the bottom of the file. No existing notification row is changed or deleted.
- `migrations/20261130160100_phase5b_push_trigger.sql` — AFTER INSERT trigger on notifications that calls the Edge Function
  through pg_net. Apply only after the function is deployed and its secrets are set.
- `functions/send-push/` — Edge Function (index.ts + core.mjs). Deploy with `--no-verify-jwt`; it checks `x-mgc-push-secret`.

Go-live order (each step needs Gabe's OK):
1. ~~Backup, then apply the Phase 5 migration (live DB change).~~ Done 2026-11-30.
2. `supabase secrets set VAPID_PUBLIC_KEY VAPID_PRIVATE_KEY VAPID_SUBJECT PUSH_WEBHOOK_SECRET` (values in
   /workspace/mgc-private/push/vapid-keys.json on the box — never commit or print them). VAPID_SUBJECT = mailto:Shaft7727@yahoo.com (Gabe's choice).
3. `supabase functions deploy send-push --no-verify-jwt`.
4. Enable pg_net; add Vault secrets `mgc_push_function_url` and `mgc_push_webhook_secret`; apply phase5b.
5. Deploy the site (netlify/mgc-push-config.js holds the matching PUBLIC key).

## Phase 5c — targeted ("just for you") notifications (NOT APPLIED — waiting for Gabe's OK)
File: `migrations/20261130173000_phase5c_targeted_notifications.sql` (needs the Phase 5 file, which is live).
- New nullable `notifications.target_league_player_id`; target `'player'` = only that golfer (bell + phone).
- 👑 captain: trigger on `daily_captains` (any screen that sets a captain). One alert per golfer/team/day. Never blocks.
- ⏰ draft_turn: `notify_draft_turn(team_id, pick_index)` called by signed-in captain/admin devices. Server re-counts picks,
  one alert per pick per day, skips when the same captain picks twice in a row. Phone alert buzzes + stays on screen
  (Android Chrome); TTL 10 min.
- 📝 scorekeeper: `_notify_scorekeeper(...)` hook only — no scorekeeper field exists yet; the scorekeeping phase calls it.
- New private table `notification_dedupe` (RLS on, no grants). Replaces `my_notifications`, `_my_visible_notification`,
  `push_targets` (same signatures). Undo SQL at the bottom of the file.
- In-app "Your turn to pick!" banner + vibration + beep works without this migration (browser only).

## players.picked_at (APPLIED live 2026-11-30 ~6:38 PM ET as 20261130233851; backup /workspace/mgc-private/backups/2026-11-30T183845-0500)
File `migrations/20261130183000_players_picked_at.sql`: nullable `players.picked_at` + BEFORE trigger (team null→team sets it,
team→null clears it, otherwise kept; errors swallowed so player writes are never blocked). Used only by "Picks so far".

## Claim auto-link (NOT APPLIED — waiting for Gabe's OK)
File: `migrations/20261202120000_claim_autolink.sql` (skipped by the default test runner; `tests/claim-autolink.db.test.cjs` applies it on purpose).
Gabe said waiting for approval is no longer needed because each device is tagged (email sign-in). Today, `claim_legacy_profile`
still creates a pending request an admin must approve. This file would link the signed-in person immediately when they claim
an unlinked legacy name. Already-linked names stay protected. Security flag: anyone who signs in and types an unlinked name
would get that profile (and its history) right away. Admin unlink/relink remains for mistakes. Do not apply until Gabe says so.

## game_history unique dates (H1) — NOT APPLIED, waiting for Gabe's OK
File: `migrations/20261202160000_game_history_one_round_per_golfer.sql`. Additive unique indexes only
(`league_player_id, game_date` for linked rows; normalized name + date for unlinked rows). Does not
change any existing row. Frontend date-key / Eastern-time fixes live in `netlify/index.html` on
`feature/security-h1-h4`. Do not apply this migration to production without a fresh OK. Do not enable
`claim_autolink`.

L1 (`20261202180000_l1_lockdown.sql`) is also **not applied to production**. Test only on an isolated copy. Undo SQL is in `supabase/undo/` and never drops the H1 indexes or touches official history. `claim_autolink` remains unapplied.
