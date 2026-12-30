// The CMS sends *** for guest details until an administrator approves
// `reveal:guest`, and for any user who may not reveal personal data.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import worker from './signed-worker';
import manifest from '../src/manifest.json';
import { signPayload } from '../src/crypto';
import { renderView } from '../src/templates/liquid';

const VIEWS = { fetch: async (input: RequestInfo | URL) => {
  const { pathname } = new URL(input instanceof Request ? input.url : input);
  // This snippet is the CMS's own; what it draws does not matter here.
  if (pathname === '/snippets/color-tag-picker.liquid') return new Response('');
  return readFile(fileURLToPath(new URL(`../views${pathname}`, import.meta.url).href), 'utf8').then((body) => new Response(body), () => new Response('', { status: 404 }));
} } as unknown as Fetcher;
const env = { SERVICE_TOKEN_CHECKIN: 'c'.repeat(43), VIEWS, CMS_URL: 'https://cms.test', PLUGIN_SECRET: 'shared-secret', EVENTS_PLUGIN_SECRET: 'events-secret' };
const plugin = worker as { fetch(request: Request, env: unknown): Promise<Response> };
const NOTICE = 'badges cannot be printed';

type Call = { method: string; path: string; headers: Headers; body: any };
let calls: Call[];
function stub(name: string): void {
  calls = [];
  const lect = { _pointers: { mail_list: '12' }, email: name === '***' ? '***' : 'ada@example.com', organization: 'Engines', barcode: 'TAG-1',
    checkin: [{ status: 'checked-in', date: '2026-12-01T09:00:00Z', message: 'main attendee checked-in from kiosk' }] };
  const pages = [
    { id: 7, page_type: 'event', name: 'Launch', lect: {} },
    { id: 12, page_type: 'mail_list', name: 'VIP', page_id: null, lect: { _pointers: { event: '7' } } },
    { id: 34, page_type: 'guest', name, page_id: 12, lect },
    { id: 35, page_type: 'guest', name, page_id: 12, lect: { ...lect, checkin: [] } },
    { id: 50, page_type: 'label', name: 'Badge', page_id: 7, isPublished: true, lect: { frame: { svg: '<svg><text>{{name}}</text></svg>' } } },
  ];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const path = url.pathname.replace('/__cms', '');
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push({ method: init.method ?? 'GET', path, headers: new Headers(init.headers), body });
    if (path === '/protocol') return Response.json({ version: 1, security: { version: 1, capabilities: ['scoped-service-identity'] } });
    const id = Number(path.split('/')[2]);
    if (id) {
      const page = pages.find((candidate) => candidate.id === id);
      return Response.json({ page: body ? { ...page, lect: { ...page?.lect, ...body.lect } } : page });
    }
    const found = pages.filter((page) => page.page_type === url.searchParams.get('page_type'));
    return Response.json({ pages: found, total: found.length });
  }));
}
const admin = (path: string, form?: Record<string, string>) => plugin.fetch(new Request(`https://checkin.test/__plugin/admin/${path}`, {
  method: form ? 'POST' : 'GET', body: form ? new URLSearchParams(form) : undefined,
  headers: { 'x-plugin-secret': 'shared-secret', 'x-cms-user': JSON.stringify({ id: 7, role: 'event-helper', acting_token: 'signed' }) },
}), env);
async function text(response: Response): Promise<string> {
  const view = response.headers.get('x-cms-view-path');
  return view ? renderView(VIEWS, view, await response.json() as Record<string, unknown>) : response.text();
}
afterEach(() => vi.unstubAllGlobals());

it('asks for real guest details only', () => {
  expect(manifest.capabilities).toEqual(['reveal:guest']);
});

it.each(['events/7', 'events/7/all-guests', 'events/7/lists/12', 'rsvp/12/guests/search?q=ada', 'kiosk/7/search?q=ada', 'kiosk/7/search?q=TAG-1', 'kiosk/7/guests/34'])(
  'says why guests are hidden on %s, and only then', async (path) => {
    stub('***');
    expect(await text(await admin(path))).toContain(NOTICE);
    stub('Ada Lovelace');
    const shown = await text(await admin(path));
    if (path !== 'events/7') expect(shown).toContain('Ada Lovelace'); // the dashboard only counts guests
    expect(shown).not.toContain(NOTICE);
  });

it('never offers or prints a badge that would say ***', async () => {
  stub('***');
  expect(await (await admin('kiosk/7/guests/34')).json()).toMatchObject({ hasLabels: false, labels: [] });
  expect((await admin('kiosk/7/guests/34/badge')).status).toBe(403);
  stub('Ada Lovelace');
  expect(await (await admin('kiosk/7/guests/34')).json()).toMatchObject({ hasLabels: true });
  expect(await (await admin('kiosk/7/guests/34/badge')).text()).toContain('Ada Lovelace');
});

it('still checks in a hidden guest, without writing the mask back', async () => {
  stub('***');
  expect((await admin('kiosk/7/guests/35/checkin-main', {})).status).toBe(302);
  const writes = calls.filter((call) => call.method !== 'GET');
  expect(writes).toHaveLength(1);
  expect(Object.keys(writes[0].body.lect).sort()).toEqual(['checkin', 'response']);
  expect(JSON.stringify(writes[0].body)).not.toContain('***');
});

it('asks for partial names on every call from a public link, and for real ones when staff are signed in', async () => {
  stub('A***a Lo***e');
  const path = `/checkin/12/35/${await signPayload('events-secret', '12.35')}`;
  for (const method of ['GET', 'POST']) {
    const response = await plugin.fetch(new Request(`https://checkin.test${path}`, { method }), env);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('A***a Lo***e');
  }
  expect(calls.some((call) => call.method === 'PUT')).toBe(true);
  for (const call of calls) {
    expect(call.headers.get('x-mask-style')).toBe('partial');
    expect(call.headers.has('x-acting-user-token')).toBe(false);
  }
  stub('Ada Lovelace');
  await admin('events/7');
  for (const call of calls) {
    expect(call.headers.has('x-mask-style')).toBe(false);
    expect(call.headers.get('x-acting-user-token')).toBe('signed');
  }
});
