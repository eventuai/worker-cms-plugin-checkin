import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';

const readerScript = await readFile('views/assets/js/readers.js', 'utf8');
const kioskScript = await readFile('views/assets/js/kiosk.js', 'utf8');

// EventTarget dispatches real cancelable events; the small DOM fixture supplies
// only the nodes/selectors used by the shipped scripts, with no browser dependency.
function browser({ rfid = false, ajax = false } = {}) {
  const context = createContext({ EventTarget, Event, setTimeout, clearTimeout, URL, console: { error: vi.fn() }, fetch: vi.fn() });
  runInContext(`
    class Node extends EventTarget {
      constructor(attrs = {}) { super(); this.attrs = attrs; this.dataset = {}; this.isConnected = true; this.value = ''; this.readOnly = false; this.disabled = false; this.textContent = 'Save'; this.focuses = 0; this.selections = 0; }
      setAttribute(k, v) { this.attrs[k] = v; }
      getAttribute(k) { return this.attrs[k] ?? null; }
      hasAttribute(k) { return k in this.attrs; }
      removeAttribute(k) { delete this.attrs[k]; }
      closest() { return this.interactive ? this : null; }
      focus() { document.activeElement = this; this.focuses++; }
      select() { this.selections++; }
      querySelector(selector) { return selector.includes('button') ? button : selector.includes('data-reader-input') ? input : null; }
    }
    var document = new Node();
    document.documentElement = {};
    document.readyState = 'loading';
    document.activeElement = null;
    document.getElementById = () => null;
    var window = new Node(); window.location = { origin: 'https://cms.test' }; window.confirm = () => true;
    var alert = () => {};
    var MutationObserver = class { constructor(fn) { this.fn = fn; window.observer = this; } observe() {} };
    var input = new Node(); input.interactive = true;
    var button = new Node();
    var form = new Node({ 'data-reader-form': '', ${rfid ? "'data-rfid-reader': ''," : ''} ${ajax ? "'data-kiosk-action': ''," : ''} });
    form.action = '/admin/plugins/checkin/kiosk/7/guests/34/save-rfid';
    form.submissions = 0;
    form.requestSubmit = () => { var event = new Event('submit', { cancelable: true }); if (form.dispatchEvent(event)) form.submissions++; };
    var root = new Node();
    root.querySelectorAll = () => [form];
    root.querySelector = () => null;
    root.replaceWith = (next) => { root = next; form.isConnected = false; };
    document.querySelector = (selector) => selector === '[data-kiosk-guest]' ? root : selector.includes('data-reader-input') ? input : null;
    document.querySelectorAll = (selector) => selector.includes(':not') && form.hasAttribute('data-kiosk-action') ? [] : [form];
    var FormData = class { constructor() { this.tag = input.value; } };
    function emit(target, type, extra = {}) { var event = new Event(type, { cancelable: true }); Object.assign(event, extra); target.dispatchEvent(event); return event; }
  `, context);
  if (ajax) {
    runInContext(kioskScript, context);
    runInContext('initGuestActions()', context);
  }
  runInContext(readerScript, context);
  return context;
}

afterEach(() => vi.useRealTimers());

describe('keyboard reader lifecycle', () => {
  it('freezes search input and submits once, then resets after browser Back', () => {
    const b = browser();
    runInContext("input.value = 'QR'; form.requestSubmit(); form.requestSubmit();", b);
    expect(b.form.submissions).toBe(1);
    expect(b.input.readOnly).toBe(true);
    expect(b.form.getAttribute('aria-busy')).toBe('true');
    runInContext("emit(window, 'pageshow'); form.requestSubmit();", b);
    expect(b.form.submissions).toBe(2);
    expect(b.input.selections).toBeGreaterThan(1);
  });

  it('focuses on background clicks without stealing focus from another control', () => {
    const b = browser();
    const initial = b.input.focuses;
    runInContext("document.activeElement = null; emit(document, 'click');", b);
    expect(b.input.focuses).toBe(initial + 1);
    runInContext("document.activeElement = button; button.interactive = true; emit(button, 'click'); emit(window, 'focus');", b);
    expect(b.input.focuses).toBe(initial + 1);
  });

  it('binds each form once when the asset executes again in the CMS shell', () => {
    const b = browser();
    runInContext(readerScript, b);
    runInContext('form.requestSubmit()', b);
    expect(b.form.submissions).toBe(1);
  });
});

describe('RFID idle and Enter submission', () => {
  it.each(['001234', 'E2801234'])('waits for 500ms idle for %s and suppresses a racing Enter', async (tag) => {
    vi.useFakeTimers();
    const b = browser({ rfid: true, ajax: true });
    b.fetch.mockImplementation(() => new Promise(() => {}));
    b.input.value = tag;
    runInContext("emit(input, 'input');", b);
    await vi.advanceTimersByTimeAsync(499);
    expect(b.fetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    runInContext("emit(input, 'keydown', { key: 'Enter' }); form.requestSubmit();", b);
    expect(b.fetch).toHaveBeenCalledTimes(1);
    expect(b.input.readOnly).toBe(true);
    expect(b.fetch.mock.calls[0][1].body.tag).toBe(tag);
  });

  it('Enter cancels the idle timer and accepts other manually entered formats', async () => {
    vi.useFakeTimers();
    const b = browser({ rfid: true, ajax: true });
    b.fetch.mockImplementation(() => new Promise(() => {}));
    b.input.value = 'E280';
    runInContext("emit(input, 'input'); emit(input, 'keydown', { key: 'Enter' });", b);
    await vi.advanceTimersByTimeAsync(1000);
    expect(b.fetch).toHaveBeenCalledTimes(1);
    const manual = browser({ rfid: true, ajax: true });
    manual.fetch.mockImplementation(() => new Promise(() => {}));
    manual.input.value = 'manual-tag';
    runInContext("emit(input, 'input');", manual);
    await vi.advanceTimersByTimeAsync(1000);
    expect(manual.fetch).not.toHaveBeenCalled();
    runInContext("emit(input, 'keydown', { key: 'Enter' });", manual);
    expect(manual.fetch).toHaveBeenCalledTimes(1);
  });

  it('unlocks after a failed save so staff can correct the input and retry', async () => {
    const b = browser({ rfid: true, ajax: true });
    b.fetch.mockResolvedValue({ ok: false, text: async () => 'Save failed' });
    b.input.value = 'E280';
    runInContext("emit(input, 'keydown', { key: 'Enter' });", b);
    await vi.waitFor(() => expect(b.input.readOnly).toBe(false));
    expect(b.button.disabled).toBe(false);
    runInContext("emit(input, 'keydown', { key: 'Enter' });", b);
    await vi.waitFor(() => expect(b.fetch).toHaveBeenCalledTimes(2));
  });

  it('prints once after a successful RFID admission despite repeated submits', async () => {
    const b = browser({ rfid: true, ajax: true });
    b.fetch.mockResolvedValue({ ok: true, json: async () => ({ template: 'kiosk-guest', data: { autoPrint: true } }) });
    runInContext(`
      var printed = 0;
      var getPrinterMode = () => 'usb';
      printBadges = async () => { printed++; };
      var nextRoot = new Node();
      nextRoot.querySelectorAll = () => [];
      nextRoot.querySelector = () => button;
      renderKioskGuestRoot = async () => nextRoot;
      input.value = 'E280'; form.requestSubmit(); form.requestSubmit();
    `, b);
    await vi.waitFor(() => expect(b.printed).toBe(1));
    expect(b.fetch).toHaveBeenCalledTimes(1);
  });

  it('cancels the idle fallback when the page or form is removed', async () => {
    vi.useFakeTimers();
    const b = browser({ rfid: true });
    b.input.value = 'E123';
    runInContext("emit(input, 'input'); emit(window, 'pagehide');", b);
    await vi.advanceTimersByTimeAsync(500);
    expect(b.form.submissions).toBe(0);
    runInContext("emit(input, 'input'); form.isConnected = false; window.observer.fn();", b);
    await vi.advanceTimersByTimeAsync(500);
    expect(b.form.submissions).toBe(0);
  });
});
