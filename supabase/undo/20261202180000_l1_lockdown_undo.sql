-- L1 lockdown undo. Run only after an explicit decision to roll back L1.
-- NEVER drop game_history_one_linked_round or game_history_one_unlinked_round.
-- NEVER delete or update public.game_history or public.league_players here.

drop policy if exists l1_read_players on public.players;
drop policy if exists l1_read_teams on public.teams;
drop policy if exists l1_read_settings on public.settings;
drop policy if exists l1_read_history on public.game_history;
drop policy if exists l1_read_league_players on public.league_players;
drop policy if exists l1_read_live_scores on public.live_team_scores;

do $$
declare t text;
begin
  foreach t in array array['game_history','live_team_scores','notifications','scores','updates','registration_settings']
  loop
    if to_regclass('public.'||t) is not null then
      execute format('alter table public.%I disable row level security', t);
    end if;
  end loop;
end $$;

drop policy if exists "open players" on public.players;
drop policy if exists "allow inserts" on public.players;
drop policy if exists "open teams" on public.teams;
drop policy if exists "open settings" on public.settings;
drop policy if exists "Public can add league players" on public.league_players;
drop policy if exists "Public can update league players" on public.league_players;
drop policy if exists "Profiles can be created" on public.player_profiles;
drop policy if exists "Profiles can be updated" on public.player_profiles;
drop policy if exists "special awards insertable" on public.special_awards;

create policy "open players" on public.players for all to public using (true) with check (true);
create policy "allow inserts" on public.players for insert to public with check (true);
create policy "open teams" on public.teams for all to public using (true) with check (true);
create policy "open settings" on public.settings for all to public using (true) with check (true);
create policy "Public can add league players" on public.league_players for insert to public with check (true);
create policy "Public can update league players" on public.league_players for update to public using (true) with check (true);
create policy "Profiles can be created" on public.player_profiles for insert to public with check (true);
create policy "Profiles can be updated" on public.player_profiles for update to public using (true) with check (true);
create policy "special awards insertable" on public.special_awards for insert to public with check (true);

grant all on all tables in schema public to anon, authenticated;

-- Optional: drop L1 objects. Leave comments if you want to keep the functions
-- while only reopening table grants (partial rollback of policies).
-- drop function if exists public.pick_player(uuid, integer, text, integer);
-- drop function if exists public.submit_roster(integer, text);
-- drop function if exists public.submit_live_score(integer, jsonb, integer, text);
-- drop function if exists public.submit_official_team_score(integer, numeric, numeric, numeric, text);
-- drop function if exists public.admin_finalize_round(date, jsonb, text);
-- drop function if exists public.admin_reset_day(date, boolean);
-- drop function if exists public.mgc_scheduled_midnight_reset();
-- drop function if exists public.request_walkup(text);
-- drop table if exists public.access_tokens;
-- drop table if exists public.daily_scorekeepers;
-- drop table if exists public.daily_reset_log;

-- Follow-up L1 admin-screen RPCs (20261202190000). Optional to drop after a grant rollback.
-- NEVER drop game_history_one_linked_round or game_history_one_unlinked_round.
-- NEVER delete or update public.game_history or public.league_players here.
-- drop function if exists public.upsert_player_profile(uuid, jsonb);
-- drop function if exists public.admin_insert_special_award(jsonb);
-- drop function if exists public.admin_ensure_league_player(text);
-- drop function if exists public.admin_add_today_player(text, integer, boolean);
-- drop function if exists public.admin_apply_player_assignment(uuid, integer, boolean);
-- drop function if exists public.admin_clear_pending_players();
-- drop function if exists public.admin_clear_today_players();
-- drop function if exists public.admin_clear_assignments();
-- drop function if exists public.admin_clear_scores(integer);
-- drop function if exists public.admin_set_rosters_submitted(boolean, integer[]);
-- drop function if exists public.admin_ensure_base_data();
-- drop function if exists public.admin_update_history_row(bigint, jsonb);
-- drop function if exists public.admin_restore_daily_backup(jsonb);

-- Follow-up L1 scheduler + history audit (20261202200000). Optional after a grant rollback.
-- NEVER drop game_history_one_linked_round or game_history_one_unlinked_round.
-- NEVER delete or update public.game_history or public.league_players here.
-- If pg_cron jobs were created, unschedule them first:
--   select cron.unschedule(jobid) from cron.job
--    where jobname in ('mgc-midnight-et-0405utc','mgc-midnight-et-0505utc');
-- drop function if exists public.mgc_scheduled_midnight_reset_at(timestamptz);
-- drop function if exists public.admin_list_history_audit(integer);
-- drop function if exists public._l1_actor_name(uuid);
-- The audit table can be left in place; do not drop it as part of a hurry-up rollback
-- if you need the trail of any official-history edits made during the window.
-- drop table if exists public.game_history_audit;
