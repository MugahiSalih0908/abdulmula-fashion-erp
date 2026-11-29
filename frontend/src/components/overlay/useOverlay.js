// src/components/overlay/useOverlay.js
// One hook for every overlay: registers it in the shared stack (Escape and the
// Android / browser Back button close only the topmost overlay), traps focus
// and locks page scrolling while it is open.
import { useCallback, useEffect, useId, useRef } from 'react';
import { overlayManager } from './overlayStack.mjs';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { useScrollLock } from '../../hooks/useScrollLock';

export function useOverlay({
  open,
  onClose,
  containerRef,
  initialFocusRef,
  history = true,
  lockScroll = true,
  trapFocus = true
}) {
  const id = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const isTop = useCallback(() => overlayManager?.isTop(id) ?? true, [id]);

  useScrollLock(Boolean(open && lockScroll));
  useFocusTrap(containerRef, { active: Boolean(open && trapFocus), initialFocusRef, isTop });

  useEffect(() => {
    if (!open || !overlayManager) return undefined;
    overlayManager.open(id, reason => onCloseRef.current?.(reason), { history });
    return () => overlayManager.close(id);
  }, [open, id, history]);

  // Close this overlay first, then run the callback (e.g. navigate somewhere).
  const closeThen = useCallback(callback => {
    if (!overlayManager) {
      onCloseRef.current?.('navigate');
      callback();
      return;
    }
    overlayManager.closeThen(id, callback);
  }, [id]);

  return { id, isTop, closeThen };
}
