// src/components/overlay/overlayStack.mjs
// Shared stack of open overlays (sheets, dialogs, menus).
//
// Only the topmost overlay reacts to Escape and to the Android / browser Back
// button. Each overlay that opts into history gets one same-URL history entry,
// so Back closes the overlay instead of leaving the page. When an overlay is
// closed from the UI, its history entry is removed again, so the history stays
// exactly as it was before the overlay opened.
//
// This module is plain JavaScript with an injectable environment so the logic
// can be unit-tested with `node --test` (see src/pages/overlayStack.test.mjs).

export const OVERLAY_STATE_KEY = '__afOverlay';

export function createOverlayManager(env) {
  const stack = [];          // [{ id, key, requestClose, history: 'none' | 'scheduled' | 'pushed', timer }]
  const pendingPops = [];    // pops we triggered ourselves: callback or null
  let keyCounter = 0;
  let popListenerAttached = false;
  let keyListenerAttached = false;

  const currentKey = () => env.getState()?.[OVERLAY_STATE_KEY];
  const pushedEntries = () => stack.filter(entry => entry.history === 'pushed');
  const isOpenKey = key => stack.some(entry => entry.key === key && entry.history === 'pushed');

  function removeEntry(entry) {
    const index = stack.indexOf(entry);
    if (index !== -1) stack.splice(index, 1);
    if (!stack.length && keyListenerAttached) {
      env.removeKeyListener(handleKeyDown);
      keyListenerAttached = false;
    }
  }

  function attachListeners() {
    if (!popListenerAttached) {
      // Kept for the lifetime of the page so stale overlay entries are always skipped.
      env.addPopStateListener(handlePopState);
      popListenerAttached = true;
    }
    if (!keyListenerAttached) {
      env.addKeyListener(handleKeyDown);
      keyListenerAttached = true;
    }
  }

  function goBack(callback = null) {
    pendingPops.push(callback);
    env.back();
  }

  function handleKeyDown(event) {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    const top = stack[stack.length - 1];
    if (!top) return;
    event.preventDefault();
    top.requestClose('escape');
  }

  function handlePopState(state) {
    const key = state?.[OVERLAY_STATE_KEY];

    if (pendingPops.length) {
      const callback = pendingPops.shift();
      if (key && !isOpenKey(key)) {
        // We landed on the entry of an overlay that is already closed: skip it too.
        goBack(callback);
        return;
      }
      callback?.();
      return;
    }

    const pushed = pushedEntries();
    const currentIndex = key ? pushed.findIndex(entry => entry.key === key) : -1;
    const leftEntries = pushed.slice(currentIndex + 1).reverse();
    for (const entry of leftEntries) {
      entry.history = 'none';
      removeEntry(entry);
      entry.requestClose('back');
    }

    if (key && currentIndex === -1) {
      // Back/forward reached an entry whose overlay is no longer open. It looks
      // identical to the page underneath, so skip it instead of needing a second press.
      goBack(null);
    }
  }

  function open(id, requestClose, { history = true } = {}) {
    const existing = stack.find(entry => entry.id === id);
    if (existing) {
      existing.requestClose = requestClose;
      return;
    }

    const entry = { id, key: `af-${++keyCounter}`, requestClose, history: 'none', timer: null };
    stack.push(entry);
    attachListeners();

    if (history) {
      // Deferred so React StrictMode's mount → unmount → mount cycle never leaves
      // a stray history entry behind.
      entry.history = 'scheduled';
      entry.timer = env.schedule(() => {
        if (entry.history !== 'scheduled') return;
        env.pushState({ ...(env.getState() || {}), [OVERLAY_STATE_KEY]: entry.key });
        entry.history = 'pushed';
      });
    }
  }

  function close(id) {
    const entry = stack.find(candidate => candidate.id === id);
    if (!entry) return;
    removeEntry(entry);

    if (entry.history === 'scheduled') {
      env.cancel(entry.timer);
    } else if (entry.history === 'pushed' && currentKey() === entry.key) {
      goBack(null);
    }
    // If something navigated on top of a pushed entry, it is left in place and
    // skipped automatically if the user ever goes back onto it.
    entry.history = 'none';
  }

  // Close an overlay and run `callback` (usually a navigation) only after its
  // history entry has been removed, so navigating never leaves a stale entry.
  function closeThen(id, callback) {
    const entry = stack.find(candidate => candidate.id === id);
    if (!entry) {
      callback();
      return;
    }
    removeEntry(entry);
    const ownsCurrentEntry = entry.history === 'pushed' && currentKey() === entry.key;
    if (entry.history === 'scheduled') env.cancel(entry.timer);
    entry.history = 'none';
    entry.requestClose('navigate');
    if (ownsCurrentEntry) goBack(callback);
    else callback();
  }

  return {
    open,
    close,
    closeThen,
    isTop: id => stack.length > 0 && stack[stack.length - 1].id === id,
    size: () => stack.length,
    handlePopState,
    handleKeyDown
  };
}

export function createBrowserOverlayEnv() {
  const popListeners = new Map();
  return {
    getState: () => window.history.state,
    pushState: state => window.history.pushState(state, ''),
    back: () => window.history.back(),
    schedule: callback => window.setTimeout(callback, 0),
    cancel: timer => window.clearTimeout(timer),
    addPopStateListener: listener => {
      const wrapped = event => listener(event.state);
      popListeners.set(listener, wrapped);
      window.addEventListener('popstate', wrapped);
    },
    addKeyListener: listener => document.addEventListener('keydown', listener),
    removeKeyListener: listener => document.removeEventListener('keydown', listener)
  };
}

export const overlayManager = typeof window !== 'undefined'
  ? createOverlayManager(createBrowserOverlayEnv())
  : null;
