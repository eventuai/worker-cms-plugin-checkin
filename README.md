# worker-cms-plugin-checkin

Event check-in plugin for [Worker CMS](https://github.com/eventuai) — QR/barcode scanning, guest lookup, main-attendee/plus-guest/session check-in, walk-in registration and badge printing. Pairs with `cms-plugin-events`, which owns the `event` / `mail_list` / `guest` / `label` content types this plugin reads and writes.

## Features

- **Admin dashboard** (`/admin/plugins/checkin`, CMS login required) — events with check-in configured, per-list check-in counts, guest search, and a link to that event's kiosk.
- **Staff kiosk** (`/admin/plugins/checkin/kiosk/{eventId}/scan`, CMS login required) — door/tablet operators can:
  - scan a QR/barcode or enter a code manually — searches every guest list on the event, including records after the first 500; shared codes show a grouped guest selector
  - use keyboard readers in event/list search, with focus recovery and duplicate-submission protection; a single normal text result opens directly
  - check in / undo the main attendee, named or unnamed plus guests (individually or all at once), and per-session check-ins (for multi-session events)
  - register a walk-in with name, organization, phone, job title, email and companion count in the event's existing "Adhoc" list; the shipped forms check in the main attendee
  - bind an RFID tag and check in the main attendee in one update, with Enter/500 ms idle reader support and explicit replacement of an existing barcode
  - preview and print a badge from the event's label template, via a WebUSB label printer or a local printer-server relay
- **Direct QR check-in links** (`/checkin/{listId}/{guestId}/{sig}`, `/checkin/{listId}/{guestId}/{index}/{sig}`) — resolves the signed guest QR codes `cms-plugin-events` already generates, so a guest can check themselves in (or a staff member can) by opening the printed/emailed QR link directly, without the kiosk UI.

## Architecture notes

- No blueprint/schema changes to `cms-plugin-events` — this plugin only reads/writes its `event`/`mail_list`/`guest`/`label` pages through its own CMS Plugin API client (plugin id `checkin`).
- `guest.checkin[]` only stores `status`/`date`/`message`; which attendee/plus-guest-index/session a check-in belongs to is encoded into `message` via a parseable convention (`src/checkin-actions.ts`), so no schema change was needed to support multi-session and multi-plus-guest tracking.
- RFID tags reuse the existing `barcode` guest attribute — there's no dedicated RFID field. Replaying the same paired tag does not add another main admission. Print failures do not reverse a successful check-in.
- Verifying `cms-plugin-events`' already-minted guest QR signatures uses the Events signing key in this plugin's `EVENTS_PLUGIN_SECRET` env var (legacy single-tenant fallback: the Events `PLUGIN_SECRET`; tenant installs: `vars.EVENTS_PLUGIN_SECRET`) (see `wrangler.toml`) — the two plugins don't share a binding.
- Badge printing ports the legacy Eventuai checkin app's client-side printer stack (`views/assets/js/printer.js`, `encoder.js`, `zxing-wasm.js`) — WebUSB pairing, a local printer-server HTTP relay with RLE compression, SVG→bitmap ESC/P encoding, and camera-based QR/barcode scanning.

## Configuration

```
wrangler secret put PLUGIN_SECRET         # this plugin's own CMS Plugin API credential
wrangler secret put EVENTS_PLUGIN_SECRET  # copy of cms-plugin-events' PLUGIN_SECRET
```

`CMS_URL` configures the single-tenant CMS fallback. Staff kiosk links are relative CMS admin links; public direct QR links use the check-in Worker origin. Public `/kiosk/*` routes are not served.

## CMS registration

Deploy the Worker, then register its HTTPS URL under **Admin → Plugins → Register
plugin**. The manifest is `trusted-ui` and `autoTenant`; the CMS Connect action
enrolls this Worker through `/__plugin/tenants/enroll` and stores the dedicated
per-CMS secret in the `TENANTS` KV namespace. Keep `TENANTS` bound in deployed
config. `CMS_URL` + `PLUGIN_SECRET` remain supported as the single-tenant
development fallback. Approve the manifest's declared admin assets and page-type
read/write scopes in the plugin settings.

### Guest names

A CMS that masks contact details sends plugins `***` for guest names, emails and
phones. This plugin asks for the real ones with `reveal:guest`; an administrator
approves it under **Plugins → Page types**.

- Door staff also need the CMS permission `pii:reveal`. Without it they can still
  scan and check guests in, but see `***` and cannot print badges.
- The public QR links have no signed-in user, so they always ask the CMS for a
  partial name such as `J*** Ex***e`. They work without the approval.

## Legacy parity work

The [comparison and restoration plan](docs/legacy-checkin-parity-plan.md) tracks the implemented first delivery and remaining work. Event/list dashboards now separate main/companion admissions, unique attendees, RSVP records and session attendance; session-only check-ins never credit the whole party.

After deploying this update, approve the new `/assets/js/readers.js` asset and reapprove the changed `/assets/js/kiosk.js` in the CMS plugin settings. Without approved JavaScript, ordinary search, guest selection, RFID save/check-in and walk-in forms still work through server requests; automatic focus, camera submission, RFID idle submission and background printing require the approved assets.

Reader race tests use an EventTarget-based DOM fixture. Real camera, RFID, USB/relay printer and CMS asset-approval smoke checks are still required before a production rollout. The client guard prevents repeat submits within a view; simultaneous writes from separate devices still use the CMS's existing full-array update semantics.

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
