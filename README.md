# worker-cms-plugin-checkin

Event check-in plugin for [Worker CMS](https://github.com/eventuai) — QR/barcode scanning, guest lookup, main-attendee/plus-guest/session check-in, walk-in registration and badge printing. Pairs with `cms-plugin-events`, which owns the `event` / `mail_list` / `guest` / `label` content types this plugin reads and writes.

## Features

- **Admin dashboard** (`/admin/plugins/checkin`, CMS login required) — events with check-in configured, per-list check-in counts, guest search, and a link to that event's kiosk.
- **Passcode-lite kiosk** (`/kiosk/{eventId}`) — a door/tablet device unlocks with the event's `checkin_lite_passcode` (no CMS login needed) and can then:
  - scan a QR/barcode or enter a code manually — searches every guest list on the event
  - search guests by name/email/organization across the whole event
  - check in / undo the main attendee, named or unnamed plus guests (individually or all at once), and per-session check-ins (for multi-session events)
  - register a walk-in guest on the spot, landing in the event's "Adhoc" list, with optional immediate check-in
  - bind an RFID tag to a guest for future scans
  - preview and print a badge from the event's label template, via the browser print dialog, a WebUSB label printer, or a local printer-server relay
- **Direct QR check-in links** (`/checkin/{listId}/{guestId}/{sig}`, `/checkin/{listId}/{guestId}/{index}/{sig}`) — resolves the signed guest QR codes `cms-plugin-events` already generates, so a guest can check themselves in (or a staff member can) by opening the printed/emailed QR link directly, without the kiosk UI.

## Architecture notes

- No blueprint/schema changes to `cms-plugin-events` — this plugin only reads/writes its `event`/`mail_list`/`guest`/`label` pages through its own CMS Plugin API client (plugin id `checkin`).
- `guest.checkin[]` only stores `status`/`date`/`message`; which attendee/plus-guest-index/session a check-in belongs to is encoded into `message` via a parseable convention (`src/checkin-actions.ts`), so no schema change was needed to support multi-session and multi-plus-guest tracking.
- RFID tags reuse the existing `barcode` guest attribute — there's no dedicated RFID field.
- Verifying `cms-plugin-events`' already-minted guest QR signatures requires a **copy** of that plugin's `PLUGIN_SECRET` in this plugin's `EVENTS_PLUGIN_SECRET` env var (see `wrangler.toml`) — the two plugins don't share a binding.
- Badge printing ports the legacy Eventuai checkin app's client-side printer stack (`views/assets/js/printer.js`, `encoder.js`, `zxing-wasm.js`) — WebUSB pairing, a local printer-server HTTP relay with RLE compression, SVG→bitmap ESC/P encoding, and camera-based QR/barcode scanning.

## Configuration

```
wrangler secret put PLUGIN_SECRET         # this plugin's own CMS Plugin API credential
wrangler secret put EVENTS_PLUGIN_SECRET  # copy of cms-plugin-events' PLUGIN_SECRET
```

`CMS_URL` and `PUBLIC_BASE_URL` are set as vars in `wrangler.toml` (the latter is this Worker's own public origin, used to build absolute kiosk links from the CMS-hosted admin dashboard).

## CMS registration

Deploy the Worker, then register its HTTPS URL under **Admin → Plugins → Register
plugin**. The manifest is `trusted-ui` and `autoTenant`; the CMS Connect action
enrolls this Worker through `/__plugin/tenants/enroll` and stores the dedicated
per-CMS secret in the `TENANTS` KV namespace. Keep `TENANTS` bound in deployed
config. `CMS_URL` + `PLUGIN_SECRET` remain supported as the single-tenant
development fallback. Approve the manifest's declared admin assets and page-type
read/write scopes in the plugin settings.

## Development

```
npm install
npm run typecheck
npm test
npm run dev      # wrangler dev
```

## Self-host next to the CMS (workerd)

For a self-hosted CMS, running the plugin on the same server removes the
internet round trip on every `/__cms/*` call. [`scripts/build-workerd.mjs`](scripts/build-workerd.mjs)
bundles the worker and writes a standalone `config.capnp` from
[`wrangler.selfhost.toml`](wrangler.selfhost.toml) (Node and Miniflare run only
while building; add `--no-bundle` to reuse the last bundle), and
[`scripts/workerd.sh`](scripts/workerd.sh) keeps plain workerd running.

```bash
npm ci
npm run selfhost:build   # bundle + write config.capnp (private, gitignored)
npm run selfhost         # serve on 127.0.0.1:8792, cron socket on 127.0.0.1:8793
```

`HOST`, `PORT` and `CRON_PORT` go in `.env`; secrets (`PLUGIN_SECRET` (if using single-tenant fallback)) in `.dev.vars`.
Regenerate with `npm run selfhost:build` after any code, config or secret change,
then restart (or `kill -USR2` the script to restart workerd in place). Local
state lives in `.wrangler/state/v3`; back it up.

1. **Reach the plugin from the CMS.** Register it in Admin → Plugins as
   `http://localhost:8792` (and add `localhost:8792=host.docker.internal:8792`
   to the CMS's `LOCAL_PLUGIN_ROUTES`, with `HOST=172.17.0.1` in `.env`), or
   serve it behind HTTPS on a public hostname.
2. **Move the tenant record.** If this plugin was previously enrolled on Cloudflare, copy its record with workerd stopped (or re-enroll from the CMS):

   ```bash
   # where Cloudflare credentials are available, using wrangler.toml:
   npx wrangler kv key get --remote --binding TENANTS "tenant:https://cms.example.com" > tenant.json
   # on the server:
   npx wrangler kv key put --local -c wrangler.selfhost.toml --binding TENANTS \
     "tenant:https://cms.example.com" "$(cat tenant.json)" && rm tenant.json
   ```
3. **Call the CMS directly.** Put the CMS's public origin and its local
   listening address in `.env`, then regenerate:

   ```bash
   CMS_ORIGIN=https://cms.example.com
   CMS_LOCAL_ADDRESS=127.0.0.1:8787
   ```

   Calls to that origin then go straight to the local port with
   `CF-Connecting-IP: 127.0.0.1`.
4. **Keep it running**, for example with systemd:

   ```ini
   [Service]
   WorkingDirectory=/var/www/worker-cms-plugins/checkin
   EnvironmentFile=/var/www/worker-cms-plugins/checkin/.env
   Environment=CRON_SECONDS=0
   ExecStart=/var/www/worker-cms-plugins/checkin/scripts/workerd.sh
   Restart=always
   ```

Differences from Cloudflare:

- **Public `/checkin/*` routes** still need a public hostname (same origin as `cms-plugin-events`' `PUBLIC_BASE_URL`) if guest QR links point here.
- **Outbound fetches reach public addresses only**, apart from the `CMS_LOCAL_ADDRESS` route.
