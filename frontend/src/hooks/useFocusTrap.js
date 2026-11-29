// src/hooks/useFocusTrap.js
// Keeps keyboard focus inside an open overlay and restores it afterwards.
import { useEffect } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(', ');

// Safari (and iOS) does not focus a button when it is tapped, so the element
// that opened an overlay is remembered from the pointer event as a fallback
// for restoring focus when the overlay closes.
let lastPointerActivator = null;
let pointerTrackingInstalled = false;

function trackPointerActivator() {
  if (pointerTrackingInstalled || typeof document === 'undefined') return;
  document.addEventListener('pointerdown', event => {
    const target = event.target instanceof Element ? event.target.closest(FOCUSABLE_SELECTOR) : null;
    if (target) lastPointerActivator = target;
  }, true);
  pointerTrackingInstalled = true;
}

function getActivator() {
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== document.body) return active;
  return lastPointerActivator;
}

export function getFocusableElements(container) {
  if (!container) return [];
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter(element => (
    element.getClientRects().length > 0 &&
    element.getAttribute('aria-hidden') !== 'true'
  ));
}

export function useFocusTrap(containerRef, { active, initialFocusRef, isTop } = {}) {
  trackPointerActivator();

  useEffect(() => {
    if (!active) return undefined;

    const previouslyFocused = getActivator();

    // Respect an element the overlay focused itself (e.g. autoFocus); otherwise
    // focus the preferred element, the first focusable one, or the container.
    const frame = window.requestAnimationFrame(() => {
      const container = containerRef.current;
      if (!container || container.contains(document.activeElement)) return;
      const target = initialFocusRef?.current || getFocusableElements(container)[0] || container;
      target?.focus?.({ preventScroll: true });
    });

    const handleKeyDown = event => {
      if (event.key !== 'Tab') return;
      if (isTop && !isTop()) return;

      const container = containerRef.current;
      const focusable = getFocusableElements(container);
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const activeElement = document.activeElement;
      const focusInside = Boolean(container?.contains(activeElement));

      if (!first || !last) {
        event.preventDefault();
        container?.focus?.({ preventScroll: true });
      } else if (event.shiftKey && (activeElement === first || !focusInside)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (activeElement === last || !focusInside)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);

    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener('keydown', handleKeyDown);
      if (previouslyFocused instanceof HTMLElement && previouslyFocused.isConnected) {
        previouslyFocused.focus({ preventScroll: true });
      }
    };
    // containerRef / initialFocusRef / isTop are stable refs or callbacks read lazily.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);
}
