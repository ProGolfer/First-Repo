-- ============================================================================================================
-- MGC-19 — Admin Assistant: audit-log actions for the new admin commands.
-- STATUS: NOT APPLIED. Pending Gabe's OK. Do not apply as part of the branch preview.
-- ============================================================================================================
-- ADDITIVE / TIGHTENING ONLY. No row in players, teams, scores, live_team_scores, settings, league_players,
-- golfer_accounts, announcements, game_history or admin_audit_log is changed or deleted. Scoring is untouched.
-- Requires MGC-18 (20261209120000_assistant_audit_coadmins.sql, live version 20261209183519).
--
-- What it changes:
--   1. admin_audit_log_action_check: also allows the Admin Assistant's new actions (list below). Existing rows
--      already satisfy the old list, which is a subset, so the constraint re-check cannot fail.
--   2. log_admin_action(): same signature and result; accepts the new actions, and now requires a signed-in
--      admin (auth.uid() not null). The Admin Assistant is only for signed-in admins, and the shared admin-password
--      login no longer runs assistant commands, so unidentified (verified = false) entries are no longer written.
--   3. Revokes anon execute on log_admin_action (signed-in admins only).
-- Until this is applied, the app keeps working: entries for the new actions are refused by the server with
-- bad_action and the app falls back to the on-device audit list + the activity timeline (as the MGC-18 code does).
-- Undo: see the bottom of this file.

begin;

alter table public.admin_audit_log drop constraint if exists admin_audit_log_action_check;
alter table public.admin_audit_log add constraint admin_audit_log_action_check check (action in (
  'admin_grant', 'admin_revoke', 'captain_assign', 'captain_remove',
  'announcement_post', 'hole_score_edit', 'coadmin_grant', 'coadmin_revoke',
  'announcement_edit', 'announcement_pin', 'announcement_delete',
  'schedule_change', 'registration_override',
  'player_approve', 'player_remove', 'player_add',
  'team_assign', 'captain_set', 'team_count', 'teams_submit',
  'game_start', 'game_end', 'hole_clear'));

create or replace function public.log_admin_action(
  p_action text, p_subject_name text, p_detail text, p_before jsonb, p_after jsonb,
  p_actor_label text default null, p_golf_date date default null, p_team_id integer default null)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  lbl text;
  new_id bigint;
begin
  if p_action not in ('announcement_post', 'hole_score_edit', 'coadmin_grant', 'coadmin_revoke',
                      'announcement_edit', 'announcement_pin', 'announcement_delete',
                      'schedule_change', 'registration_override',
                      'player_approve', 'player_remove', 'player_add',
                      'team_assign', 'captain_set', 'team_count', 'teams_submit',
                      'game_start', 'game_end', 'hole_clear') then
    raise exception 'bad_action' using errcode = '22023';
  end if;
  if uid is null then raise exception 'not_signed_in' using errcode = '42501'; end if;
  if not public.is_golfer_admin() then raise exception 'not_admin' using errcode = '42501'; end if;
  -- the label always comes from the signed-in admin's linked profile, never from the browser
  lbl := (select lp.name from public.league_players lp where lp.id = public.current_golfer_id());
  insert into public.admin_audit_log (action, golf_date, team_id, subject_name, acted_by, detail, before_value, after_value, actor_label, source, verified)
  values (p_action, coalesce(p_golf_date, public.mgc_golf_date()), p_team_id, left(p_subject_name, 120), uid, left(p_detail, 500),
          p_before, p_after, lbl, 'admin_assistant', true)
  returning id into new_id;
  return jsonb_build_object('id', new_id, 'verified', true);
end;
$$;

revoke all on function public.log_admin_action(text, text, text, jsonb, jsonb, text, date, integer) from public, anon, authenticated;
grant execute on function public.log_admin_action(text, text, text, jsonb, jsonb, text, date, integer) to authenticated;

commit;

-- ============================================================================================================
-- UNDO (restores the MGC-18 version exactly; run in one transaction):
--   1. Re-run sections "1) audit log columns + actions" (the constraint lines only) and "3) write one audit entry"
--      from supabase/migrations/20261209120000_assistant_audit_coadmins.sql, then:
--        grant execute on function public.log_admin_action(text, text, text, jsonb, jsonb, text, date, integer) to anon, authenticated;
--   2. If any rows with the new actions were written, the old constraint will refuse to re-add; keep them by using
--      "not valid" on the constraint:  alter table public.admin_audit_log add constraint admin_audit_log_action_check
--      check (action in (...old 8...)) not valid;   (never delete audit rows)
-- ============================================================================================================
