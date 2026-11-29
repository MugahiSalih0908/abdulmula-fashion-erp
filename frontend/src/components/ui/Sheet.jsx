// src/components/ui/Sheet.jsx – accessible reusable slide-up sheet
// Rendered in the overlay layer (portal). The shared overlay hook traps focus,
// locks page scrolling, and lets Escape / the Android Back button close only
// the topmost overlay.
import { useId, useRef } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { X } from 'lucide-react';
import Portal from '../overlay/Portal';
import { useOverlay } from '../overlay/useOverlay';

export default function Sheet({ open, title, subtitle, onClose, children, maxH = '92dvh' }) {
  const titleId = useId();
  const subtitleId = useId();
  const reduceMotion = useReducedMotion();
  const dialogRef = useRef(null);
  const closeButtonRef = useRef(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const requestClose = () => onCloseRef.current?.();

  useOverlay({ open, onClose: requestClose, containerRef: dialogRef, initialFocusRef: closeButtonRef });

  return (
    <Portal>
      <AnimatePresence>
        {open && (
          <>
            <motion.div
              initial={reduceMotion ? { opacity: 1 } : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={reduceMotion ? { opacity: 0 } : { opacity: 0 }}
              className="app-overlay-backdrop"
              aria-hidden="true"
              onClick={requestClose}
            />
            <motion.div
              ref={dialogRef}
              initial={reduceMotion ? { opacity: 0 } : { y: '100%' }}
              animate={reduceMotion ? { opacity: 1 } : { y: 0 }}
              exit={reduceMotion ? { opacity: 0 } : { y: '100%' }}
              transition={reduceMotion ? { duration: 0.12 } : { type: 'spring', damping: 30, stiffness: 320 }}
              className="app-sheet fixed bottom-0 left-0 right-0 z-sheet flex flex-col rounded-t-3xl border border-b-0 border-gray-200 bg-white shadow-xl pb-safe"
              style={{ maxHeight: maxH }}
              role="dialog"
              aria-modal="true"
              aria-labelledby={title ? titleId : undefined}
              aria-describedby={subtitle ? subtitleId : undefined}
              aria-label={title ? undefined : 'Panel'}
              tabIndex={-1}
            >
              <div className="sheet-handle sheet-handle-compact" aria-hidden="true" />
              <div className="flex shrink-0 items-center justify-between gap-3 border-b px-5 pb-3 pt-2">
                <div className="min-w-0">
                  {title && <h2 id={titleId} className="text-lg font-bold leading-tight">{title}</h2>}
                  {subtitle && <p id={subtitleId} className="text-sm text-gray-500">{subtitle}</p>}
                </div>
                <button
                  ref={closeButtonRef}
                  type="button"
                  onClick={requestClose}
                  aria-label="Close panel"
                  className="app-icon-button flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full bg-gray-100 hover:bg-gray-200"
                >
                  <X size={18} strokeWidth={1.75} aria-hidden="true" />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto overscroll-contain">
                {children}
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </Portal>
  );
}
