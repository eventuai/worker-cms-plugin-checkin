// Shared read-only check-in conventions; independent of the CMS transport.
import { attr, items, type CmsPage } from '@lionrockjs/worker-cms-plugin';

export function checkins(lect: Record<string, unknown>): Array<Record<string, unknown>> {
  return items(lect, 'checkin').filter((entry) => String(entry.status ?? '').trim() !== '' || String(entry.date ?? '').trim() !== '');
}

export type CheckinVia = 'kiosk' | 'qr';

export type ParsedCheckin =
  | { kind: 'main' }
  | { kind: 'plus'; index: number; name?: string }
  | { kind: 'session'; sessionId: string; sessionName: string };

export interface CheckinRecord {
  status: string;
  date: string;
  message: string;
}

const SESSION_RE = /^session (\S+) "(.*)" checked-in/;
const PLUS_RE = /^plus guest (\d+)(?: \("(.*)"\))? checked-in/;

/** Builds the `message` string for a main-attendee check-in. */
export function formatMainMessage(via: CheckinVia): string {
  return via === 'qr' ? 'main attendee checked-in via QR' : 'main attendee checked-in from kiosk';
}

/** Builds the `message` string for a plus guest check-in. `index` is 0-based, matching the QR link's `index` segment. */
export function formatPlusMessage(index: number, via: CheckinVia, name?: string): string {
  const label = name ? `plus guest ${index + 1} ("${name}")` : `plus guest ${index + 1}`;
  return via === 'qr' ? `${label} checked-in via QR` : `${label} checked-in from kiosk`;
}

/** Builds the `message` string for a session check-in. */
export function formatSessionMessage(sessionId: string, sessionName: string): string {
  return `session ${sessionId} "${sessionName}" checked-in from kiosk`;
}

/**
 * Recovers the structured shape of a `checkin[].message`. Anything that
 * doesn't match the plus/session formats — including the admin route's
 * plain `"checked in by event admin"` and any other historical message —
 * is treated as a main-attendee check-in, matching how
 * `computeGuestListSummary`/`checkins().length > 0` already treat any entry
 * as "checked in" regardless of message content.
 */
export function parseCheckinEntry(message: string): ParsedCheckin {
  const session = SESSION_RE.exec(message);
  if (session) return { kind: 'session', sessionId: session[1], sessionName: session[2] };

  const plus = PLUS_RE.exec(message);
  if (plus) return { kind: 'plus', index: Number.parseInt(plus[1], 10) - 1, name: plus[2] || undefined };

  return { kind: 'main' };
}

/** Max main-attendee check-ins allowed. Blank/zero/invalid defaults to 1. */
export function maxMainCheckins(guest: CmsPage): number {
  const raw = Number.parseInt(attr(guest.lect, 'max_main_checkin'), 10);
  return Number.isFinite(raw) && raw > 0 ? raw : 1;
}

/** Number of plus guests this guest is allowed to bring. */
export function plusGuestsCap(guest: CmsPage): number {
  const raw = Number.parseInt(attr(guest.lect, 'plus_guests'), 10);
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

export function mainCheckinCount(guest: CmsPage): number {
  return checkins(guest.lect).filter((entry) => parseCheckinEntry(String(entry.message ?? '')).kind === 'main').length;
}

export function plusCheckinCount(guest: CmsPage, index: number): number {
  return checkins(guest.lect).filter((entry) => {
    const parsed = parseCheckinEntry(String(entry.message ?? ''));
    return parsed.kind === 'plus' && parsed.index === index;
  }).length;
}

export function sessionCheckinCount(guest: CmsPage, sessionId: string): number {
  return checkins(guest.lect).filter((entry) => {
    const parsed = parseCheckinEntry(String(entry.message ?? ''));
    return parsed.kind === 'session' && parsed.sessionId === sessionId;
  }).length;
}

