import { signedCmsFetch } from '@lionrockjs/worker-cms-plugin';
// ============================================================
// Check-in plugin's CMS bridge.
//
// Shared Plugin API client/types and neutral lect readers live in
// @lionrockjs/worker-cms-plugin. This file adds only the check-in-specific
// helpers that read data shaped by cms-plugin-events' blueprint (event,
// mail_list, guest, label) without depending on that plugin's source.
// ============================================================

import {
  attr,
  blocks,
  items,
  pointer,
  localized,
  type CmsClientEnv,
  type CmsPage,
  type CmsPageInput,
  CmsApiError,
  CmsNotConfiguredError,
} from '@lionrockjs/worker-cms-plugin';
import {
  withCredits,
  type CmsCreditMethods,
} from '@lionrockjs/worker-cms-plugin-decorator-credits';
import { PageRefClient } from './page-ref';

import { checkins, parseCheckinEntry, maxMainCheckins, plusGuestsCap } from './checkin-state';
export { checkins } from './checkin-state';

/** Manifest id — must equal MANIFEST.id and the CMS-registered plugin id. */
export const PLUGIN_ID = 'checkin';

export {
  CmsApiError,
  CmsNotConfiguredError,
  attr,
  blocks,
  items,
  localized,
  pointer,
  type CmsPage,
  type CmsClientEnv,
  type CmsPageInput,
};

/** The host-signed `acting_token` of the user behind an admin request, or null. */
export function actingToken(request: Request): string | null {
  try {
    const user = JSON.parse(request.headers.get('x-cms-user') ?? '') as { acting_token?: unknown } | null;
    return typeof user?.acting_token === 'string' && user.acting_token ? user.acting_token : null;
  } catch {
    return null;
  }
}

/** The CMS sends *** for a name it hides from this plugin or from the signed-in user. */
export const isHiddenGuest = (guest: CmsPage): boolean => guest.name === '***';

export class CmsClient extends PageRefClient {
  declare credits: CmsCreditMethods['credits'];
  declare creditQuote: CmsCreditMethods['creditQuote'];
  declare chargeCredits: CmsCreditMethods['chargeCredits'];
  declare refundCredits: CmsCreditMethods['refundCredits'];
  declare reportCreditUsage: CmsCreditMethods['reportCreditUsage'];

  private readonly cmsUrl: string;
  private readonly pluginSecret: string;
  private readonly actingHeaders: Record<string, string>;

  /** `actingToken` is the host's signed proof of the signed-in user. The CMS
   * shows real guest details, and lets a search match fields labelled as PII, only
   * when it names one who may see them. `partialNames` asks for names like
   * `J*** Ex***e`, for pages anyone with the link can open. */
  constructor(env: CmsClientEnv, actingToken?: string | null, partialNames = false, serviceToken?: string) {
    const actingHeaders: Record<string, string> = {
      ...(actingToken ? { 'x-acting-user-token': actingToken } : {}),
      ...(partialNames ? { 'x-mask-style': 'partial' } : {}),
    };
    if (actingToken && serviceToken) throw new TypeError('acting_context_conflict');
    super({
      serviceToken,
      cmsUrl: env.CMS_URL, pluginSecret: env.PLUGIN_SECRET, pluginId: PLUGIN_ID,
      // Every call carries the plugin secret, so a redirect is never followed.
      fetcher: (input, init) => signedCmsFetch(env.PLUGIN_SECRET, input, {
        ...init, redirect: 'manual', headers: { ...init?.headers as Record<string, string>, ...actingHeaders },
      }),
    });
    this.actingHeaders = actingHeaders;
    this.cmsUrl = String(env.CMS_URL ?? '').replace(/\/+$/, '');
    this.pluginSecret = String(env.PLUGIN_SECRET ?? '');
    return withCredits(this);
  }

  async listByPointerValues(
    pageType: string,
    pointerKey: string,
    pointerValues: Array<number | string>,
    opts: { q?: string; limit?: number; offset?: number } = {},
  ): Promise<{ pages: CmsPage[]; total: number }> {
    const values = pointerValues.map(String).filter(Boolean).filter((value, index, all) => all.indexOf(value) === index);
    if (values.length === 0) return { pages: [], total: 0 };

    const params = new URLSearchParams({
      page_type: pageType,
      pointer_key: pointerKey,
      pointer_values: values.join(','),
    });
    if (opts.q) params.set('q', opts.q);
    if (opts.limit != null) params.set('limit', String(opts.limit));
    if (opts.offset != null) params.set('offset', String(opts.offset));

    const path = `/pages?${params.toString()}`;
    const response = await signedCmsFetch(this.pluginSecret, `${this.cmsUrl}/__cms${path}`, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'x-plugin-id': PLUGIN_ID,
        ...this.actingHeaders,
      },
    });
    if (!response.ok) throw new CmsApiError(response.status, await cmsErrorCode(response), 'GET', path);
    return response.json() as Promise<{ pages: CmsPage[]; total: number }>;
  }

  /** List pages annotated with the CMS's current live/published state. */
  async listWithLiveStatus(
    pageType: string,
    opts: { parentId?: number; limit?: number; offset?: number } = {},
  ): Promise<{ pages: Array<CmsPage & { isPublished?: boolean }>; total: number }> {
    const params = new URLSearchParams({ page_type: pageType, include_live_status: '1' });
    if (opts.parentId != null) params.set('parent_id', String(opts.parentId));
    if (opts.limit != null) params.set('limit', String(opts.limit));
    if (opts.offset != null) params.set('offset', String(opts.offset));
    const path = `/pages?${params.toString()}`;
    const response = await signedCmsFetch(this.pluginSecret, `${this.cmsUrl}/__cms${path}`, {
      method: 'GET',
      redirect: 'manual',
      headers: { 'x-plugin-id': PLUGIN_ID, ...this.actingHeaders },
    });
    if (!response.ok) throw new CmsApiError(response.status, await cmsErrorCode(response), 'GET', path);
    return response.json() as Promise<{ pages: Array<CmsPage & { isPublished?: boolean }>; total: number }>;
  }
}

async function cmsErrorCode(response: Response): Promise<string> {
  const text = await response.text().catch(() => '');
  if (!text) return 'error';
  try {
    const body = JSON.parse(text) as { error?: unknown };
    return typeof body.error === 'string' && body.error ? body.error : 'error';
  } catch {
    return text.replace(/\s+/g, ' ').trim().slice(0, 160) || 'error';
  }
}

/** Read all pages using the actual returned page size, including host-capped pages. */
export async function listAllPages<T extends CmsPage>(read: (offset: number) => Promise<{ pages: T[]; total: number }>): Promise<T[]> {
  const pages: T[] = [];
  let offset = 0;
  while (true) {
    const result = await read(offset);
    pages.push(...result.pages);
    offset += result.pages.length;
    if (offset >= result.total) return pages;
    // Never present a truncated response as a complete guest list.
    if (!result.pages.length) throw new Error('CMS returned an incomplete page collection');
  }
}

/** Event membership is a pointer, not a page parent. */
export async function listByEvent(cms: CmsClient, pageType: string, eventId: number): Promise<CmsPage[]> {
  const pages = await listAllPages((offset) => cms.list(pageType, {
    pointer: { key: 'event', value: eventId }, limit: 500, offset,
  }));
  const matches: CmsPage[] = [];
  for (const page of pages) if (await cms.pointsTo(page, 'event', eventId)) matches.push(page);
  return matches;
}

export interface GuestListSummary {
  guest_count: number;
  guest_total: number;
  checked_in_count: number;
  checked_in_total: number;
  main_checkins: number;
  plus_checkins: number;
  unique_main: number;
  unique_plus: number;
  confirmed: number;
  declined: number;
  unconfirmed: number;
  not_sent: number;
  sessions: Record<string, { checkins: number; guests: number }>;
}

export function emptyGuestListSummary(): GuestListSummary {
  return {
    guest_count: 0, guest_total: 0, checked_in_count: 0, checked_in_total: 0,
    main_checkins: 0, plus_checkins: 0, unique_main: 0, unique_plus: 0,
    confirmed: 0, declined: 0, unconfirmed: 0, not_sent: 0, sessions: {},
  };
}

/** Admissions, unique attendees, RSVP records and sessions are separate totals. */
export function computeGuestListSummary(guests: CmsPage[]): GuestListSummary {
  const summary = emptyGuestListSummary();
  for (const guest of guests) {
    summary.guest_count += 1;
    summary.guest_total += maxMainCheckins(guest) + plusGuestsCap(guest);
    const status = attr(guest.lect, 'status').toLowerCase();
    if (status === 'confirmed') summary.confirmed += 1;
    else if (status === 'declined' || status === 'decline') summary.declined += 1;
    else if (status === 'unconfirmed') summary.unconfirmed += 1;
    else summary.not_sent += 1;

    let main = 0;
    const plus = new Set<number>();
    const sessions = new Set<string>();
    for (const entry of checkins(guest.lect)) {
      const parsed = parseCheckinEntry(String(entry.message ?? ''));
      if (parsed.kind === 'main') main += 1;
      else if (parsed.kind === 'plus') {
        summary.plus_checkins += 1;
        plus.add(parsed.index);
      } else {
        const totals = summary.sessions[parsed.sessionId] ??= { checkins: 0, guests: 0 };
        totals.checkins += 1;
        sessions.add(parsed.sessionId);
      }
    }
    for (const id of sessions) summary.sessions[id].guests += 1;
    summary.main_checkins += main;
    summary.unique_main += main > 0 ? 1 : 0;
    summary.unique_plus += plus.size;
    if (main > 0 || plus.size > 0) summary.checked_in_count += 1;
  }
  summary.checked_in_total = summary.main_checkins + summary.plus_checkins;
  return summary;
}

/**
 * True for the auto-managed "Adhoc" list cms-plugin-events creates per event
 * (src/rsvp.ts `isAdhocList`/`ensureAdhocGuestList`). Matched the exact same
 * way that plugin matches it — case-insensitive, trimmed name `"adhoc"` —
 * since check-in walk-ins should land in the same list admin-triggered adhoc
 * guests do.
 */
export function isAdhocGuestList(list: CmsPage): boolean {
  return list.page_type === 'mail_list' && list.name.trim().toLowerCase() === 'adhoc';
}
