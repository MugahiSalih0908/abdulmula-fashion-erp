import { NavLink } from 'react-router-dom';
import { motion } from 'framer-motion';
import { MoreHorizontal } from 'lucide-react';

const INDICATOR_TRANSITION = { type: 'spring', stiffness: 520, damping: 40 };

function ActiveIndicator() {
  return (
    <motion.span
      layoutId="bottom-nav-indicator"
      className="bottom-nav-indicator"
      transition={INDICATOR_TRANSITION}
      aria-hidden="true"
    />
  );
}

export default function BottomNav({
  items = [],
  onMoreClick,
  isMoreActive = false,
  isMoreOpen = false,
}) {
  const moreHighlighted = isMoreActive || isMoreOpen;

  return (
    <nav className="bottom-nav" aria-label="Primary navigation">
      {items.map(item => (
        <NavLink
          key={item.path}
          to={item.path}
          end
          className={({ isActive }) => `bottom-nav-item${isActive && !isMoreOpen ? ' active' : ''}`}
          aria-label={item.label}
        >
          {({ isActive }) => (
            <>
              {isActive && !isMoreOpen && <ActiveIndicator />}
              <span className="bottom-nav-icon">{item.icon}</span>
              <span className="bottom-nav-label">{item.label}</span>
            </>
          )}
        </NavLink>
      ))}
      <button
        type="button"
        className={`bottom-nav-item${moreHighlighted ? ' active' : ''}`}
        onClick={onMoreClick}
        aria-label="More navigation"
        aria-haspopup="dialog"
        aria-expanded={isMoreOpen}
      >
        {moreHighlighted && <ActiveIndicator />}
        <span className="bottom-nav-icon">
          <MoreHorizontal size={22} strokeWidth={2} aria-hidden="true" />
        </span>
        <span className="bottom-nav-label">More</span>
      </button>
    </nav>
  );
}
