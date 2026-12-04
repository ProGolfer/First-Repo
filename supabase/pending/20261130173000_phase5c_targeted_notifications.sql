-- Phase 5c — targeted ("just for you") notifications on top of the Phase 5 notifications change.
--   Global:   announcements (target 'all') — unchanged.
--   Targeted: target 'player' + target_league_player_id. Only that golfer sees it in the bell and gets the phone alert.
--     👑 captain      — fired by the database whenever a captain is set for today (Phase 4 daily_captains), from ANY
--                       screen: the new admin captain board or the old admin/team screens.
--     ⏰ draft_turn   — "It's your turn to pick". The app's draft order lives in the browser, so the app tells the
--                       server whose turn it is (notify_draft_turn); the server checks the pick number against the real
--                       roster and keeps ONE alert per pick (no spam, no repeat when the same captain picks twice in a row).
--     📝 scorekeeper  — hook only (_notify_scorekeeper). Scorekeeping (captain default + delegate) is not built yet;
--                       there is no scorekeeper field anywhere today. That future phase calls this helper.
--
-- ADDITIVE ONLY: one new NULLABLE column (notifications.target_league_player_id), one new private table
-- (notification_dedupe), one trigger on daily_captains (never blocks a captain change), new/replaced functions.
-- No existing row is edited or deleted. Draft order, picks, scorecard, Best 3, payouts and leaderboards: untouched.
-- Requires: Phase 2, 3, 4 and Phase 5 (20261130160000). Independent of phase5b (push trigger).
--
-- Note: the old per-device bell (not signed in) only loads target 'admin'/'all', so targeted rows never show there.
-- The notifications table itself is still readable with the public key until the planned L1 lockdown (same as today).

-- 1) Who a notification is for ------------------------------------------------------------------------------------
alter table public.notifications add column if not exists target_league_player_id uuid
  references public.league_players(id) on delete set null;
create index if not exists notifications_target_player_idx on public.notifications (target_league_player_id)
  where target_league_player_id is not null;

-- 2) One alert per event (captain of team X today, pick #N today, ...) -----------------------------------------------
create table if not exists public.notification_dedupe (
  dedupe_key       text primary key check (char_length(dedupe_key) <= 200),
  notification_id  bigint references public.notifications(id) on delete set null,
  team_id          integer,
  created_at       timestamptz not null default now()
);
alter table public.notification_dedupe enable row level security;    -- no policies: functions only
revoke all on public.notification_dedupe from public, anon, authenticated;

-- 3) Visibility: 'all' everyone, 'admin' admins, 'player' only that golfer -------------------------------------------
create or replace function public._notification_visible_to(p_target text, p_for uuid, p_is_admin boolean, p_me uuid)
returns boolean language sql immutable as $$
  select p_target = 'all' or (p_target = 'admin' and p_is_admin)
      or (p_target = 'player' and p_for is not null and p_for = p_me)
$$;

create or replace function public.my_notifications(p_limit integer default 50)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare
  uid uuid := public._require_signed_in();
  adm boolean := public.is_golfer_admin();
  me  uuid := public.current_golfer_id();
  st public.notification_state;
  since timestamptz;
  lim integer := least(greatest(coalesce(p_limit, 50), 1), 100);
  items jsonb; unread integer;
begin
  select * into st from public.notification_state where auth_user_id = uid;
  since := greatest(public._mgc_now() - make_interval(days => public._notification_keep_days()),
                    coalesce(st.cleared_before, '-infinity'::timestamptz));
  with vis as (
    select n.id, n.type, n.title, n.message, n.target, n.created_at, n.announcement_id,
           (n.target = 'player') as for_me,
           (r.read_at is not null or (st.read_before is not null and n.created_at <= st.read_before)) as is_read
    from public.notifications n
    left join public.notification_reads r on r.notification_id = n.id and r.auth_user_id = uid
    where public._notification_visible_to(n.target, n.target_league_player_id, adm, me) and n.created_at > since and r.cleared_at is null
  )
  select coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'type', v.type, 'title', v.title, 'message', v.message,
            'target', v.target, 'created_at', v.created_at, 'announcement_id', v.announcement_id, 'is_read', v.is_read,
            'for_me', v.for_me)
            order by v.created_at desc, v.id desc)
          from (select * from vis order by created_at desc, id desc limit lim) v), '[]'::jsonb),
         (select count(*) from vis where not is_read)
    into items, unread;
  return jsonb_build_object('items', items, 'unread', unread, 'keep_days', public._notification_keep_days());
end;
$$;

create or replace function public._my_visible_notification(p_id bigint)
returns bigint language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare adm boolean := public.is_golfer_admin(); me uuid := public.current_golfer_id(); nid bigint;
begin
  select id into nid from public.notifications
   where id = p_id and public._notification_visible_to(target, target_league_player_id, adm, me);
  if nid is null then raise exception 'not_found' using errcode = 'P0002'; end if;
  return nid;
end;
$$;

-- Edge Function (service role): targeted rows go only to that golfer's phones.
create or replace function public.push_targets(p_notification_id bigint)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare n public.notifications;
begin
  select * into n from public.notifications where id = p_notification_id;
  if n.id is null then return jsonb_build_object('notification', null, 'subscriptions', '[]'::jsonb); end if;
  return jsonb_build_object(
    'notification', jsonb_build_object('id', n.id, 'type', n.type, 'title', n.title, 'message', n.message,
                                       'target', n.target, 'announcement_id', n.announcement_id, 'created_at', n.created_at),
    'subscriptions', coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth_secret) order by s.id)
        from public.push_subscriptions s
        left join public.golfer_accounts ga on ga.auth_user_id = s.auth_user_id
       where s.failure_count < 5
         and public._notification_visible_to(n.target, n.target_league_player_id, coalesce(ga.is_admin, false), ga.league_player_id)
         and not exists (select 1 from public.notification_reads r where r.auth_user_id = s.auth_user_id and r.notification_id = n.id)
    ), '[]'::jsonb));
end;
$$;

-- 4) Post a targeted notification once per event key. Internal (triggers / other functions only). -------------------
create or replace function public._notify_golfer(p_league_player_id uuid, p_type text, p_title text, p_message text,
                                                 p_dedupe_key text, p_team_id integer default null)
returns bigint language plpgsql security definer set search_path = public, pg_temp
as $$
declare nid bigint;
begin
  if p_league_player_id is null then return null; end if;
  insert into public.notification_dedupe (dedupe_key, team_id) values (p_dedupe_key, p_team_id)
    on conflict (dedupe_key) do nothing;
  if not found then return null; end if;                       -- already sent for this event
  insert into public.notifications (type, title, message, target, target_league_player_id, is_read, created_at)
    values (p_type, left(p_title, 120), left(p_message, 500), 'player', p_league_player_id, false, public._mgc_now())
    returning id into nid;
  update public.notification_dedupe set notification_id = nid where dedupe_key = p_dedupe_key;
  return nid;
end;
$$;

-- The permanent golfer behind a day's roster row (linked directly, or through the signed-in account that registered it).
create or replace function public._golfer_for_player_row(p_player_row_id uuid)
returns uuid language sql stable security definer set search_path = public, pg_temp
as $$
  select coalesce(p.league_player_id, ga.league_player_id)
    from public.players p left join public.golfer_accounts ga on ga.auth_user_id = p.auth_user_id
   where p.id = p_player_row_id
$$;

create or replace function public._team_label(p_team_id integer)
returns text language sql stable security definer set search_path = public, pg_temp
as $$ select coalesce(nullif(trim(team_name), ''), 'Team ' || team_number) from public.teams where id = p_team_id $$;

-- 5) 👑 Captain: fires whenever daily_captains gets a (new) captain for a team today. Never blocks the change. -------
create or replace function public.daily_captains_notify()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
declare lp uuid; lbl text;
begin
  begin
    if tg_op = 'UPDATE' and new.player_row_id is not distinct from old.player_row_id
       and new.league_player_id is not distinct from old.league_player_id then
      return new;
    end if;
    lp := coalesce(new.league_player_id, public._golfer_for_player_row(new.player_row_id));
    if lp is null then return new; end if;                     -- not a signed-in golfer: nobody to tell
    lbl := coalesce(public._team_label(new.team_id), 'Team ' || coalesce(new.team_number::text, '?'));
    perform public._notify_golfer(lp, 'captain', '👑 You''re a captain today',
      'You''re the captain of ' || lbl || ' for today''s game. Open the app to pick your team when it''s your turn.',
      'captain:' || new.golf_date || ':' || new.team_id || ':' || lp, new.team_id);
  exception when others then
    raise warning 'captain notification skipped: %', sqlerrm;
  end;
  return new;
end;
$$;
drop trigger if exists daily_captains_notify_trg on public.daily_captains;
create trigger daily_captains_notify_trg
  after insert or update on public.daily_captains
  for each row execute function public.daily_captains_notify();

-- 6) 📝 Scorekeeper hook (for the future scorekeeping phase; not called by anything yet) ----------------------------
create or replace function public._notify_scorekeeper(p_golf_date date, p_team_id integer, p_league_player_id uuid,
                                                      p_by_captain_name text default null)
returns bigint language plpgsql security definer set search_path = public, pg_temp
as $$
declare lbl text := coalesce(public._team_label(p_team_id), 'your team');
begin
  return public._notify_golfer(p_league_player_id, 'scorekeeper', '📝 You''re the scorekeeper',
    'You''re keeping score for ' || lbl || ' today' ||
      coalesce(' (picked by ' || nullif(trim(p_by_captain_name), '') || ')', '') || '. Open the Live Scorecard when you tee off.',
    'scorekeeper:' || p_golf_date || ':' || p_team_id || ':' || p_league_player_id, p_team_id);
end;
$$;

-- 7) ⏰ Draft turn ----------------------------------------------------------------------------------------------------
-- Picks made so far today, counted exactly like the app (approved, on a team, not a captain).
create or replace function public._draft_picks_made()
returns integer language sql stable security definer set search_path = public, pg_temp
as $$
  select count(*)::int from public.players p
   where p.status = 'approved' and p.team is not null and not coalesce(p.is_captain, false)
     and not exists (select 1 from public.teams t where t.captain_id = p.id)
$$;

-- Called by the app (signed-in captain or admin device) whenever it sees who is on the clock.
-- Returns {created, reason, notification_id}. Safe to call over and over: one alert per pick number per day.
create or replace function public.notify_draft_turn(p_team_id integer, p_pick_index integer)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  uid uuid := public._require_signed_in();
  d   date := public.mgc_golf_date();
  me  uuid := public.current_golfer_id();
  cap_row uuid; lp uuid; prev_team integer; nid bigint; lbl text;
begin
  if p_team_id is null or p_pick_index is null or p_pick_index < 0 or p_pick_index > 200 then
    raise exception 'bad_pick' using errcode = '22023';
  end if;
  -- only admins and today's captains may announce turns
  if not public.is_golfer_admin() and not exists (
       select 1 from public.daily_captains dc
        where dc.golf_date = d and (dc.league_player_id = me or dc.player_row_id = public._todays_player_row(me, uid))) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if p_pick_index <> public._draft_picks_made() then
    return jsonb_build_object('created', false, 'reason', 'stale_pick');
  end if;
  select t.captain_id into cap_row from public.teams t where t.id = p_team_id;
  if cap_row is null then
    select dc.player_row_id into cap_row from public.daily_captains dc where dc.golf_date = d and dc.team_id = p_team_id;
  end if;
  if cap_row is null then return jsonb_build_object('created', false, 'reason', 'no_captain'); end if;
  lp := coalesce((select dc.league_player_id from public.daily_captains dc where dc.golf_date = d and dc.team_id = p_team_id),
                 public._golfer_for_player_row(cap_row));
  if lp is null then return jsonb_build_object('created', false, 'reason', 'captain_not_signed_in'); end if;
  -- same captain twice in a row (e.g. the turn at the end of a round): the turn did not change, no second alert
  select team_id into prev_team from public.notification_dedupe where dedupe_key = 'draft:' || d || ':' || (p_pick_index - 1);
  if prev_team is not null and prev_team = p_team_id then
    insert into public.notification_dedupe (dedupe_key, team_id) values ('draft:' || d || ':' || p_pick_index, p_team_id)
      on conflict (dedupe_key) do nothing;
    return jsonb_build_object('created', false, 'reason', 'same_captain');
  end if;
  lbl := coalesce(public._team_label(p_team_id), 'your team');
  nid := public._notify_golfer(lp, 'draft_turn', '⏰ Your turn to pick!',
           'You''re on the clock for ' || lbl || ' (pick #' || (p_pick_index + 1) || '). Open the app and make your pick.',
           'draft:' || d || ':' || p_pick_index, p_team_id);
  return jsonb_build_object('created', nid is not null, 'reason', case when nid is null then 'already_sent' else 'sent' end,
                            'notification_id', nid);
end;
$$;

-- 8) Lock the doors ----------------------------------------------------------------------------------------------------
revoke execute on function
  public._notification_visible_to(text, uuid, boolean, uuid), public.my_notifications(integer), public._my_visible_notification(bigint),
  public.push_targets(bigint), public._notify_golfer(uuid, text, text, text, text, integer), public._golfer_for_player_row(uuid),
  public._team_label(integer), public.daily_captains_notify(), public._notify_scorekeeper(date, integer, uuid, text),
  public._draft_picks_made(), public.notify_draft_turn(integer, integer)
  from public, anon, authenticated;
grant execute on function public.my_notifications(integer), public.notify_draft_turn(integer, integer) to authenticated;
grant execute on function public.push_targets(bigint) to service_role;

-- UNDO (only if needed; puts Phase 5 behaviour back, keeps every notification row):
--   drop trigger if exists daily_captains_notify_trg on public.daily_captains;
--   drop function if exists public.notify_draft_turn(integer, integer), public._draft_picks_made(),
--     public._notify_scorekeeper(date, integer, uuid, text), public.daily_captains_notify(), public._team_label(integer),
--     public._golfer_for_player_row(uuid), public._notify_golfer(uuid, text, text, text, text, integer);
--   -- re-run sections 6 and 8 of 20261130160000_phase5_notifications_push.sql (my_notifications, _my_visible_notification,
--   -- push_targets with the 2-argument _notification_visible), then:
--   drop function if exists public._notification_visible_to(text, uuid, boolean, uuid);
--   drop table if exists public.notification_dedupe;
--   alter table public.notifications drop column if exists target_league_player_id;   -- removes targeted rows' target only
