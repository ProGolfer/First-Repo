-- Auto-link a legacy golfer profile when the signed-in person claims it (no admin wait).
-- NOT APPLIED LIVE — waiting for Gabe's OK. Tests skip this file until then (see tests/helpers/pg.cjs).
--
-- Why this exists: on Dec 1, 2026 Gabe said waiting for approval is no longer needed because each device
-- is tagged (email sign-in). Until now, claim_legacy_profile created a pending request that an admin had
-- to approve, so nobody could take a name just by typing it.
--
-- Security flag: after this is applied, anyone who signs in and types an unlinked legacy name gets that
-- profile immediately (history included). Already-linked names still raise already_claimed; admins can
-- still unlink / relink a mistake. Existing pending requests are not auto-approved; the same golfer can
-- finish theirs by claiming the name again (this function will complete the link).
--
-- Additive: replaces only claim_legacy_profile. admin_approve_claim / admin_reject_claim stay for leftovers.

create or replace function public.claim_legacy_profile(p_name text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  uid uuid := public._require_signed_in();
  n text := public.norm_golfer_name(p_name);
  existing uuid; lp record; pending record;
begin
  select league_player_id into existing from public.golfer_accounts where auth_user_id = uid;
  if existing is not null then
    if (select normalized_name from public.league_players where id = existing) = n then
      return public._profile_json(existing);
    end if;
    raise exception 'already_linked';
  end if;

  perform pg_advisory_xact_lock(hashtext('golfer_name:' || n));

  select id, name, active into lp from public.league_players where normalized_name = n for update;
  if not found or not lp.active then raise exception 'not_found'; end if;
  if exists (select 1 from public.golfer_accounts where league_player_id = lp.id) then
    raise exception 'already_claimed';
  end if;

  -- Link now (same row the admin approval path writes).
  insert into public.golfer_accounts (league_player_id, auth_user_id, is_admin, claim_method, claimed_at)
    values (lp.id, uid, false, 'claimed', now());

  update public.profile_claim_requests
     set status = 'rejected', resolved_at = now(), resolved_by = uid, detail = 'claimed a different profile'
   where auth_user_id = uid and status = 'pending' and league_player_id <> lp.id;

  update public.profile_claim_requests
     set status = 'approved', resolved_at = now(), resolved_by = uid, detail = coalesce(detail, 'auto-linked (device tagged)')
   where auth_user_id = uid and league_player_id = lp.id and status = 'pending';
  if not found then
    insert into public.profile_claim_requests (league_player_id, auth_user_id, requested_name, status, resolved_at, resolved_by, detail)
      values (lp.id, uid, lp.name, 'approved', now(), uid, 'auto-linked (device tagged)');
  end if;

  -- Anyone else still waiting on this profile is rejected, same as admin_approve_claim.
  update public.profile_claim_requests
     set status = 'rejected', resolved_at = now(), resolved_by = uid, detail = 'profile was claimed'
   where league_player_id = lp.id and status = 'pending' and auth_user_id <> uid;
  insert into public.profile_claim_log (league_player_id, auth_user_id, action, acted_by, detail)
    values (lp.id, uid, 'claim', uid, 'auto-linked (device tagged)');

  return public._profile_json(lp.id);
end;
$$;

revoke execute on function public.claim_legacy_profile(text) from public, anon;
grant execute on function public.claim_legacy_profile(text) to authenticated;

-- UNDO (puts the admin-approval claim back; does not unlink anyone already auto-linked):
--   re-run the claim_legacy_profile body from 20261118120200_phase2_profile_functions.sql
