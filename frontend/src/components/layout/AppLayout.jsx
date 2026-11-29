import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, MotionConfig, motion, useReducedMotion } from 'framer-motion';
import {
  Activity, Archive, BarChart3, BookOpen, ChevronRight, ClipboardList, Mail, Receipt,
  LayoutDashboard, LogOut, Package, PanelLeftClose,
  PanelLeftOpen, Settings, ShieldCheck, ShoppingCart, Truck, UserCog, Users,
  Wallet, Wifi, WifiOff, X
} from 'lucide-react';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { useRole } from '../../hooks/useRole';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import useAuthStore from '../../store/authStore';
import { ScrollContainerContext } from '../../context/ScrollContainerContext';
import BottomNav from './BottomNav';
import Portal from '../overlay/Portal';
import { useOverlay } from '../overlay/useOverlay';
import PageLoadingFallback from '../PageLoadingFallback';

const NAV_ITEMS = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/pos', label: 'POS', icon: ShoppingCart },
  { to: '/invoices', label: 'Invoices', icon: Receipt, permission: 'viewInvoices' },
  { to: '/products', label: 'Products', icon: Package, permission: 'viewProducts' },
  { to: '/out-of-stock', label: 'Out of Stock', icon: Archive, permission: 'viewProducts' },
  { to: '/customers', label: 'Customers', icon: Users },
  { to: '/suppliers', label: 'Suppliers', icon: Truck, permission: 'viewSuppliers' },
  { to: '/purchase-orders', label: 'Purchase Orders', icon: ClipboardList, permission: 'viewPOs' },
  { to: '/expenses', label: 'Expenses', icon: Wallet, permission: 'viewExpenses' },
  { to: '/cashbook', label: 'Cashbook', icon: BookOpen, permission: 'viewCashbook' },
  { to: '/reports', label: 'Reports', icon: BarChart3, permission: 'viewReports' },
  { to: '/staff', label: 'Staff', icon: UserCog, permission: 'manageStaff' },
  { to: '/audit-logs', label: 'Audit Logs', icon: ShieldCheck, permission: 'viewAuditLogs' },
  { to: '/email-center', label: 'Email Center', icon: Mail, permission: 'manageEmail' },
  { to: '/settings', label: 'Settings', icon: Settings },
];

const PRIMARY_TABS = [
  { to: '/dashboard', label: 'Home', icon: LayoutDashboard },
  { to: '/pos', label: 'POS', icon: ShoppingCart },
  { to: '/products', label: 'Stock', icon: Package },
  { to: '/customers', label: 'People', icon: Users },
];

// Phones use the bottom navigation + More sheet. Tablets get a compact icon
// sidebar, and desktops the full sidebar (which can still be collapsed).
const PHONE_QUERY = '(max-width: 767.98px)';
const TABLET_RAIL_QUERY = '(min-width: 768px) and (max-width: 1023.98px)';

function getInitials(name) {
  return name?.trim()?.charAt(0)?.toUpperCase() || 'U';
}

function isPlainLeftClick(event) {
  return !event.defaultPrevented && event.button === 0
    && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

function StatusIndicator({ isOnline, isSyncing, pendingCount = 0 }) {
  const Icon = isOnline ? Wifi : WifiOff;
  const label = isSyncing ? 'Syncing' : isOnline ? 'Online' : 'Offline';
  const pendingLabel = pendingCount > 0 ? `${pendingCount} offline sale${pendingCount === 1 ? '' : 's'} waiting to sync` : '';

  return (
    <span
      className={`app-status ${isOnline ? 'is-online' : 'is-offline'} ${isSyncing ? 'is-syncing' : ''}`}
      role="status"
      aria-live="polite"
      title={[label, pendingLabel].filter(Boolean).join(' · ')}
    >
      {isSyncing ? <Activity size={15} aria-hidden="true" /> : <Icon size={15} aria-hidden="true" />}
      <span className="app-status-label">{label}</span>
      {pendingCount > 0 && (
        <span className="app-status-pending" aria-label={pendingLabel}>{pendingCount}</span>
      )}
    </span>
  );
}

function NavigationLinks({ items, collapsed = false, onNavigate }) {
  return items.map(({ to, label, icon: Icon }) => (
    <NavLink
      key={to}
      to={to}
      end
      onClick={onNavigate}
      title={collapsed ? label : undefined}
      aria-label={collapsed ? label : undefined}
      className={({ isActive }) => `app-nav-link${isActive ? ' is-active' : ''}`}
    >
      <Icon size={19} strokeWidth={1.8} aria-hidden="true" />
      <span className="app-nav-label">{label}</span>
    </NavLink>
  ));
}

function UserIdentity({ user, compact = false }) {
  return (
    <div className={`app-user-identity${compact ? ' is-compact' : ''}`}>
      <span className="app-avatar" aria-hidden="true">{getInitials(user?.name)}</span>
      {!compact && (
        <span className="app-user-copy">
          <span className="app-user-name">{user?.name || 'Account'}</span>
          <span className="app-user-role">{user?.role || 'User'}</span>
        </span>
      )}
    </div>
  );
}

export default function AppLayout() {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreDialogRef = useRef(null);
  const moreCloseRef = useRef(null);
  const moreOpenedAtRef = useRef(null);
  const mainRef = useRef(null);
  const { isOnline, pendingCount, isSyncing } = useOnlineStatus();
  const user = useAuthStore(state => state.user);
  const logout = useAuthStore(state => state.logout);
  const navigate = useNavigate();
  const location = useLocation();
  const { can } = useRole();
  const reduceMotion = useReducedMotion();
  const isPhone = useMediaQuery(PHONE_QUERY);
  const isTabletRail = useMediaQuery(TABLET_RAIL_QUERY);
  const collapsed = sidebarCollapsed || isTabletRail;

  const navigationItems = NAV_ITEMS.filter(item => !item.permission || can[item.permission]);
  const primaryItems = PRIMARY_TABS.filter(item => navigationItems.some(nav => nav.to === item.to));
  const moreItems = navigationItems.filter(item => !primaryItems.some(primary => primary.to === item.to));
  const currentPage = navigationItems.find(item => item.to === location.pathname);
  const isMoreActive = moreItems.some(item => item.to === location.pathname);

  const closeMore = useCallback(() => setMoreOpen(false), []);
  const { closeThen: closeMoreThen } = useOverlay({
    open: moreOpen,
    onClose: closeMore,
    containerRef: moreDialogRef,
    initialFocusRef: moreCloseRef
  });

  const openMore = () => {
    moreOpenedAtRef.current = window.location.pathname;
    setMoreOpen(true);
  };

  // Close the More sheet when the user leaves the page it was opened on (for
  // example Back across pages). The comparison uses the address at the moment
  // it opened, so tapping More while the next page is still loading does not
  // make the sheet close again as soon as that page appears.
  useEffect(() => {
    if (moreOpenedAtRef.current !== null && location.pathname !== moreOpenedAtRef.current) {
      setMoreOpen(false);
    }
  }, [location.pathname]);

  // The More sheet only exists on phones; close it if the screen grows.
  useEffect(() => {
    if (!isPhone) setMoreOpen(false);
  }, [isPhone]);

  const handleLogout = () => {
    setMoreOpen(false);
    logout();
    navigate('/login');
  };

  // Navigating from inside the More sheet first removes its history entry,
  // so one Back press returns to the page the sheet was opened on.
  const navigateFromMore = (event, to) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    closeMoreThen(() => navigate(to));
  };

  const logoutFromMore = () => closeMoreThen(handleLogout);

  return (
    <MotionConfig reducedMotion="user">
      <div className={`app-shell${collapsed ? ' sidebar-collapsed' : ''}`}>
        <a className="app-skip-link" href="#main-content">Skip to main content</a>
        <aside className="app-sidebar" aria-label="Main navigation">
          <div className="app-sidebar-brand">
            <NavLink to="/dashboard" className="app-brand" aria-label="Abdulmula Fashion dashboard">
              <span className="app-brand-mark" aria-hidden="true">AF</span>
              <span className="app-brand-copy">
                <span className="app-brand-name">Abdulmula Fashion</span>
                <span className="app-brand-subtitle">Enterprise</span>
              </span>
            </NavLink>
            {!isTabletRail && (
              <button
                type="button"
                className="app-collapse-button"
                onClick={() => setSidebarCollapsed(value => !value)}
                aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              >
                {sidebarCollapsed
                  ? <PanelLeftOpen size={18} aria-hidden="true" />
                  : <PanelLeftClose size={18} aria-hidden="true" />}
              </button>
            )}
          </div>

          <nav className="app-sidebar-nav" aria-label="Workspace">
            <p className="app-nav-section-label">Workspace</p>
            <NavigationLinks items={navigationItems} collapsed={collapsed} />
          </nav>

          <div className="app-sidebar-footer">
            <UserIdentity user={user} compact={collapsed} />
            <button
              type="button"
              className="app-logout-button"
              onClick={handleLogout}
              title={collapsed ? 'Log out' : undefined}
              aria-label="Log out"
            >
              <LogOut size={18} aria-hidden="true" />
              <span className="app-nav-label">Log out</span>
            </button>
          </div>
        </aside>

        <div className="app-main-column">
          <header className="app-header">
            <div className="app-header-title">
              <span className="app-mobile-brand-mark" aria-hidden="true">AF</span>
              <div className="app-header-copy">
                <p className="app-page-title">{currentPage?.label || 'Workspace'}</p>
                <p className="app-page-context">Abdulmula Fashion ERP</p>
              </div>
            </div>

            <div className="app-header-actions">
              <StatusIndicator isOnline={isOnline} isSyncing={isSyncing} pendingCount={pendingCount} />
              <span className="app-desktop-user-name">{user?.name || 'Account'}</span>
            </div>
          </header>

          <ScrollContainerContext.Provider value={mainRef}>
            <div className="app-main-content" id="main-content" tabIndex={-1} ref={mainRef}>
              <Suspense fallback={<PageLoadingFallback />}>
                <Outlet />
              </Suspense>
            </div>
          </ScrollContainerContext.Provider>
        </div>

        <BottomNav
          items={primaryItems.map(item => ({
            path: item.to,
            label: item.label,
            icon: <item.icon size={22} strokeWidth={2} aria-hidden="true" />,
          }))}
          onMoreClick={openMore}
          isMoreActive={isMoreActive}
          isMoreOpen={moreOpen}
        />

        <Portal>
          <AnimatePresence>
            {moreOpen && (
              <>
                <motion.div
                  className="app-more-backdrop"
                  aria-hidden="true"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  onClick={closeMore}
                />
                <motion.section
                  ref={moreDialogRef}
                  className="app-more-sheet"
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="app-more-title"
                  tabIndex={-1}
                  initial={reduceMotion ? { opacity: 0 } : { y: '100%' }}
                  animate={reduceMotion ? { opacity: 1 } : { y: 0 }}
                  exit={reduceMotion ? { opacity: 0 } : { y: '100%' }}
                  transition={reduceMotion ? { duration: 0.12 } : { type: 'spring', damping: 30, stiffness: 320 }}
                >
                  <div className="sheet-handle sheet-handle-compact" aria-hidden="true" />
                  <div className="app-more-sheet-header">
                    <div>
                      <h2 id="app-more-title" className="app-more-sheet-title">More</h2>
                      <p className="app-more-sheet-subtitle">Your workspace and account</p>
                    </div>
                    <button ref={moreCloseRef} type="button" className="app-more-close" onClick={closeMore} aria-label="Close more menu">
                      <X size={20} aria-hidden="true" />
                    </button>
                  </div>

                  <div className="app-more-account">
                    <span className="app-avatar app-avatar-lg" aria-hidden="true">{getInitials(user?.name)}</span>
                    <div className="app-more-account-copy">
                      <span className="app-more-account-name">{user?.name || 'Account'}</span>
                      {user?.email && <span className="app-more-account-email">{user.email}</span>}
                    </div>
                    <span className="app-more-account-role">{user?.role || 'User'}</span>
                  </div>

                  <nav className="app-more-links" aria-label="More workspace pages">
                    {moreItems.map(({ to, label, icon: Icon }) => (
                      <NavLink
                        key={to}
                        to={to}
                        end
                        onClick={event => navigateFromMore(event, to)}
                        className={({ isActive }) => `app-more-link${isActive ? ' is-active' : ''}`}
                      >
                        <Icon size={19} strokeWidth={1.8} aria-hidden="true" />
                        <span>{label}</span>
                        <ChevronRight size={17} className="app-more-chevron" aria-hidden="true" />
                      </NavLink>
                    ))}
                  </nav>

                  <div className="app-more-footer">
                    <StatusIndicator isOnline={isOnline} isSyncing={isSyncing} pendingCount={pendingCount} />
                    <button type="button" className="app-more-logout" onClick={logoutFromMore}>
                      <LogOut size={18} aria-hidden="true" />
                      <span>Log out</span>
                    </button>
                  </div>
                </motion.section>
              </>
            )}
          </AnimatePresence>
        </Portal>
      </div>
    </MotionConfig>
  );
}
