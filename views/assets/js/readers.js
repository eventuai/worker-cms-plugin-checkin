// Progressive keyboard-reader support shared by the staff views.
(function () {
  'use strict';
  if (window.CheckinReaders) { window.CheckinReaders.scan(); return; }
  const bound = new WeakSet();
  const timers = new Map();
  let navigating = false;
  const interactive = 'a,button,input,select,textarea,label,summary,[contenteditable],[role="button"],[role="link"],[tabindex]';

  function focusReader(force = false) {
    if (navigating) return;
    const input = document.querySelector('[data-rfid-reader] [data-reader-input]') || document.querySelector('[data-reader-input]');
    if (!input || input.readOnly || (!force && document.activeElement === input)) return;
    input.focus({ preventScroll: true });
    input.select();
  }

  function clearTimer(form) {
    clearTimeout(timers.get(form));
    timers.delete(form);
  }

  function scan() {
    for (const form of timers.keys()) if (!form.isConnected) clearTimer(form);
    document.querySelectorAll('form[data-reader-form]').forEach((form) => {
      if (bound.has(form)) return;
      bound.add(form);
      const input = form.querySelector('[data-reader-input]');
      if (!input) return;
      // Fetch-based guest actions own their in-flight state and error recovery.
      if (!form.hasAttribute('data-kiosk-action')) form.addEventListener('submit', (event) => {
        if (event.defaultPrevented) return;
        if (navigating) { event.preventDefault(); return; }
        navigating = true;
        input.readOnly = true; // Readonly values still enter the form body.
        form.setAttribute('aria-busy', 'true');
      });
      if (form.hasAttribute('data-rfid-reader')) {
        const fallback = (value) => (value.startsWith('00') && value.length > 2) || (value.startsWith('E') && value.length > 1);
        input.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          clearTimer(form);
          if (!input.readOnly && input.value.trim()) form.requestSubmit();
        });
        input.addEventListener('input', () => {
          clearTimer(form);
          if (input.readOnly || !fallback(input.value.trim())) return;
          timers.set(form, setTimeout(() => {
            timers.delete(form);
            if (form.isConnected && !input.readOnly && fallback(input.value.trim())) form.requestSubmit();
          }, 500));
        });
      }
    });
    if (!document.activeElement?.closest(interactive)) focusReader();
  }

  document.addEventListener('click', (event) => {
    if (!event.defaultPrevented && !event.target.closest(interactive)) focusReader();
  });
  window.addEventListener('focus', () => {
    if (!document.activeElement?.closest(interactive)) focusReader();
  });
  window.addEventListener('pageshow', () => {
    navigating = false;
    document.querySelectorAll('form[data-reader-form]:not([data-kiosk-action])').forEach((form) => {
      form.removeAttribute('aria-busy');
      const input = form.querySelector('[data-reader-input]');
      if (input) input.readOnly = false;
    });
    focusReader(true);
  });
  window.addEventListener('pagehide', () => { for (const form of timers.keys()) clearTimer(form); });
  window.CheckinReaders = { scan };
  new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true });
  scan();
})();
