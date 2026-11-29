// src/components/ui/AppToaster.jsx – premium, accessible notifications
// Styles every existing react-hot-toast call (toast.success / toast.error /
// toast.loading / toast()) without changing any call site. Toasts sit below
// the status bar / notch, never block the bottom of the screen (POS checkout),
// can be dismissed by tapping, and respect reduced-motion preferences.
import { Toaster, toast, resolveValue } from 'react-hot-toast';
import { motion, useReducedMotion } from 'framer-motion';
import { AlertCircle, Info, X } from 'lucide-react';

const ENTER_SPRING = { type: 'spring', stiffness: 520, damping: 34, mass: 0.8 };

export default function AppToaster() {
  return (
    <Toaster
      position="top-center"
      gutter={10}
      containerClassName="app-toaster"
      containerStyle={{
        top: 'calc(var(--sat, 0px) + 10px)',
        left: 'calc(var(--sal, 0px) + 12px)',
        right: 'calc(var(--sar, 0px) + 12px)',
        zIndex: 60
      }}
      toastOptions={{
        duration: 3200,
        success: { duration: 2600 },
        error: { duration: 5000 }
      }}
    >
      {t => <AppToast t={t} />}
    </Toaster>
  );
}

function AppToast({ t }) {
  const reduceMotion = useReducedMotion();
  const message = resolveValue(t.message, t);

  if (t.type === 'custom') return message;

  const hidden = reduceMotion ? { opacity: 0 } : { opacity: 0, y: -14, scale: 0.96 };
  const dismissible = t.type !== 'loading';
  const isError = t.type === 'error';

  return (
    <motion.div
      className={`app-toast app-toast--${t.type}`}
      role={isError ? 'alert' : 'status'}
      aria-live={isError ? 'assertive' : 'polite'}
      initial={hidden}
      animate={t.visible ? { opacity: 1, y: 0, scale: 1 } : hidden}
      transition={reduceMotion ? { duration: 0.15 } : ENTER_SPRING}
      onClick={dismissible ? () => toast.dismiss(t.id) : undefined}
    >
      <ToastIcon t={t} reduceMotion={reduceMotion} />
      <div className="app-toast-message">{message}</div>
      {dismissible && (
        <button
          type="button"
          className="app-toast-close"
          aria-label="Dismiss notification"
          onClick={event => {
            event.stopPropagation();
            toast.dismiss(t.id);
          }}
        >
          <X size={16} aria-hidden="true" />
        </button>
      )}
    </motion.div>
  );
}

function ToastIcon({ t, reduceMotion }) {
  if (t.icon) {
    return <span className="app-toast-icon app-toast-icon--custom" aria-hidden="true">{t.icon}</span>;
  }

  if (t.type === 'success') {
    return (
      <span className="app-toast-icon app-toast-icon--success" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
          <motion.path
            d="M5 12.5l4.2 4.2L19 7"
            initial={{ pathLength: reduceMotion ? 1 : 0 }}
            animate={{ pathLength: 1 }}
            transition={reduceMotion ? { duration: 0 } : { delay: 0.12, duration: 0.32, ease: 'easeOut' }}
          />
        </svg>
      </span>
    );
  }

  if (t.type === 'error') {
    return (
      <span className="app-toast-icon app-toast-icon--error" aria-hidden="true">
        <AlertCircle size={18} strokeWidth={2.2} />
      </span>
    );
  }

  if (t.type === 'loading') {
    return (
      <span className="app-toast-icon app-toast-icon--loading" aria-hidden="true">
        <span className="app-toast-spinner" />
      </span>
    );
  }

  return (
    <span className="app-toast-icon app-toast-icon--info" aria-hidden="true">
      <Info size={18} strokeWidth={2.2} />
    </span>
  );
}
