// src/components/overlay/Portal.jsx
// Renders overlays into a dedicated layer directly under <body>, outside the
// scrolling app shell, so fixed positioning, stacking and scroll locking are
// never affected by page layout or transforms.
import { createPortal } from 'react-dom';

export const OVERLAY_ROOT_ID = 'overlay-root';

function getOverlayRoot() {
  let root = document.getElementById(OVERLAY_ROOT_ID);
  if (!root) {
    root = document.createElement('div');
    root.id = OVERLAY_ROOT_ID;
    document.body.appendChild(root);
  }
  return root;
}

export default function Portal({ children }) {
  if (typeof document === 'undefined') return null;
  return createPortal(children, getOverlayRoot());
}
