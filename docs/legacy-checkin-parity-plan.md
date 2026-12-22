# Legacy Eventuai check-in comparison and restoration plan

Reviewed: 2026-11-17 (Hong Kong).

## Scope and evidence

Compare the current legacy app at `/Users/colin/Documents/code/projects/eventuai/checkin` with this Worker plugin. The initial review below records the baseline comparison; subsequent implementation progress is tracked separately. Nothing has been deployed.

- Legacy HEAD: `39003f6f03b7ccc89cdfaf9201a127b79936268c` (2026-10-15).
- Plugin HEAD: `dd203e10102c327c509e572afd8280bbefbeb45b`.
- Reviewed legacy routes, `application/classes/controller/Home.mjs`, attendee/search browser scripts, relevant Liquid templates, and recent Git history.
- Reviewed plugin routing, domain helpers, CMS bridge, custom fields, QR parsing, labels, permissions, kiosk/dashboard scripts, templates, and tests.
- Baseline verification: `npm test` passed all 61 tests across four files; `npm run typecheck` passed.
- This does not verify deployed versions, migrated production data, physical RFID readers, cameras, printers, or host asset approvals.

References below use repository-relative paths. `Legacy` means the legacy root above; `Plugin` means this repository. Current source takes precedence over older migration notes and README descriptions.

## Implementation progress — 2026-11-18

First delivery implemented in the working tree:

- Work package 1: paginated CMS reads, bounded multi-list reads, shared-code selection, corrected admissions/unique-attendee totals, RSVP record counts and event/list session attendance summaries.
- Work package 2: code-first event/list search, complete-single-text-result redirect, reader focus/Back handling and synchronous input freezing; camera uses `requestSubmit()` so it follows the same submit guard.
- Work package 3: RFID Enter/500 ms idle handling for `00`/`E`, a single in-flight guest action, failure recovery, explicit barcode replacement and one CMS write for tag/main check-in/activity. Replaying a paired tag does not consume another main admission; successful admission requests background printing only when a printer mode is enabled.
- Companion QR context now survives lookup and highlights the selected slot; out-of-capacity and cross-list/event codes are rejected. This covers the QR-context portion of work package 4, not named-companion badges.
- Phone and job title are restored in both walk-in forms, handler and CMS payload (part of work package 6).
- Read-only check-in parsing/count conventions moved to `src/checkin-state.ts` so statistics and write helpers share them without circular CMS imports.
- README reflects the login-gated kiosk and asset approval requirements.

Validation: 82 tests pass, including pagination, summary calculations, shared-code grouping, scope/capacity checks, RFID update/replay/conflict permissions, reader focus and Enter/idle races. Typecheck and browser-script syntax checks pass. New view classes are checked against the locally built CMS stylesheet.

Deployment/hardware checks remain outstanding. Deploying requires approving the new `readers.js` and reapproving changed `kiosk.js` bytes. The automatic workflows rely on those approvals; server-rendered forms remain usable without the enhancements. No commits or deployments were made.

Next delivery: named-companion data/badge identity, attendee detail/activity display and selected-field search completeness (work packages 4–5), followed by the remaining walk-in fields/actions/media work (6). Access-policy and whole-guest undo decisions in 7 remain open. Existing full-array CMS updates still need separate concurrency consideration for simultaneous devices; the new client guards are not a distributed lock.

## Recent legacy changes

Ten commits since August 2026 capture the recent updates. Some commits refine the same feature.

| Date | Commit | Legacy update | Current plugin comparison |
| --- | --- | --- | --- |
| Aug 27 | `98d1c45` | Show all guests sharing a third-party QR code | Missing: scan resolves one guest only. |
| Aug 27 | `846e2e7` | Refine shared-code selection and grouping by list | Missing: no scan-match selection screen. |
| Oct 11 | `76fb19f` | Search accepts scanner codes before text lookup; open a single complete text result directly | Missing in normal search: QR lookup is separate, and one text result still renders a results screen. |
| Oct 11 | `bbc5b5e` | Reader-friendly inputs on list-detail and custom-field pages | Partial: list filters/custom search exist, but no common reader-ready focus and submission behavior. Custom-field values must retain field-search semantics. |
| Oct 11 | `60f4c89` | Search within the guest-list view | Present in part: plugin list-detail client filters and list-scoped CMS search exist. Reader support and matching fields differ. |
| Oct 11 | `6059028` | Freeze submitted input and suppress repeated reader submissions | Missing in search/manual-scan forms. Camera decoding stops after a result, which does not protect keyboard submissions. |
| Oct 11 | `82e79e5` | Restore reader focus on background click/window focus and browser Back | Missing: no corresponding search focus lifecycle. |
| Oct 11 | `0574b61` | Prevent duplicate RFID saves, Enter/idle races, and input concatenation | Missing: RFID is a plain form; generic guest-action handlers do not bind this form. |
| Oct 11 | `c07600c` | Auto-submit `E`-prefixed RFID values as well as `00` after 500 ms idle | Missing: no RFID idle submission logic. |
| Oct 15 | `39003f6` | Enable job-title input in event-level walk-in registration | Missing in walk-in UI/input handling. Existing scalar job-title values can already become badge tokens. |

Recent-change evidence: Legacy `Home.mjs` actions `action_guest_search` / `lookupScannedCode`; `public/media/js/guest-search.js`; `public/media/js/attendee-check-in.js` RFID handlers; `views/sections/guest-list/adhoc-form.liquid`. Plugin counterparts: `src/admin.ts` (`kioskScan`, `kioskSearch`, `findGuestByCodeInEvent`, `kioskAdhocGuest`), `src/checkin-actions.ts` (`findGuestByCode`, `createWalkInGuest`), `views/assets/js/kiosk.js`, and kiosk/dashboard sections.

## Broader feature comparison

| Area | Status | Finding |
| --- | --- | --- |
| Main attendee check-in and undo | Present | Kiosk supports repeated main check-ins up to `max_main_checkin`. The separate admin search action only admits the first main check-in; align or clearly label that shortcut. |
| Individual/all companion check-in and undo | Present, incomplete identity | Slot-based operations exist, including bulk actions. Stored companion names/organizations are not loaded into the guest UI; staff can type an optional name instead. |
| Session check-in and undo | Present | Uses structured message conventions in `guest.lect.checkin`, rather than legacy `session_checkin` items. Historical data conversion still needs verification. |
| EAI and signed QR formats | Present, partial flow | Parser already supports compact BLAKE3 EAI codes and signed links/tokens. Scanner lookup drops the parsed companion index before opening the guest, losing legacy companion highlighting/validation. Old IDs also need a migration mapping if regenerated. |
| Shared external QR/barcode | Missing selection | `findGuestByCode` uses `.find()`, and event lookup returns on the first list match. This can open a different guest from the one staff intended. |
| Event/list attendance totals | Incorrect/incomplete | `computeGuestListSummary` treats any check-in as attendance for the entire party. One main check-in on a guest with three companions reports four attendees; a session-only check-in also credits the party. Capacity uses `1 + plus_guests`, ignoring repeated-main capacity. |
| RSVP/session statistics | Partial | Basic totals exist. Confirmed/declined/unconfirmed/not-sent totals, separate main/companion counts, unique counts, and session occupancy totals from legacy are missing. `eventDashboard` supplies session definitions, but its template has no session summary. |
| Event/list views | Present | Event dashboard, list-detail screen, all-guests roll call, status/color/custom-column filters, and Chinese search normalization already exist. These should not be rebuilt based on stale route notes. |
| Custom-field search | Present, changed semantics | Plugin first obtains CMS `q` matches, then applies a case-insensitive substring filter. Legacy selected-field search matches stored numeric/string values and reads all response bags. Plugin value lookup only reads direct keys or `latest_response.admin`; legacy `walk-in` and other response bags can be missed. Whether CMS `q` returns all relevant custom/companion values needs an integration check. |
| Attendee details | Partial | Name, organization, email, picture, list link and actions exist. Legacy job title, phone/contact detail, check-in remark, RSVP custom answers, detailed check-in dates/counts, companion organizations and guest activity timeline are absent from this screen. |
| Activity history | Stored, not fully displayed | Check-in and individual/bulk-companion undo append `response` history. Guest screen does not display it. Dashboard shows only 20 active check-ins, so undone actions disappear there. Unrouted `undoAllCheckins` clears active entries without appending history. |
| Walk-in registration | Partial | Name/email/organization/companion count and main check-in exist. Handler accepts phone but shipped forms omit it. Job title, prefix, preferred language, Chinese names, picture capture/upload, custom answers, walk-in type and registration activity are missing. Shipped forms always request immediate main check-in; legacy offers registration-only and checks in companions too when requested. |
| Walk-in list selection | Changed | Legacy can add into a selected list or find/create an adhoc list. Plugin only uses an existing exact-name `Adhoc` list, owned by Events; errors if absent. Keep Events ownership, improve the operational path. |
| RFID workflow | Partial | Pairing is event-enabled and writes `barcode`. Legacy saves a separate `rfid`, then checks in the main attendee and prints. Plugin only saves; it can overwrite an existing external barcode. |
| Labels/printers | Present, incomplete companion flow | Published label designs, guest scalar tokens, compact QR tokens, USB/relay printing, printer discovery/settings, and background check-in printing exist. Guest tokens and print selection are main-guest based; named-companion label identity and action-specific printing are missing. |
| Whole-guest undo | Missing UI/route | Legacy has an undo-all action plus targeted undo. Plugin exposes targeted main/companion/session undo and all-companion undo, but its whole-guest helper is not routed. Define whether whole-guest undo includes sessions explicitly. |
| Access | Deliberately changed; policy parity unresolved | Plugin kiosk is CMS-login gated, with admin/editor write, event-helper write, moderator view. Legacy supports events without login and event-specific allowed-user/creator rules. Plugin does not implement those event-user rules. Public signed guest check-in remains available. |
| Disabled list check-in | Inconsistent plugin surfaces | Public direct QR POST checks `allow_checkin`; staff kiosk/manual actions only check roles. The dashboard displays a disabled marker. Decide whether staff override is intentional, then make all staff paths follow the same policy. |
| Large datasets | Incomplete | Several event/list/guest/search/label queries stop at 500. Progressive HTML rendering does not paginate the upstream CMS reads. This can hide guests and undercount events. |

Broader legacy evidence: `Home.mjs` actions `action_attendee_details`, `action_guest_list`, `action_guest_list_details`, `action_custom_field_search`, both `action_add_adhoc_guest*`, `action_save_rfid`, check-in/undo actions; attendee detail/history templates and `printMainAttendeeLabel` / `printPlusGuestLabels` in the browser script. Plugin evidence: `src/admin.ts`, `src/checkin-actions.ts`, `src/cms.ts`, `src/custom-fields.ts`, `src/labels.ts`, `src/qr-links.ts`, `src/permissions.ts`, `src/public.ts`, and corresponding `views/`.

## Implementation sequence

### 1. Correct lookup completeness and attendance calculations — high priority

- Paginate event-related lists and guest/search reads. Prefer pointer-filtered/multi-pointer CMS queries and bounded batches over fetching all pages globally or unbounded per-list concurrency.
- Change external-code lookup to collect all exact `qrcode`/`barcode` matches, deduplicate by guest identity and retain list context. Zero matches returns a helpful result; one opens the guest; multiple render a grouped selection screen without mutating any guest.
- Centralize statistics using parsed main/companion/session entries. Keep unique people, check-in operations, and available capacity as separately named values. Count session attendance separately; never assume every companion arrived because the main attendee did.
- Add RSVP status and session summaries to event/list views using the same shared aggregation.
- Acceptance: duplicate codes within/across lists are all selectable; a match after guest/list 500 is found; one checked-in main plus three absent companions reports one attendee; a session-only entry does not mark main/companions present; repeated main admissions and unique-person totals remain distinct; undo updates totals.

Targets: `src/checkin-actions.ts`, `src/cms.ts`, `src/admin.ts`, new scan-results template/section, event/list dashboard sections, focused domain and route tests.

### 2. Restore keyboard-reader search behavior — high priority

- Route normal event/list search through code resolution before text search, with the current event/list bounds preserved. Custom-field input must continue searching values rather than treating a numeric field value as a guest barcode.
- Add reusable browser behavior to the relevant search/manual-scan forms: focus/select on entry and browser Back, restore focus after background clicks, respect other interactive controls, freeze submitted values and block repeat submissions while navigation is pending.
- Use the same submission guard for camera and keyboard entry; camera currently calls `form.submit()`, bypassing submit listeners, so adding a listener alone is insufficient.
- Open a single complete normal text result directly, as legacy does. Never redirect based on an incomplete/truncated result set.
- Acceptance: keyboard reader plus Enter works on event, list and results pages; two scans during navigation submit once; background clicks restore readiness without stealing focus from other controls; Back resets submission state; camera and keyboard resolve the same codes.

Targets: `src/admin.ts`, `views/assets/js/kiosk.js`, `views/assets/js/event-dashboard.js` or a small shared reader asset, relevant sections and browser tests. Declare any new admin asset and refresh approved SRI hashes through the existing manifest/host workflow.

### 3. Restore RFID operation — high priority

- Implement autofocus, Enter submission, and the legacy 500 ms idle fallback for `00` and uppercase `E` prefixes. These prefixes trigger fallback; they are not exclusive validation formats.
- Use one in-flight guard across button, Enter and idle callbacks; freeze the input, recover on failure, and cancel timers when navigating/replacing the guest view.
- Restore the successful save → main check-in → main-label printing workflow, respecting main capacity and avoiding duplicate state/print jobs when Enter and timer race. Print failure must not undo a successful check-in.
- Keep the current barcode storage mapping initially, but detect an occupied different barcode and show it before replacement. A dedicated RFID field requires coordinated Events schema/API agreement, not a plugin-only hidden field.
- Acceptance: `00…` and `E…` readers work without Enter, arbitrary nonempty manual values work with Enter, racing triggers save/check in once, failure allows retry, existing barcode replacement is explicit, and disabled RFID events expose no pairing action.

Targets: kiosk guest form/script, `performGuestAction`, `saveRfid`, activity logging, browser fake-timer tests and route tests.

### 4. Restore companion identity, QR context and printing — medium priority

- Normalize stored companion data from current Events fields and supported legacy `plus_guest_details`, `plus_guest_names` and `latest_response` values. Preserve slot indexes, including blank/sparse names; do not collapse indexes when filtering names.
- Carry the verified QR's main/companion identity into guest detail. Validate companion index against capacity and highlight the intended companion before staff act.
- Use named companions and organizations in the UI, search-result context and badge tokens; use the same index for check-in/undo and companion QR codes.
- Print the affected attendee's labels after an action, rather than printing all templates with the main guest's identity after every companion/session check-in.
- Acceptance: sparse companion data keeps its original slot; scanning companion 2 highlights companion 2; invalid slots show a clear message; checking in one companion does not check in the main attendee; that companion's printed badge contains their identity and correct QR.

Targets: shared companion reader, `src/admin.ts`, `src/labels.ts`, `src/qr-links.ts`, kiosk guest/label assets and focused tests.

### 5. Restore attendee information and selected-field search — medium priority

- Show job title, phone, check-in remark, RSVP custom answers, main count/capacity, per-attendee/session timestamps and a reverse-chronological activity view from `response`.
- Read supported legacy response bags beyond `admin`, including `walk-in`; define precedence for conflicting bags using the Events response contract. Preserve valid numeric zero values.
- Verify host search coverage for custom values, multilingual names, remarks, job titles and companion names/organizations with realistic fixtures. If absent from generic `q`, use a supported CMS structured query or a deliberately bounded paginated field scan; do not silently discard correct CMS text matches with a second substring filter.
- Keep selected-field search independent of generic text candidate coverage. Specify exact versus substring matching deliberately: exact normalized scalar matching is the closest legacy default, particularly for numeric identifiers.
- Acceptance: guest detail displays imported custom answers and remarks; numeric 0 is searchable; value 12 is not confused with 112 under exact matching; legacy walk-in response bags work; historical undo stays visible in activity.

Targets: `src/custom-fields.ts`, `src/admin.ts`, kiosk guest section and locales. Host changes, if necessary, belong in a separate CMS change.

### 6. Restore full walk-in registration — medium priority

- First restore job title and phone in both shipped forms and payloads; use the existing Events-owned guest fields.
- Add prefix, preferred language, Chinese names and declared custom fields after verifying target schema support. Mark type as walk-in and append registration activity.
- Offer register-only, check in main, and check in main plus companions explicitly; use shared check-in helpers so audit and capacity rules stay consistent.
- Preserve Events ownership of the default Adhoc list. Give staff an actionable setup path when absent; add list-scoped registration only through a validated event/list route if restoring that workflow.
- Restore photo upload/capture only through supported CMS media storage and approved camera/assets, as a separate dependent task. Do not copy legacy filesystem writes.
- Acceptance: submitted job title/phone survive and appear in detail/badges; custom required fields validate; registration-only creates no check-in; main-plus-companions creates the exact requested states and audit; missing default list has a useful recovery path.

Targets: `WalkInInput` / `createWalkInGuest`, `kioskAdhocGuest`, dashboard/scan forms, locales and Events/schema/media integration where needed.

### 7. Resolve access and undo policy differences — separate explicit product decisions

- Keep current CMS login architecture as the default. Do not automatically reintroduce anonymous/passcode access or legacy sessions.
- Decide whether legacy event-specific allowed users/owner access is still required. If yes, map actual CMS identities and roles and apply it consistently to read/mutation routes; do not copy legacy role names blindly.
- Decide whether `allow_checkin=no` permits a staff override. Enforce the selected behavior across manual, kiosk, walk-in and QR paths, with visible UI state.
- If whole-guest undo is still operationally needed, expose it as a clearly labelled confirmed action, define its session scope, preserve response history and keep existing targeted undo controls.
- Acceptance: role/event/list policy tests cover every mutation path; whole-guest undo retains immutable history; targeted undo preserves unrelated main/companion/session entries.

Targets: `src/permissions.ts`, admin/public actions, shared undo logic and permission tests. These policy choices do not block work packages 1–6.

### 8. Update documentation and run integrated verification

- Correct README descriptions of public passcode kiosk URLs, tenant/signing configuration and supported features against current code. The kiosk is under `/admin/plugins/checkin/kiosk/...`; public `/kiosk/...` is intentionally rejected and tested.
- Keep the shared CMS `event` / `mail_list` / `guest` / `label` model and message-based check-in convention unless a coordinated migration explicitly changes them.
- Add realistic compatibility fixtures before claiming legacy-data parity: old list/guest IDs, named companion messages/guest IDs, separate session records, multiple response bags, existing RFID/barcodes and multilingual values. Unknown legacy messages currently fall back to main check-ins, so raw history import needs deliberate normalization.
- Run focused tests, the full suite and typecheck after each work package. Browser tests should cover behavior and races, rather than only source-string assertions.
- Smoke-test CMS role enforcement, camera permission/CSP, host navigation and Back behavior, at least one real RFID reader, main/companion labels, and USB/relay output. Reapprove changed assets as needed before deployment.

## Deliberate exclusions and remaining uncertainty

- Standalone legacy login/session pages, per-list SQLite storage and ImageFly are platform replacements, not missing check-in features to copy back.
- Current printer transport/settings, compact EAI decoding, list-detail views, custom-field UI and bulk companion actions already exist. Retain them and close the specific gaps above.
- Search indexing, real migrated data shape, legacy-to-CMS ID continuity and hardware output remain integration questions. They are not established by the 61 passing unit/route tests.
- Recommended first delivery: work packages 1–3 (correct guest selection, accurate counts, scanner/RFID reliability). Follow with 4–6 (identity, details, registration); resolve 7 independently and finish 8 with each release.
