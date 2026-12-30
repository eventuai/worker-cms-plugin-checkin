// Links, pointers and printed codes may name a page by id or by uuid.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from './signed-worker';
import { signPayload } from '../src/crypto';
import { compactCheckinCode, resolveCheckinCode } from '../src/qr-links';
import { cmsDouble, FORMS, page, uuidOf } from './cms-double';

const KEY = 'events-secret';
const VIEWS = { fetch: async (input: RequestInfo | URL) => {
  const { pathname } = new URL(input instanceof Request ? input.url : input);
  return readFile(fileURLToPath(new URL(`../views${pathname}`, import.meta.url).href), 'utf8').then((body) => new Response(body), () => new Response('', { status: 404 }));
} } as unknown as Fetcher;
const env = { SERVICE_TOKEN_CHECKIN: 'c'.repeat(43), VIEWS, CMS_URL: 'https://cms.test', PLUGIN_SECRET: 'shared', EVENTS_PLUGIN_SECRET: KEY };
const plugin = worker as { fetch(request: Request, env: unknown): Promise<Response> };

const admin = (path: string, form?: Record<string, string>) => plugin.fetch(new Request(`https://checkin.test/__plugin/admin/${path}`, {
  method: form ? 'POST' : 'GET', body: form ? new URLSearchParams(form) : undefined, headers: { 'x-plugin-secret': 'shared' },
}), env);
const scan = async (code: string, event = '7') => (await admin(`kiosk/${event}/scan`, { code })).headers.get('location');
const json = async (path: string) => (await (await admin(`${path}${path.includes('?') ? '&' : '?'}json=1`)).json() as { data: any }).data;

/** The printed code that names a guest by uuid. */
async function printedCode(guestUuid: string, marker = 'M', key = KEY): Promise<string> {
  const signature = (await signPayload(key, `checkin:${guestUuid}:${marker}`)).slice(0, 16);
  return `EAU${guestUuid.replaceAll('-', '')}:${marker}:${signature}`.toUpperCase();
}

const GUEST_HREF = '/admin/plugins/checkin/kiosk/7/guests/34';
/** Two events, each with a list and a guest. */
function setup(ref: (id: number) => string) {
  return cmsDouble([
    page(7, 'event'), page(8, 'event'),
    page(12, 'mail_list', { _pointers: { event: ref(7) } }), page(13, 'mail_list', { _pointers: { event: ref(8) } }),
    page(34, 'guest', { plus_guests: '2', _pointers: { event: ref(7), mail_list: ref(12) } }, 12),
    page(35, 'guest', { _pointers: { mail_list: ref(12) } }),
    page(36, 'guest', { _pointers: { event: ref(8), mail_list: ref(13) } }, 13),
  ]);
}
afterEach(() => vi.unstubAllGlobals());

describe.each(FORMS)('pages named by %s', (_name, ref) => {
  it('checks in from a signed link', async () => {
    const cms = setup(ref);
    for (const [text, message] of [[`${ref(12)}.${ref(34)}`, 'main'], [`${ref(12)}.${ref(34)}.1`, 'plus guest 2']]) {
      const path = `/checkin/${text.split('.').join('/')}/${await signPayload(KEY, text)}`;
      const response = await plugin.fetch(new Request(`https://checkin.test${path}`, { method: 'POST' }), env);
      expect(response.status).toBe(200);
      expect(cms.writes.at(-1)!.path).toBe('/pages/34');
      expect(cms.writes.at(-1)!.body.lect.checkin.at(-1).message).toContain(message);
    }
  });

  it('refuses a signed link to a guest of another list', async () => {
    setup(ref);
    const text = `${ref(12)}.${ref(36)}`;
    const path = `/checkin/${text.replace('.', '/')}/${await signPayload(KEY, text)}`;
    expect((await plugin.fetch(new Request(`https://checkin.test${path}`), env)).status).toBe(404);
  });

  it('scans link tokens, old printed codes and new printed codes', async () => {
    setup(ref);
    const token = `${ref(12)}.${ref(34)}`;
    expect(await scan(`${token}.${await signPayload(KEY, token)}`, ref(7))).toBe(GUEST_HREF);
    expect(await scan(compactCheckinCode(12, 34), ref(7))).toBe(GUEST_HREF);
    expect(await scan(await printedCode(uuidOf(34)), ref(7))).toBe(GUEST_HREF);
    expect(await scan(await printedCode(uuidOf(34), '1'), ref(7))).toBe(`${GUEST_HREF}?plus_index=1`);
    expect(await scan(await printedCode(uuidOf(36)), ref(7))).toBeNull(); // another event
  });

  it('shows the event, its lists and its guests', async () => {
    setup(ref);
    expect((await json(`events/${ref(7)}/lists/${ref(12)}`)).guests.map((guest: { id: number }) => guest.id)).toEqual([34, 35]);
    expect(JSON.stringify(await json(`events/${ref(7)}/all-guests`))).toMatch(/guest 34.*guest 35/);
    expect(JSON.stringify(await json(`events/${ref(7)}/all-guests`))).not.toContain('guest 36');
    expect((await json(`kiosk/${ref(7)}/search?q=guest`)).guests.map((guest: { id: number }) => guest.id)).toEqual([34, 35]);
    expect((await json(`kiosk/${ref(7)}/guests/${ref(34)}`)).guestId).toBe(34);
    expect((await admin(`events/${ref(8)}/lists/${ref(12)}`)).headers.get('x-cms-title')).not.toContain('mail_list 12');
    expect((await json(`kiosk/${ref(8)}/guests/${ref(34)}`)).guestId).toBeUndefined(); // another event
  });

  it('checks in from the list search', async () => {
    const cms = setup(ref);
    expect((await admin(`rsvp/${ref(12)}/guests/${ref(34)}/checkin`, {})).status).toBe(302);
    expect(cms.writes.at(-1)!.path).toBe('/pages/34');
    expect((await admin(`rsvp/${ref(12)}/guests/${ref(36)}/checkin`, {})).status).toBe(404);
  });
});

describe('printed codes that name the guest by uuid', () => {
  it('names the guest, in either case', async () => {
    const code = await printedCode(uuidOf(34));
    const guest = { kind: 'main', listId: null, guestId: uuidOf(34) };
    expect(await resolveCheckinCode(code, KEY)).toEqual(guest);
    expect(await resolveCheckinCode(code.toLowerCase(), KEY)).toEqual(guest);
    expect(await resolveCheckinCode(await printedCode(uuidOf(34), '0'), KEY)).toEqual({ ...guest, kind: 'plus', index: 0 });
  });

  it('refuses one that was changed, made with another key, or cannot be checked', async () => {
    const code = await printedCode(uuidOf(34));
    expect(await resolveCheckinCode(code.replace(':M:', ':0:'), KEY)).toBeNull();
    expect(await resolveCheckinCode(code.replace('000034', '000035'), KEY)).toBeNull();
    expect(await resolveCheckinCode(await printedCode(uuidOf(34), 'M', 'other'), KEY)).toBeNull();
    expect(await resolveCheckinCode(code, undefined)).toBeNull();
  });

  it('is never used as search text when it is wrong', async () => {
    const cms = setup(String);
    cms.find(34)!.lect.barcode = await printedCode(uuidOf(34), 'M', 'other');
    expect(await scan(cms.find(34)!.lect.barcode)).toBeNull();
  });
});

it('treats a uuid as unknown on a CMS that does not know uuids', async () => {
  setup(String);
  const known = globalThis.fetch;
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => /pages\/[0-9a-f]+-/.test(input) ? Response.json({ error: 'invalid_id' }, { status: 400 }) : known(input, init));
  const text = `${uuidOf(12)}.${uuidOf(34)}`;
  const path = `/checkin/${text.replace('.', '/')}/${await signPayload(KEY, text)}`;
  expect((await plugin.fetch(new Request(`https://checkin.test${path}`), env)).status).toBe(404);
  expect((await json(`kiosk/${uuidOf(7)}/scan`)).message).toBe('Event not found.');
});

it('requires a scoped grant after validating a QR code and never sends it on public reads', async () => {
  const cms = setup(String);
  const path = '/checkin/12/34/' + await signPayload(KEY, '12.34');
  const submit = () => new Request('https://checkin.test' + path, { method: 'POST' });
  expect((await plugin.fetch(submit(), { ...env, SERVICE_TOKEN_CHECKIN: '' })).status).toBe(503);
  expect(cms.writes).toHaveLength(0);
  expect((await plugin.fetch(submit(), env)).status).toBe(200);
  expect(cms.writes).toHaveLength(1);
  for (const [, init] of vi.mocked(fetch).mock.calls) {
    expect(new Headers(init?.headers).get('x-cms-service-token')).toBe(
      init?.method === 'PUT' || init?.method === 'PATCH' ? env.SERVICE_TOKEN_CHECKIN : null);
  }
});
