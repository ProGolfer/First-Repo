# Quarantined leftover app pages

These copies still use direct browser writes to Supabase tables
(`.insert` / `.update` / `.upsert` / `.delete`). They were removed from
the Netlify publish directory (`netlify/`) so they can never be published
as part of the live site.

The live app path is `netlify/index.html` plus `netlify/mgc-*.js`.

Do not move these files back into `netlify/` or change `publish` to a
folder that contains them. Netlify redirects also force the old URLs to
`/legacy-removed.html`.
