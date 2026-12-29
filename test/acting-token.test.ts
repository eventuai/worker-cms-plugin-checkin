import { afterEach, expect, it, vi } from 'vitest';
import { actingToken, CmsClient } from '../src/cms';
import { searchGuests } from '../src/checkin-actions';

const SIGNED_IN = JSON.stringify({ id: 7, role: 'editor', acting_token: 'v1.7.9.1900000000.mac' });
const request = (user?: string) => new Request('https://plugin.test/__plugin/admin', { headers: user === undefined ? {} : { 'x-cms-user': user } });
const calls: Array<{ url: string; init: RequestInit; headers: Headers }> = [];
const stub = (body: unknown = { pages: [], total: 0, sealed: false }) => {
  calls.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    calls.push({ url: String(input), init, headers: new Headers(init.headers) });
    return Response.json(body);
  }));
};
afterEach(() => vi.unstubAllGlobals());

it('reads the signed token only from a well-formed user header', () => {
  expect(actingToken(request(SIGNED_IN))).toBe('v1.7.9.1900000000.mac');
  for (const user of [undefined, '', 'null', '{', '{"acting_token":5}', '{"id":7}']) expect(actingToken(request(user))).toBeNull();
});

it('proves the user to the CMS on every call, and never follows a redirect', async () => {
  const env = { CMS_URL: 'https://cms.test', PLUGIN_SECRET: 'secret' };
  for (const token of ['token', undefined]) {
    stub();
    const cms = new CmsClient(env, token);
    await searchGuests(cms, 3, 'jane');
    await cms.listByPointerValues('guest', 'mail_list', [3]);
    await cms.listWithLiveStatus('label');
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call.headers.get('x-acting-user-token')).toBe(token ?? null);
      expect(call.headers.get('x-plugin-secret')).toBeNull();
    expect(call.headers.get('x-cms-signature')).toMatch(/^v1=/);
      expect(call.init.redirect).toBe('manual');
    }
  }
});
