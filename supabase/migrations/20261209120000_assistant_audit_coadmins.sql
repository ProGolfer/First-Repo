-- ============================================================================================================
-- MGC-18 — Assistant: audit log for assistant admin commands + owner-only co-admin management.
-- Applied to production (uwkmmrqnpnhlustrxees) on Dec 9, 2026 (live version 20261209183519) with Gabe's OK ("I choose A"), in one transaction.
-- ============================================================================================================
-- ADDITIVE ONLY. No existing row in players, teams, scores, live_team_scores, settings, league_players,
-- golfer_accounts, announcements or game_history is changed. Scoring, Best 3, payouts and leaderboards are untouched.
-- Requires Phase 2 (golfer_accounts, is_golfer_admin, current_golfer_id) and Phase 4 (league_owners,
-- admin_audit_log, admin_set_admin). Both are applied on production already.
--
-- What it creates / changes:
--   1. admin_audit_log: four new nullable columns (before_value, after_value, actor_label, source) and four new
--      allowed actions: announcement_post, hole_score_edit, coadmin_grant, coadmin_revoke. Old rows are untouched.
--   2. log_admin_action(): the one way the app writes an assistant audit entry. acted_by is taken from the
--      server (auth.uid()), never from the browser. A password-only admin (not signed in) can still log, but the
--      row is stored with acted_by = null and verified = false so it is clear who was not identified.
--   3. admin_recent_actions(): signed-in admins can read the audit log (newest first).
--   4. is_league_owner() + admin_list_admins(): who is an admin, and who is the owner (super admin).
--   5. admin_set_admin() is replaced by an owner-only version: only the league owner (Gabe) can make or remove
--      co-admins. Same arguments, same results, same protections (owner can't be removed, last admin stays).
--      Today any admin can make admins; this tightens that to Gabe only. (Decision for Gabe.)
-- Undo: see the bottom of this file.

-- 1) audit log columns + actions ---------------------------------------------------------------------------
alter table public.admin_audit_log add column if not exists before_value jsonb;
alter table public.admin_audit_log add column if not exists after_value  jsonb;
alter table public.admin_audit_log add column if not exists actor_label  text;
alter table public.admin_audit_log add column if not exists source       text;
alter table public.admin_audit_log add column if not exists verified     boolean not null default true;
alter table public.admin_audit_log drop constraint if exists admin_audit_log_action_check;
alter table public.admin_audit_log add constraint admin_audit_log_action_check check (action in (
  'admin_grant', 'admin_revoke', 'captain_assign', 'captain_remove',
  'announcement_post', 'hole_score_edit', 'coadmin_grant', 'coadmin_revoke'));

-- 2) owner check -------------------------------------------------------------------------------------------
create or replace function public.is_league_owner()
returns boolean language sql stable security definer set search_path = public, pg_temp
as $$ select exists (select 1 from public.league_owners o where o.league_player_id = public.current_golfer_id()) $$;

-- 3) write one audit entry ---------------------------------------------------------------------------------
create or replace function public.log_admin_action(
  p_action text, p_subject_name text, p_detail text, p_before jsonb, p_after jsonb,
  p_actor_label text default null, p_golf_date date default null, p_team_id integer default null)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  ok  boolean := public.is_golfer_admin();
  lbl text;
  new_id bigint;
begin
  if p_action not in ('announcement_post', 'hole_score_edit', 'coadmin_grant', 'coadmin_revoke') then
    raise exception 'bad_action' using errcode = '22023';
  end if;
  if uid is not null and not ok then raise exception 'not_admin' using errcode = '42501'; end if;
  -- signed-in admin: label comes from their linked profile; password-only admin: browser label, marked unverified
  lbl := case when uid is not null then (select lp.name from public.league_players lp where lp.id = public.current_golfer_id())
              else left(coalesce(p_actor_label, 'Admin (password login)'), 60) end;
  insert into public.admin_audit_log (action, golf_date, team_id, subject_name, acted_by, detail, before_value, after_value, actor_label, source, verified)
  values (p_action, coalesce(p_golf_date, public.mgc_golf_date()), p_team_id, left(p_subject_name, 120), uid, left(p_detail, 500),
          p_before, p_after, lbl, 'assistant', uid is not null)
  returning id into new_id;
  return jsonb_build_object('id', new_id, 'verified', uid is not null);
end;
$$;

-- 4) read the audit log (signed-in admins only) --------------------------------------------------------------
create or replace function public.admin_recent_actions(p_limit integer default 50)
returns table (id bigint, action text, golf_date date, subject_name text, detail text, before_value jsonb,
               after_value jsonb, actor_label text, verified boolean, created_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp
as $$
begin
  if not public.is_golfer_admin() then raise exception 'not_admin' using errcode = '42501'; end if;
  return query select a.id, a.action, a.golf_date, a.subject_name, a.detail, a.before_value, a.after_value,
      coalesce(a.actor_label, lp.name), coalesce(a.verified, true), a.created_at
    from public.admin_audit_log a
    left join public.golfer_accounts ga on ga.auth_user_id = a.acted_by
    left join public.league_players lp on lp.id = ga.league_player_id
   order by a.created_at desc limit greatest(1, least(coalesce(p_limit, 50), 200));
end;
$$;

-- 5) list admins (no emails) --------------------------------------------------------------------------------
create or replace function public.admin_list_admins()
returns table (league_player_id uuid, name text, is_owner boolean, admin_granted_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp
as $$
begin
  if not public.is_golfer_admin() then raise exception 'not_admin' using errcode = '42501'; end if;
  return query select ga.league_player_id, lp.name,
      exists (select 1 from public.league_owners o where o.league_player_id = ga.league_player_id), ga.admin_granted_at
    from public.golfer_accounts ga join public.league_players lp on lp.id = ga.league_player_id
   where ga.is_admin order by 3 desc, lp.name;
end;
$$;

-- 6) admin_set_admin: owner only (same signature/result as Phase 4) ------------------------------------------
create or replace function public.admin_set_admin(p_league_player_id uuid, p_make_admin boolean)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare
  uid uuid := public._require_signed_in();
  me  uuid := public.current_golfer_id();
  acct record;
  nm text;
begin
  if not public.is_golfer_admin() then raise exception 'not_admin' using errcode = '42501'; end if;
  if not public.is_league_owner() then raise exception 'not_owner' using errcode = '42501'; end if;
  select ga.*, lp.name as lp_name, lp.active as lp_active into acct
    from public.golfer_accounts ga join public.league_players lp on lp.id = ga.league_player_id
   where ga.league_player_id = p_league_player_id for update of ga;
  if not found then raise exception 'not_linked' using errcode = 'P0001'; end if;
  nm := acct.lp_name;
  if p_make_admin then
    if not acct.lp_active then raise exception 'profile_inactive' using errcode = 'P0001'; end if;
    if acct.is_admin then return jsonb_build_object('result', 'unchanged', 'name', nm, 'is_admin', true); end if;
    update public.golfer_accounts set is_admin = true, admin_granted_by = me, admin_granted_at = now()
     where league_player_id = p_league_player_id;
    insert into public.admin_audit_log (action, league_player_id, subject_name, acted_by, before_value, after_value, source)
    values ('admin_grant', p_league_player_id, nm, uid, '{"is_admin":false}', '{"is_admin":true}', 'app');
    return jsonb_build_object('result', 'granted', 'name', nm, 'is_admin', true);
  else
    if not acct.is_admin then return jsonb_build_object('result', 'unchanged', 'name', nm, 'is_admin', false); end if;
    if exists (select 1 from public.league_owners where league_player_id = p_league_player_id) then
      raise exception 'owner_protected' using errcode = 'P0001';
    end if;
    if (select count(*) from public.golfer_accounts where is_admin) <= 1 then raise exception 'last_admin' using errcode = 'P0001'; end if;
    update public.golfer_accounts set is_admin = false where league_player_id = p_league_player_id;
    insert into public.admin_audit_log (action, league_player_id, subject_name, acted_by, before_value, after_value, source)
    values ('admin_revoke', p_league_player_id, nm, uid, '{"is_admin":true}', '{"is_admin":false}', 'app');
    return jsonb_build_object('result', 'revoked', 'name', nm, 'is_admin', false);
  end if;
end;
$$;

revoke all on function public.log_admin_action(text, text, text, jsonb, jsonb, text, date, integer) from public, anon, authenticated;
revoke all on function public.admin_recent_actions(integer) from public, anon, authenticated;
revoke all on function public.admin_list_admins() from public, anon, authenticated;
revoke all on function public.is_league_owner() from public, anon, authenticated;
grant execute on function public.log_admin_action(text, text, text, jsonb, jsonb, text, date, integer) to anon, authenticated;
grant execute on function public.admin_recent_actions(integer) to authenticated;
grant execute on function public.admin_list_admins() to authenticated;
grant execute on function public.is_league_owner() to authenticated;

-- UNDO (run by hand only):
--   drop function if exists public.log_admin_action(text, text, text, jsonb, jsonb, text, date, integer);
--   drop function if exists public.admin_recent_actions(integer);
--   drop function if exists public.admin_list_admins();
--   drop function if exists public.is_league_owner();
--   then restore the any-admin admin_set_admin() from section 4 of the Phase 4 migration (a verbatim copy of the
--   live pre-MGC-18 definition is in /workspace/mgc-audit/MGC-18-backup-*/admin_set_admin.before.sql).
--   The new admin_audit_log columns and widened action check can stay (nullable / additive, unused by old code).
