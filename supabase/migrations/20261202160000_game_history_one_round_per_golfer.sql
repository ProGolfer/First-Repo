-- H1: one official league row per golfer per calendar date.
-- Additive only: creates unique indexes. Does not UPDATE, DELETE, or rewrite any existing row.
-- Does not change scores, payouts, or Best 3 calculations.
-- NOT APPLIED to production until Gabe says so. Tested only on an isolated local restore.
--
-- Linked golfers: unique (league_player_id, game_date) where the id is present.
-- Unlinked / name-only rows: unique (normalized name, game_date) so two typo-free copies
-- of the same name cannot be posted for the same date. Multiple NULLs would otherwise be
-- allowed by a plain UNIQUE (league_player_id, game_date) constraint.
--
-- Prod check on 2026-12-02 (read-only): 0 linked collisions, 0 unlinked rows, 8 history
-- rows on 2026-09-01, all linked. These indexes should build without touching data.

create unique index if not exists game_history_one_linked_round
  on public.game_history (league_player_id, game_date)
  where league_player_id is not null;

create unique index if not exists game_history_one_unlinked_round
  on public.game_history (public.norm_golfer_name(coalesce(player_name, name, '')), game_date)
  where league_player_id is null;
