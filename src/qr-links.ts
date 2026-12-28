// Verifies the direct check-in QR links cms-plugin-events already mints
// (src/rsvp.ts guestQr/plusGuestQrCodes): {PUBLIC_BASE_URL}/checkin/{listId}/{guestId}/{sig}
// for the main attendee, and .../{listId}/{guestId}/{index}/{sig} for a
// specific plus guest. Signed with that plugin's own PLUGIN_SECRET, so this
// plugin verifies against a copy of it (env.EVENTS_PLUGIN_SECRET) — see
// wrangler.toml for the deployment note on why a copy is needed instead of a
// shared binding.

import { blake3 } from '@noble/hashes/blake3.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { signPayload, verifyPayload } from './crypto';
import type { CmsClient, CmsPage } from './cms';
import { isUuid } from './page-ref';

/** Each page is named by its id or its uuid, as in the code. */
export type CheckinLink =
  | { kind: 'main'; listId: number | string; guestId: number | string }
  | { kind: 'plus'; listId: number | string; guestId: number | string; index: number };

/** A printed code may name only the guest. */
export type CheckinCode = CheckinLink | { kind: 'main'; listId: null; guestId: string } | { kind: 'plus'; listId: null; guestId: string; index: number };

/**
 * Parses the path segments after `/checkin/` and verifies the trailing
 * signature. Returns null for a malformed path or a bad signature — callers
 * should treat both as "not found" so a tampered link can't distinguish the
 * two failure modes.
 */
export async function resolveCheckinLink(segments: string[], secret: string | undefined): Promise<CheckinLink | null> {
  if (!secret) return null;

  if (segments.length === 3) {
    const [listRaw, guestRaw, sig] = segments;
    const listId = pageRef(listRaw);
    const guestId = pageRef(guestRaw);
    if (!listId || !guestId || !sig) return null;
    const payload = `${listId}.${guestId}`;
    if (!(await verifyPayload(secret, payload, sig))) return null;
    return { kind: 'main', listId, guestId };
  }

  if (segments.length === 4) {
    const [listRaw, guestRaw, indexRaw, sig] = segments;
    const listId = pageRef(listRaw);
    const guestId = pageRef(guestRaw);
    const index = Number.parseInt(indexRaw, 10);
    if (!listId || !guestId || !Number.isInteger(index) || index < 0 || !sig) return null;
    const payload = `${listId}.${guestId}.${index}`;
    if (!(await verifyPayload(secret, payload, sig))) return null;
    return { kind: 'plus', listId, guestId, index };
  }

  return null;
}

/**
 * Resolves the values a door scanner actually returns. Besides a direct
 * `/checkin/...` path, cameras commonly return the complete absolute URL;
 * older printed badges use the compact `list.guest.signature` token. All
 * forms converge on the same signature verifier above.
 */
export async function resolveCheckinCode(code: string, secret: string | undefined): Promise<CheckinCode | null> {
  const value = code.trim();
  if (!value) return null;

  // The Events plugin renders these compact QR payloads for printed guest
  // tickets. They intentionally use a short BLAKE3 checksum rather than the
  // Events plugin secret, so resolve them before trying URL/token forms.
  const compact = resolveCompactCheckinCode(value);
  if (compact) return compact;
  const guestCode = await resolveGuestCode(value, secret);
  if (guestCode) return guestCode;

  try {
    const url = new URL(value);
    const segments = url.pathname.split('/').filter(Boolean);
    return segments[0] === 'checkin' ? resolveCheckinLink(segments.slice(1), secret) : null;
  } catch {
    // Not an absolute URL — continue with direct paths and compact tokens.
  }

  const pathSegments = value.split('?')[0].split('/').filter(Boolean);
  if (pathSegments[0] === 'checkin') return resolveCheckinLink(pathSegments.slice(1), secret);

  const tokenSegments = value.split('.').filter(Boolean);
  return resolveCheckinLink(tokenSegments, secret);
}

/**
 * The code to print on a main guest's badge: the same one as cms-plugin-events'
 * `CmsClient.checkinCode`, read back by `resolveGuestCode` below.
 */
export async function badgeCode(cms: CmsClient, listId: number, guest: CmsPage, secret: string | undefined): Promise<string> {
  if (!secret || !isUuid(guest.uuid) || !(await cms.takesUuids())) return compactCheckinCode(listId, guest.id);
  const signature = await signPayload(secret, `checkin:${guest.uuid}:M`);
  return `EAU${guest.uuid.replaceAll('-', '')}:M:${signature.slice(0, 16)}`.toUpperCase();
}

/**
 * Mints the compact badge QR payload for a main guest, format-identical to
 * cms-plugin-events' compactCheckinCode so badges printed from the kiosk scan
 * back through resolveCompactCheckinCode below (and the Events plugin's own
 * scanners).
 */
export function compactCheckinCode(listId: number, guestId: number): string {
  if (!Number.isSafeInteger(listId) || listId <= 0 || !Number.isSafeInteger(guestId) || guestId <= 0) {
    throw new Error('invalid list/guest id for compact check-in code');
  }
  const signedValue = `qrcode${listId}${guestId}`;
  const signature = bytesToHex(blake3(new TextEncoder().encode(signedValue))).slice(0, 6);
  return `EAI${listId.toString(32)}:${(guestId - listId).toString(32)}:M:${signature}`;
}

/**
 * Resolves the compact QR payload emitted by cms-plugin-events:
 * `EAI{list-base32}:{signed-guest-id-minus-list-base32}:{M|plus-index}:{checksum}`.
 * This is also the legacy Eventuai ticket format, retained by Events so
 * printed tickets remain small and compatible with existing scanners.
 */
function resolveCompactCheckinCode(value: string): CheckinLink | null {
  const match = /^EAI([0-9a-v]+):(-?[0-9a-v]+):(M|[0-9]+):([0-9a-f]{6})$/i.exec(value);
  if (!match) return null;

  const [, listRaw, guestDeltaRaw, markerRaw, signature] = match;
  const listId = parseBase32Id(listRaw);
  const guestDelta = parseBase32Id(guestDeltaRaw, true);
  if (!listId || guestDelta === null) return null;
  const guestId = listId + guestDelta;
  if (!Number.isSafeInteger(guestId) || guestId <= 0) return null;

  const marker = markerRaw.toUpperCase();
  const plusIndex = marker === 'M' ? undefined : Number(marker);
  if (plusIndex !== undefined && (!Number.isSafeInteger(plusIndex) || plusIndex < 0)) return null;

  const signedValue = `qrcode${listId}${guestId}${plusIndex ?? ''}`;
  const expected = bytesToHex(blake3(new TextEncoder().encode(signedValue))).slice(0, 6);
  if (signature.toLowerCase() !== expected) return null;

  return plusIndex === undefined
    ? { kind: 'main', listId, guestId }
    : { kind: 'plus', listId, guestId, index: plusIndex };
}

/**
 * Resolves the printed code that names the guest by uuid:
 * `EAU{uuid without hyphens}:{M|plus-index}:{signature}`. The signature is the
 * first 16 hex digits of the HMAC of `checkin:{uuid}:{M|plus-index}`, made with
 * the Events plugin's key. It is printed in upper case, which keeps the QR small.
 */
async function resolveGuestCode(value: string, secret: string | undefined): Promise<CheckinCode | null> {
  const match = /^EAU([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12}):(M|[0-9]{1,6}):([0-9a-f]{16})$/i.exec(value);
  if (!match || !secret) return null;
  const guestId = match.slice(1, 6).join('-').toLowerCase();
  const marker = match[6].toUpperCase();
  const signature = await signPayload(secret, `checkin:${guestId}:${marker}`);
  if (match[7].toLowerCase() !== signature.slice(0, 16)) return null;
  return marker === 'M'
    ? { kind: 'main', listId: null, guestId }
    : { kind: 'plus', listId: null, guestId, index: Number(marker) };
}

function parseBase32Id(value: string, allowNegative = false): number | null {
  if (!(allowNegative ? /^-?[0-9a-v]+$/i : /^[0-9a-v]+$/i).test(value)) return null;
  const id = Number.parseInt(value, 32);
  return Number.isSafeInteger(id) && (allowNegative || id >= 0) ? id : null;
}

function pageRef(value: string): number | string | null {
  if (isUuid(value)) return value;
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}
