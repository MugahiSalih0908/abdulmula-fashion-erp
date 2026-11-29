import React, { useId, useRef } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { X } from 'lucide-react';
import Portal from '../overlay/Portal';
import { useOverlay } from '../overlay/useOverlay';
import { useMediaQuery } from '../../hooks/useMediaQuery';

/**
 * Responsive Modal Component
 * Bottom sheet on phones, centered dialog on larger screens.
 * Rendered in the overlay layer with the shared overlay behaviour
 * (focus trap, scroll lock, Escape / Back closes only the topmost overlay).
 * @param {boolean} isOpen - Modal visibility
 * @param {function} onClose - Close handler
 * @param {string} title - Modal title
 * @param {ReactNode} children - Modal content
 * @param {ReactNode} footer - Footer actions
 * @param {boolean} fullWidth - Force full width on all sizes
 */
export default function Modal({
  isOpen = false,
  onClose,
  title,
  children,
  footer,
  fullWidth = false,
}) {
  const isMobile = useMediaQuery('(max-width: 767px)');
  const titleId = useId();
  const reduceMotion = useReducedMotion();
  const dialogRef = useRef(null);
  const closeButtonRef = useRef(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const requestClose = () => onCloseRef.current?.();
  const bottomSheet = isMobile && !fullWidth;

  useOverlay({ open: isOpen, onClose: requestClose, containerRef: dialogRef, initialFocusRef: closeButtonRef });

  return (
    <Portal>
      <AnimatePresence>
        {isOpen && (
          <>
            {/* Backdrop */}
            <motion.div
              className="modal-backdrop"
              aria-hidden="true"
              initial={reduceMotion ? { opacity: 1 } : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={requestClose}
            />

            {/* Modal */}
            <motion.div
              ref={dialogRef}
              tabIndex={-1}
              className={`fixed z-sheet modal-content ${
                bottomSheet
                  ? 'bottom-0 left-0 right-0 rounded-t-2xl rounded-b-none max-h-[92dvh] flex flex-col pb-safe'
                  : 'top-1/2 left-1/2 w-[calc(100%-2rem)] max-w-md max-h-[90dvh]'
              }`}
              role="dialog"
              aria-modal="true"
              aria-labelledby={title ? titleId : undefined}
              aria-label={title ? undefined : 'Dialog'}
              // Centering lives in the animated transform: Framer Motion owns
              // `transform`, so Tailwind translate classes would be overridden.
              initial={bottomSheet
                ? (reduceMotion ? { opacity: 0 } : { y: '100%', opacity: 0 })
                : (reduceMotion ? { x: '-50%', y: '-50%', opacity: 0 } : { x: '-50%', y: 'calc(-50% - 12px)', scale: 0.96, opacity: 0 })}
              animate={bottomSheet ? { y: 0, opacity: 1 } : { x: '-50%', y: '-50%', scale: 1, opacity: 1 }}
              exit={bottomSheet
                ? (reduceMotion ? { opacity: 0 } : { y: '100%', opacity: 0 })
                : (reduceMotion ? { opacity: 0 } : { x: '-50%', y: 'calc(-50% - 12px)', scale: 0.96, opacity: 0 })}
              transition={reduceMotion ? { duration: 0.12 } : { type: 'spring', damping: 25, stiffness: 300 }}
            >
              {/* Handle bar for bottom sheet */}
              {bottomSheet && <div className="sheet-handle" aria-hidden="true" />}

              {/* Header */}
              {title && (
                <div className="flex items-center justify-between p-4 sm:p-6 border-b border-gray-100">
                  <h2 id={titleId} className="text-xl font-semibold text-gray-900">{title}</h2>
                  <button
                    ref={closeButtonRef}
                    type="button"
                    onClick={requestClose}
                    aria-label="Close dialog"
                    className="min-w-11 min-h-11 flex items-center justify-center text-gray-500 hover:text-gray-900 transition-colors hover:bg-gray-100 rounded-lg"
                  >
                    <X size={20} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </div>
              )}

              {/* Content */}
              <div className={`p-4 sm:p-6 overflow-y-auto overscroll-contain ${bottomSheet ? 'flex-1' : 'max-h-[80dvh]'}`}>
                {children}
              </div>

              {/* Footer */}
              {footer && (
                <div className="p-4 sm:p-6 border-t border-gray-100 bg-gray-50 flex gap-3 flex-row-reverse">
                  {footer}
                </div>
              )}
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </Portal>
  );
}
