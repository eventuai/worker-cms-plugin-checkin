// What the plugin writes and prints names pages by uuid on a CMS that supports it.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from './signed-worker';
import { compactCheckinCode, resolveCheckinCode } from '../src/qr-links';
import { cmsDouble, page, uuidOf } from './cms-double';

const VIEWS = { fetch: async (input: RequestInfo | URL) => {
  const { pathname } = new URL(input instanceof Request ? input.url : input);
  return readFile(fileURLToPath(new URL(`../views${pathname}`, import.meta.url).href), 'utf8').then((body) => new Response(body), () => new Response('', { status: 404 }));
} } as unknown as Fetcher;
// The answer about uuids is kept per CMS, so each kind of CMS has its own address.
const env = { VIEWS, CMS_URL: 'https://uuids.test', PLUGIN_SECRET: 'shared', EVENTS_PLUGIN_SECRET: 'events-secret' };
const old = { ...env, CMS_URL: 'https://old.test' };
const plugin = worker as { fetch(request: Request, env: unknown): Promise<Response> };
const admin = (path: string, to: object, form?: Record<string, string>) => plugin.fetch(new Request(`https://checkin.test/__plugin/admin/${path}`, {
  method: form ? 'POST' : 'GET', body: form ? new URLSearchParams(form) : undefined, headers: { 'x-plugin-secret': 'shared' },
}), to);

const label = { ...page(60, 'label', { frame: { svg: '<svg><text>{{checkin_qrcode}}</text></svg>' } }, 7), isPublished: true };
function setup(protocol: () => Response) {
  return cmsDouble([
    page(7, 'event'), { ...page(12, 'mail_list', { _pointers: { event: '7' } }), name: 'Adhoc' }, label,
    page(34, 'guest', { _pointers: { event: '7', mail_list: '12' } }, 12),
  ], (url) => url.pathname.endsWith('/protocol') ? protocol() : undefined);
}
const uuids = () => Response.json({ version: 1, modules: ['pages', 'uuids'] });
const missing = () => new Response('not found', { status: 404 });
const badge = async (to: object) => (await (await admin('kiosk/7/guests/34/badge', to)).text()).replace(/<[^>]*>/g, '');
/** The same value is in test/uuid-writes.test.ts of the events plugin. */
const CODE = 'EAU0190F3A27C1E7B3A9C4D000000000034:M:4DC0F9E9412F848D';
afterEach(() => vi.unstubAllGlobals());

describe('the code on a badge', () => {
  it('names the guest by uuid, as the events plugin does, and can be scanned', async () => {
    setup(uuids);
    expect(await badge(env)).toBe(CODE);
    expect(await resolveCheckinCode(CODE, 'events-secret')).toEqual({ kind: 'main', listId: null, guestId: uuidOf(34) });
    const guest = await (await admin('kiosk/7/guests/34?json=1', env)).json() as { data: { labelTokens: string } };
    expect(JSON.parse(guest.data.labelTokens).checkin_qrcode).toBe(CODE);
  });

  it('is the old one on a CMS without uuids, or without the key', async () => {
    setup(missing);
    expect(await badge(old)).toBe(compactCheckinCode(12, 34));
    setup(uuids);
    expect(await badge({ ...env, EVENTS_PLUGIN_SECRET: undefined })).toBe(compactCheckinCode(12, 34));
  });

  it('never keeps door staff from a guest', async () => {
    setup(() => new Response('', { status: 503 }));
    const response = await admin('kiosk/7/guests/34?json=1', { ...env, CMS_URL: 'https://down.test' });
    expect(response.status).toBe(200);
    expect((await response.json() as { data: { guestId: number } }).data.guestId).toBe(34);
  });
});

it.each([['a CMS with uuids', env, uuids, uuidOf(12)], ['an old CMS', old, missing, '12']] as const)('adds a walk-in guest on %s', async (_name, to, protocol, list) => {
  const cms = setup(protocol);
  await admin('kiosk/7/adhoc-guest', to, { name: 'Ada' });
  expect(cms.writes[0].body).toMatchObject({ page_type: 'guest', page_id: 12, lect: { _pointers: { mail_list: list } } });
});
