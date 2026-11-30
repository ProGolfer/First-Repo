// Supabase Edge Function: send-push — delivers a phone alert for one notification row.
// NOT DEPLOYED YET. Needs Gabe's OK, then:
//   supabase functions deploy send-push --no-verify-jwt          (the trigger authenticates with x-mgc-push-secret)
//   supabase secrets set VAPID_PUBLIC_KEY=... VAPID_PRIVATE_KEY=... VAPID_SUBJECT=mailto:<league email> PUSH_WEBHOOK_SECRET=...
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase automatically. Never log keys.
import webpush from 'npm:web-push@3.6.7';
import { createClient } from 'npm:@supabase/supabase-js@2';
import { handlePush } from './core.mjs';

const env = {
  PUSH_WEBHOOK_SECRET: Deno.env.get('PUSH_WEBHOOK_SECRET') ?? '',
  VAPID_PUBLIC_KEY: Deno.env.get('VAPID_PUBLIC_KEY') ?? '',
  VAPID_PRIVATE_KEY: Deno.env.get('VAPID_PRIVATE_KEY') ?? '',
  VAPID_SUBJECT: Deno.env.get('VAPID_SUBJECT') ?? 'mailto:admin@example.com'
};
if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) webpush.setVapidDetails(env.VAPID_SUBJECT, env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
const rpc = async (name: string, args: Record<string, unknown>) => {
  const { data, error } = await db.rpc(name, args);
  if (error) throw new Error(error.message);
  return data;
};

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  let body: unknown = {};
  try { body = await req.json(); } catch (_) { /* empty body -> 400 below */ }
  try {
    const out = await handlePush({
      body, secretHeader: req.headers.get('x-mgc-push-secret'), env, rpc,
      send: (sub, payload, opts) => webpush.sendNotification(sub, payload, opts)
    });
    return Response.json(out.json, { status: out.status });
  } catch (err) {
    console.error('send-push failed', (err as Error)?.message);
    return Response.json({ error: 'send_failed' }, { status: 500 });
  }
});
