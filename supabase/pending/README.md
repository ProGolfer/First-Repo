These SQL files are **not** applied on production and must not be applied as part of the scheduler go-live.

- `20261130160100_phase5b_push_trigger.sql` — needs pg_net + Vault; phone push is next after the scheduler is live.
- `20261130173000_phase5c_targeted_notifications.sql` — targeted “your turn” notifications; database side not applied.
- `20261202120000_claim_autolink.sql` — do not apply without Gabe’s explicit OK.
- `20261209200000_admin_assistant_audit_actions.sql` — MGC-19 Admin Assistant audit actions (widens the allowed actions, signed-in admins only, revokes anon). NOT APPLIED; needs Gabe's OK.
- `UNDO_weekly_schedule_server.sql` — rollback for the weekly schedule migration after go-live, if needed.

The weekly schedule migration itself lives in `supabase/migrations/20261204120000_weekly_schedule_server.sql` and is applied only when Gabe approves production go-live.
