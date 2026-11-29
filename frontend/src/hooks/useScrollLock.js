// src/hooks/useScrollLock.js
// Locks page scrolling while an overlay is open.
//
// The app shell scrolls inside #main-content (not <body>), so both are locked.
// Locks are reference-counted, so nested overlays restore scrolling only when
// the last one closes. overflow:hidden keeps the current scroll position.
import { useEffect } from 'react';

const APP_SCROLLER_ID = 'main-content';
let lockCount = 0;
let saved = null;

function lockScroll() {
  lockCount += 1;
  if (lockCount > 1) return;

  const scroller = document.getElementById(APP_SCROLLER_ID);
  saved = {
    bodyOverflow: document.body.style.overflow,
    scroller,
    scrollerOverflow: scroller ? scroller.style.overflowY : ''
  };
  document.body.style.overflow = 'hidden';
  if (scroller) scroller.style.overflowY = 'hidden';
  document.documentElement.classList.add('is-scroll-locked');
}

function unlockScroll() {
  lockCount = Math.max(0, lockCount - 1);
  if (lockCount > 0 || !saved) return;

  document.body.style.overflow = saved.bodyOverflow;
  if (saved.scroller?.isConnected) saved.scroller.style.overflowY = saved.scrollerOverflow;
  document.documentElement.classList.remove('is-scroll-locked');
  saved = null;
}

export function useScrollLock(active) {
  useEffect(() => {
    if (!active) return undefined;
    lockScroll();
    return unlockScroll;
  }, [active]);
}
