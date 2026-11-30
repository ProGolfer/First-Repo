-- Pick time for "Picks so far": players.picked_at, set by the database when a golfer is put on a team.
-- ADDITIVE: one new NULLABLE column + one trigger. No existing row is changed or backfilled (stays null; the app
-- falls back to its old ordering). Draft order, pick rules, scorecard, Best 3, payouts, leaderboards: untouched.
--   team null -> a team      : picked_at = now()
--   team a team -> null      : picked_at = null
--   team moved team -> team  : picked_at kept
--   anything else            : picked_at kept (a client can't overwrite it)
-- The trigger can never block a player write: any error inside it is swallowed and the row is saved as sent.

alter table public.players add column if not exists picked_at timestamptz;

create or replace function public.players_set_picked_at()
returns trigger language plpgsql set search_path = public, pg_temp
as $$
begin
  begin
    if tg_op = 'INSERT' then
      new.picked_at := case when new.team is not null then now() else null end;
    elsif new.team is null then
      new.picked_at := null;
    elsif old.team is null then
      new.picked_at := now();
    else
      new.picked_at := old.picked_at;
    end if;
  exception when others then
    raise warning 'picked_at skipped: %', sqlerrm;
  end;
  return new;
end;
$$;
revoke execute on function public.players_set_picked_at() from public, anon, authenticated;

drop trigger if exists players_set_picked_at_trg on public.players;
create trigger players_set_picked_at_trg
  before insert or update on public.players
  for each row execute function public.players_set_picked_at();

-- UNDO (only if needed):
--   drop trigger if exists players_set_picked_at_trg on public.players;
--   drop function if exists public.players_set_picked_at();
--   alter table public.players drop column if exists picked_at;
