-- Phase 5b — send a phone alert whenever a notification row is added. APPLY ONLY AFTER:
--   1. the send-push Edge Function is deployed (supabase/functions/send-push), and
--   2. its secrets are set (VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT, PUSH_WEBHOOK_SECRET), and
--   3. two Vault secrets exist (Dashboard -> Project Settings -> Vault):
--        mgc_push_function_url    = https://<project>.supabase.co/functions/v1/send-push
--        mgc_push_webhook_secret  = the same value as PUSH_WEBHOOK_SECRET
-- Needs the pg_net extension (Supabase: Database -> Extensions -> pg_net).
-- Never blocks or fails the insert: if anything is missing, the alert is simply skipped.
-- Not run in the local PGlite tests (no pg_net there); the send logic itself is tested in tests/push.edge.test.cjs.

create extension if not exists pg_net;

create or replace function public.notifications_send_push()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
declare url text; secret text;
begin
  begin
    select decrypted_secret into url    from vault.decrypted_secrets where name = 'mgc_push_function_url';
    select decrypted_secret into secret from vault.decrypted_secrets where name = 'mgc_push_webhook_secret';
    if url is null or secret is null then return new; end if;
    perform net.http_post(
      url     := url,
      body    := jsonb_build_object('notification_id', new.id),
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-mgc-push-secret', secret),
      timeout_milliseconds := 5000);
  exception when others then
    null;   -- an alert problem must never stop a registration or announcement from saving
  end;
  return new;
end;
$$;
revoke execute on function public.notifications_send_push() from public, anon, authenticated;

drop trigger if exists notifications_send_push_trg on public.notifications;
create trigger notifications_send_push_trg after insert on public.notifications
  for each row execute function public.notifications_send_push();

-- UNDO: drop trigger if exists notifications_send_push_trg on public.notifications;
--       drop function if exists public.notifications_send_push();
