// Core check-in domain logic. The `guest.checkin` block only has
// `@status @date @message` (cms-plugin-events blueprint) — no dedicated
// fields for "which plus guest" or "which session" — so structured check-in
// events are encoded into a parseable `message` string (see the format*/
// parseCheckinEntry pair below) instead of changing that plugin's blueprint.
//
// Every write is a full read-modify-write of the `checkin` array: the CMS
// replaces `lect` keys wholesale on update (confirmed by
// cms-plugin-events/src/rsvp.ts checkInGuest), so there is no server-side
// append.

import { attr, checkins, items, localized, listAllPages, type CmsClient, type CmsPage } from './cms';

import {
  formatMainMessage, formatPlusMessage, formatSessionMessage, parseCheckinEntry,
  mainCheckinCount, maxMainCheckins, plusCheckinCount, plusGuestsCap,
  type CheckinVia, type CheckinRecord, type ParsedCheckin,
} from './checkin-state';
export * from './checkin-state';

/**
 * Appends one active check-in and its immutable activity-log entry. The guest
 * page combines `response` and `checkin` entries into its Activity view; the
 * former must retain the historical event when the latter is later undone.
 */
export async function recordCheckin(cms: CmsClient, guest: CmsPage, message: string): Promise<CmsPage> {
  const entry: CheckinRecord = { status: 'checked-in', date: new Date().toISOString(), message };
  return cms.update(guest.id, {
    lect: {
      checkin: [...checkins(guest.lect), entry],
      response: [...activityEntries(guest), entry],
    },
  });
}

/**
 * Checks in every remaining companion slot in one CMS write. Existing main,
 * session, and companion entries are preserved; already checked-in companion
 * indexes are skipped so repeated submissions are idempotent.
 */
export async function recordAllPlusGuestCheckins(
  cms: CmsClient,
  guest: CmsPage,
  via: CheckinVia = 'kiosk',
): Promise<{ guest: CmsPage; added: number }> {
  const cap = plusGuestsCap(guest);
  const entries = Array.from({ length: cap }, (_, index) => index)
    .filter((index) => plusCheckinCount(guest, index) === 0)
    .map((index) => ({ status: 'checked-in', date: new Date().toISOString(), message: formatPlusMessage(index, via) }));
  if (entries.length === 0) return { guest, added: 0 };

  const updated = await cms.update(guest.id, {
    lect: {
      checkin: [...checkins(guest.lect), ...entries],
      response: [...activityEntries(guest), ...entries],
    },
  });
  return { guest: updated, added: entries.length };
}

/**
 * Removes the most recent active check-in matching `predicate` and adds a
 * corresponding immutable activity entry. A no-op (guest returned unchanged,
 * `removed: false`) if nothing matches.
 */
export async function undoCheckin(cms: CmsClient, guest: CmsPage, predicate: (parsed: ParsedCheckin) => boolean): Promise<{ guest: CmsPage; removed: boolean }> {
  const existing = checkins(guest.lect);
  let removeAt = -1;
  for (let i = existing.length - 1; i >= 0; i -= 1) {
    if (predicate(parseCheckinEntry(String(existing[i].message ?? '')))) {
      removeAt = i;
      break;
    }
  }
  if (removeAt === -1) return { guest, removed: false };

  const next = [...existing.slice(0, removeAt), ...existing.slice(removeAt + 1)];
  const undone = parseCheckinEntry(String(existing[removeAt].message ?? ''));
  const updated = await cms.update(guest.id, {
    lect: {
      checkin: next,
      response: [...activityEntries(guest), undoActivity(undone)],
    },
  });
  return { guest: updated, removed: true };
}

/**
 * Removes every active companion check-in in one CMS write while preserving
 * main-attendee and session state. One aggregate activity entry records the
 * bulk undo, matching the legacy kiosk audit trail.
 */
export async function undoAllPlusGuestCheckins(cms: CmsClient, guest: CmsPage): Promise<{ guest: CmsPage; removed: number }> {
  const existing = checkins(guest.lect);
  const remaining = existing.filter((entry) => parseCheckinEntry(String(entry.message ?? '')).kind !== 'plus');
  const removed = existing.length - remaining.length;
  if (removed === 0) return { guest, removed: 0 };

  const entry: CheckinRecord = {
    status: 'undo-plus-guests',
    date: new Date().toISOString(),
    message: `undid ${removed} plus guest check-in${removed === 1 ? '' : 's'} from kiosk`,
  };
  const updated = await cms.update(guest.id, {
    lect: {
      checkin: remaining,
      response: [...activityEntries(guest), entry],
    },
  });
  return { guest: updated, removed };
}

/** Excludes the empty row seeded by the response blueprint. */
function activityEntries(guest: CmsPage): Array<Record<string, unknown>> {
  return items(guest.lect, 'response').filter((entry) =>
    ['status', 'date', 'message'].some((key) => String(entry[key] ?? '').trim() !== ''),
  );
}

function undoActivity(checkin: ParsedCheckin): CheckinRecord {
  const date = new Date().toISOString();
  if (checkin.kind === 'plus') {
    return { status: 'undo-plus-guest', date, message: `undid plus guest ${checkin.index + 1} check-in from kiosk` };
  }
  if (checkin.kind === 'session') {
    return { status: 'undo-session-check-in', date, message: `undid session "${checkin.sessionName}" check-in from kiosk` };
  }
  return { status: 'undo-main-attendee', date, message: 'undid main attendee check-in from kiosk' };
}

/** Clears every check-in entry for a guest (legacy "undo all"). */
export async function undoAllCheckins(cms: CmsClient, guest: CmsPage): Promise<CmsPage> {
  return cms.update(guest.id, { lect: { checkin: [] } });
}

/**
 * Resolves a scanned code against a guest list's `qrcode`/`barcode`
 * attributes — the same dual-attribute match the legacy app used for
 * non-native (external/RFID) codes. RFID has no dedicated storage field in
 * the guest blueprint, so a saved RFID tag is also stored in `barcode`.
 */
export function guestsMatchingCode(guests: CmsPage[], code: string): CmsPage[] {
  const target = code.trim();
  return target ? guests.filter((guest) => attr(guest.lect, 'qrcode') === target || attr(guest.lect, 'barcode') === target) : [];
}

export class RfidConflictError extends Error {}

/** Pair and admit in one CMS update; replaying the same tag never admits again. */
export async function saveRfid(cms: CmsClient, guest: CmsPage, tag: string, replaceBarcode = false): Promise<CmsPage> {
  const value = tag.trim();
  if (!value) return guest;
  const previous = attr(guest.lect, 'barcode');
  if (previous && previous !== value && !replaceBarcode) throw new RfidConflictError('Confirm replacement of the existing barcode before saving this RFID tag.');
  const existing = checkins(guest.lect);
  const response = [...activityEntries(guest)];
  if (previous !== value) response.push({ status: 'rfid-paired', date: new Date().toISOString(), message: 'RFID tag paired from kiosk' });
  const admit = mainCheckinCount(guest) === 0;
  if (admit) {
    const entry = { status: 'checked-in', date: new Date().toISOString(), message: formatMainMessage('kiosk') };
    existing.push(entry);
    response.push(entry);
  }
  if (previous === value && !admit) return guest;
  return cms.update(guest.id, { lect: { barcode: value, checkin: existing, response } });
}

/** Free-text search over one guest list, delegated to Worker CMS' `q` search. */
export async function searchGuests(cms: CmsClient, listId: number, query: string): Promise<CmsPage[]> {
  const q = query.trim();
  return listAllPages((offset) => cms.list('guest', { pointer: { key: 'mail_list', value: listId }, q, limit: 500, offset }));
}

export interface WalkInInput {
  name: string;
  email?: string;
  phone?: string;
  jobTitle?: string;
  organization?: string;
  plusGuests?: number;
}

export interface CheckinSession {
  id: string;
  name: string;
}

/**
 * Sessions with check-in enabled (`@checkin:switch`). A session's id is its
 * stable array index within `event.lect.session` — cms-plugin-events itself
 * uses that same index as the identity key for reordering (`_weight` is
 * written onto rows in place rather than physically reordering them), so the
 * index survives reorders.
 */
export function checkinSessions(event: CmsPage): CheckinSession[] {
  return items(event.lect, 'session')
    .map((session, index) => ({ session, index }))
    .filter(({ session }) => attr(session, 'checkin') === 'yes')
    .map(({ session, index }) => ({ id: String(index), name: localized(session, 'name') || `Session ${index + 1}` }));
}

/** Creates a walk-in guest directly in the currently-unlocked kiosk list. */
export async function createWalkInGuest(cms: CmsClient, listId: number, input: WalkInInput): Promise<CmsPage> {
  return cms.create({
    page_type: 'guest',
    page_id: listId,
    name: input.name,
    lect: {
      _pointers: { mail_list: await cms.refOf(listId) },
      email: input.email ?? '',
      phone: input.phone ?? '',
      job_title: input.jobTitle ?? '',
      organization: input.organization ?? '',
      plus_guests: String(input.plusGuests ?? 0),
      status: 'confirmed',
    },
  });
}
