import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import worker from './signed-worker';
import { CmsClient, computeGuestListSummary, listAllPages, type CmsPage } from '../src/cms';
import { formatMainMessage, formatPlusMessage, formatSessionMessage, saveRfid, RfidConflictError } from '../src/checkin-actions';
import { signPayload } from '../src/crypto';
import { renderView } from '../src/templates/liquid';

function page(id: number, page_type = 'guest', lect: Record<string, unknown> = {}, parent = 12): CmsPage {
  return { id, uuid: `u${id}`, page_type, name: `Guest ${id}`, slug: `guest-${id}`, weight: 0, start: null, end: null, timezone: null, page_id: parent, created_at: '', updated_at: '', lect };
}
const entry = (message: string) => ({ status: 'checked-in', date: '2026-11-18T00:00:00Z', message });
afterEach(() => vi.unstubAllGlobals());

describe('attendance', () => {
  it('never credits absent companions or session-only attendance to the whole party', () => {
    const result = computeGuestListSummary([
      page(1, 'guest', { plus_guests: 3, status: 'confirmed', checkin: [entry(formatMainMessage('kiosk'))] }),
      page(2, 'guest', { plus_guests: 2, checkin: [entry(formatSessionMessage('0', 'Keynote'))] }),
      page(3, 'guest', { checkin: [{}] }),
    ]);
    expect(result).toMatchObject({ guest_count: 3, guest_total: 8, checked_in_count: 1, checked_in_total: 1, unique_main: 1, unique_plus: 0, confirmed: 1, not_sent: 2, sessions: { '0': { checkins: 1, guests: 1 } } });
  });

  it('distinguishes admissions, unique people, capacity and RSVP records', () => {
    const result = computeGuestListSummary([
      page(1, 'guest', { max_main_checkin: 3, plus_guests: 2, status: 'declined', checkin: [
        entry(formatMainMessage('kiosk')), entry(formatMainMessage('qr')),
        entry(formatPlusMessage(1, 'kiosk')), entry(formatPlusMessage(1, 'qr')),
        entry(formatSessionMessage('0', 'Keynote')), entry(formatSessionMessage('0', 'Keynote')),
      ] }),
      page(2, 'guest', { status: 'unconfirmed' }),
    ]);
    expect(result).toMatchObject({ guest_total: 6, checked_in_count: 1, checked_in_total: 4, unique_main: 1, unique_plus: 1, main_checkins: 2, plus_checkins: 2, declined: 1, unconfirmed: 1, sessions: { '0': { checkins: 2, guests: 1 } } });
  });

  it('continues when the host returns fewer pages than the requested limit', async () => {
    const read = vi.fn(async (offset: number) => ({ pages: [page(offset + 1)], total: 3 }));
    expect((await listAllPages(read)).map((p) => p.id)).toEqual([1, 2, 3]);
    expect(read.mock.calls.map(([offset]) => offset)).toEqual([0, 1, 2]);
  });

  it('fails visibly rather than treating an incomplete page collection as complete', async () => {
    await expect(listAllPages(async () => ({ pages: [], total: 1 }))).rejects.toThrow('incomplete');
  });
});

const views = { fetch: async (input: RequestInfo | URL) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
  try { return new Response(await readFile(new URL(`../views${url.pathname}`, import.meta.url).pathname, 'utf8')); }
  catch { return new Response('', { status: 404 }); }
} } as Fetcher;

function setup(guests: CmsPage[], listCount = 2, eventLect: Record<string, unknown> = {}) {
  const lists = Array.from({ length: listCount }, (_, i) => page(12 + i, 'mail_list', { _pointers: { event: '7' } }));
  const event = page(7, 'event', eventLect);
  const calls: URL[] = [];
  const writes: Record<string, unknown>[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
    calls.push(url);
    if (url.pathname === '/__cms/pages') {
      const type = url.searchParams.get('page_type');
      let pages = type === 'mail_list' ? lists : type === 'guest' ? guests : [];
      if (type === 'guest') {
        const ids = (url.searchParams.get('pointer_values') || url.searchParams.get('pointer_value') || '').split(',').map(Number);
        pages = pages.filter((guest) => ids.includes(guest.page_id!));
        if (url.searchParams.get('q')) pages = pages.filter((guest) => guest.name.includes(url.searchParams.get('q')!));
      }
      const offset = Number(url.searchParams.get('offset') || 0);
      return Response.json({ pages: pages.slice(offset, offset + 500), total: pages.length });
    }
    const id = Number(url.pathname.split('/').pop());
    const found = [event, ...lists, ...guests].find((guest) => guest.id === id);
    if (found && init?.method === 'PUT') {
      const body = JSON.parse(String(init.body));
      writes.push(body);
      found.lect = { ...found.lect, ...body.lect };
    }
    return found ? Response.json({ page: found }) : new Response('', { status: 404 });
  }));
  return { calls, writes };
}

async function call(path: string, body?: URLSearchParams, roles?: string) {
  return worker.fetch(new Request(`https://checkin.test/__plugin/admin/${path}`, {
    method: body ? 'POST' : 'GET', body,
    headers: { 'x-plugin-secret': 'secret', ...(roles ? { 'x-cms-user': JSON.stringify({ role: roles }) } : {}) },
  }), { CMS_URL: 'https://cms.test', PLUGIN_SECRET: 'secret', EVENTS_PLUGIN_SECRET: 'qr-secret', VIEWS: views });
}

describe('scanner parity', () => {
  it('groups every matching guest across lists without changing any check-in', async () => {
    const { writes } = setup([page(34, 'guest', { qrcode: 'shared' }), page(35, 'guest', { barcode: 'shared' }), page(36, 'guest', { qrcode: 'shared' }, 13)]);
    const response = await call('kiosk/7/scan?json=1', new URLSearchParams({ code: 'shared' }));
    expect(response.status).toBe(200);
    const payload = await response.json() as { template: string; data: { count: number; groups: Array<{ guests: unknown[] }> } };
    expect(payload.template).toBe('scan-results');
    expect(payload.data.count).toBe(3);
    expect(payload.data.groups.map((group) => group.guests.length)).toEqual([2, 1]);
    const html = await renderView(views, '/templates/scan-results.json', payload.data);
    expect(html).toContain('/guests/36');
    expect(html).toContain('Select guest');
    expect(writes).toEqual([]);
  });

  it('finds guests after the first 500 records and lists', async () => {
    const guests = Array.from({ length: 501 }, (_, i) => page(1000 + i));
    guests.push(page(2000, 'guest', { barcode: 'last-list' }, 512));
    guests[500].lect.barcode = 'last-guest';
    const { calls } = setup(guests, 501);
    const first = await call('kiosk/7/scan', new URLSearchParams({ code: 'last-guest' }));
    expect(first.headers.get('location')).toContain('/guests/1500');
    const last = await call('kiosk/7/scan', new URLSearchParams({ code: 'last-list' }));
    expect(last.headers.get('location')).toContain('/guests/2000');
    expect(calls.some((url) => url.searchParams.get('offset') === '500')).toBe(true);
    expect(calls.filter((url) => url.searchParams.has('pointer_values')).every((url) => url.searchParams.get('pointer_values')!.split(',').length <= 100)).toBe(true);
  });

  it('accepts reader codes from normal event and list search', async () => {
    setup([page(34, 'guest', { barcode: 'ABC-123' })]);
    for (const path of ['kiosk/7/search?q=ABC-123', 'rsvp/12/guests/search?q=ABC-123']) {
      expect((await call(path)).headers.get('location')).toContain('/guests/34');
    }
  });

  it('opens one complete text result, but keeps multiple matches selectable', async () => {
    const guests = [page(34), page(35)];
    guests[0].name = 'Ada'; guests[1].name = 'Grace';
    setup(guests);
    expect((await call('kiosk/7/search?q=Ada')).headers.get('location')).toContain('/guests/34');
    expect((await call('kiosk/7/search?q=a')).headers.get('location')).toBeNull();
  });

  it('preserves companion QR index and rejects codes outside the current scope/capacity', async () => {
    setup([page(34, 'guest', { plus_guests: 2 })]);
    const signature = await signPayload('qr-secret', '12.34.1');
    const code = encodeURIComponent(`12.34.1.${signature}`);
    expect((await call(`kiosk/7/search?q=${code}`)).headers.get('location')).toContain('/guests/34?plus_index=1');
    expect((await call(`rsvp/13/guests/search?q=${code}`)).headers.get('location')).toBeNull();
    const response = await call('kiosk/7/guests/34?plus_index=1&json=1');
    const payload = await response.json() as { data: { plusGuests: Array<{ scanned: boolean }> } };
    expect(payload.data.plusGuests.map((plus) => plus.scanned)).toEqual([false, true]);
    const invalid = await signPayload('qr-secret', '12.34.9');
    expect((await call('kiosk/7/scan', new URLSearchParams({ code: `12.34.9.${invalid}` }))).headers.get('location')).toBeNull();
  });
});

describe('RFID parity', () => {
  it('pairs, checks in and records activity in one write; replay is a no-op', async () => {
    const guest = page(34, 'guest', { max_main_checkin: 3, response: [{}] });
    const { writes } = setup([guest], 1, { rfid: 'yes' });
    const first = await call('kiosk/7/guests/34/save-rfid?json=1', new URLSearchParams({ tag: 'E123' }));
    expect(await first.json()).toMatchObject({ data: { autoPrint: true, mainCheckedIn: true, rfid: 'E123' } });
    expect(writes).toHaveLength(1);
    expect(guest.lect.response).toEqual([expect.objectContaining({ status: 'rfid-paired' }), expect.objectContaining({ status: 'checked-in' })]);
    const repeat = await call('kiosk/7/guests/34/save-rfid?json=1', new URLSearchParams({ tag: 'E123' }));
    expect(await repeat.json()).toMatchObject({ data: { autoPrint: false } });
    expect(writes).toHaveLength(1);
  });

  it('requires explicit replacement and checks role/event RFID permissions', async () => {
    const guest = page(34, 'guest', { barcode: 'external-code' });
    const { writes } = setup([guest], 1, { rfid: 'yes' });
    expect((await call('kiosk/7/guests/34/save-rfid', new URLSearchParams({ tag: 'E123' }))).status).toBe(409);
    expect(writes).toEqual([]);
    expect((await call('kiosk/7/guests/34/save-rfid', new URLSearchParams({ tag: 'E123', replace_barcode: 'yes' }), 'moderator')).status).toBe(403);
    await call('kiosk/7/guests/34/save-rfid', new URLSearchParams({ tag: 'E123', replace_barcode: 'yes' }));
    expect(guest.lect.barcode).toBe('E123');
    const disabled = setup([page(34)], 1);
    await call('kiosk/7/guests/34/save-rfid', new URLSearchParams({ tag: 'E123' }));
    expect(disabled.writes).toEqual([]);
  });

  it('does not mutate the supplied guest on conflict or failed save', async () => {
    const guest = page(34, 'guest', { barcode: 'old', checkin: [entry(formatPlusMessage(0, 'kiosk'))] });
    const before = structuredClone(guest);
    const cms = new CmsClient({ CMS_URL: 'https://cms.test', PLUGIN_SECRET: 'secret' });
    await expect(saveRfid(cms, guest, 'E123')).rejects.toBeInstanceOf(RfidConflictError);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('failed', { status: 500 })));
    await expect(saveRfid(cms, guest, 'E123', true)).rejects.toThrow();
    expect(guest).toEqual(before);
  });
});
