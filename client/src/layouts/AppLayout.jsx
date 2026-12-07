import { useCallback, useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  ChevronDown,
  Command,
  LayoutDashboard,
  BarChart3,
  PiggyBank,
  LogOut,
  Menu,
  UsersRound,
  WalletCards,
  X,
  MailOpen,
  UserRound,
  Bell,
  ShieldCheck,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import Avatar from '../components/Avatar';
import { fetchMyInvitations } from '../api/invitations';
import { fetchMyNotifications } from '../api/notifications';
import '../styles/invitations.css';
import '../styles/notifications.css';

const navigation = [
  { label: 'Overview', to: '/dashboard', icon: LayoutDashboard },
  { label: 'Analytics', to: '/analytics', icon: BarChart3 },
  { label: 'Budgets', to: '/budgets', icon: PiggyBank },
  { label: 'Non-Group Expenses', to: '/direct-expenses', icon: UserRound },
  { label: 'My groups', to: '/groups', icon: UsersRound },
  { label: 'Invitations', to: '/invitations', icon: MailOpen },
];

function getPageTitle(pathname) {
  if (pathname === '/dashboard' || pathname === '/') return 'Overview';
  if (pathname === '/groups') return 'My groups';
  if (pathname === '/analytics') return 'Analytics';
  if (pathname === '/budgets') return 'Budgets';
  if (pathname === '/direct-expenses') return 'Non-Group Expenses';
  if (pathname.includes('/direct-expenses/new')) return 'Add a non-group expense';
  if (pathname.includes('/direct-expenses/') && pathname.includes('/correct')) return 'Correct non-group expense';
  if (pathname.startsWith('/direct-expenses/')) return 'Non-Group Ledger';
  if (pathname === '/invitations') return 'Invitations';
  if (pathname === '/notifications') return 'Notifications';
  if (pathname === '/admin') return 'Admin overview';
  if (pathname === '/admin/users') return 'User directory';
  if (pathname.includes('/settlements')) return 'Settlements';
  if (pathname.includes('/expenses/new')) return 'Add an expense';
  if (pathname.startsWith('/groups/')) return 'Group details';
  return 'Workspace';
}

export default function AppLayout() {
  const { user, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [pendingInvitationCount, setPendingInvitationCount] = useState(0);
  const [unreadNotificationCount, setUnreadNotificationCount] = useState(0);
  const [notificationBadgeDismissed, setNotificationBadgeDismissed] = useState(false);
  const lastUnreadNotificationCount = useRef(null);
  const title = getPageTitle(location.pathname);
  const isGroupDetailsPage = /^\/groups\/[^/]+\/?$/.test(location.pathname);

  const updateUnreadNotificationCount = useCallback((result) => {
    const nextCount = Number(result.unreadCount || 0);
    const previousCount = lastUnreadNotificationCount.current;

    // Opening the notification screen dismisses the current badge. Show it
    // again only when the unread count grows because new notifications arrive.
    if (previousCount !== null && nextCount > previousCount) {
      setNotificationBadgeDismissed(false);
    }

    lastUnreadNotificationCount.current = nextCount;
    setUnreadNotificationCount(nextCount);
  }, []);

  const handleNotificationBellClick = () => {
    setNotificationBadgeDismissed(true);
    navigate('/notifications');
  };

  useEffect(() => {
    // Keep badge-dismissal state scoped to the currently signed-in account.
    lastUnreadNotificationCount.current = null;
    setNotificationBadgeDismissed(false);
  }, [user?._id]);

  useEffect(() => {
    let active = true;
    const refreshCount = () => {
      fetchMyInvitations()
        .then((items) => {
          if (active) setPendingInvitationCount(items.length);
          // The invitation inbox can materialize notifications for recipients
          // who registered after the original invitation was sent. Refresh the
          // bell count after that server-side materialization has completed.
          return fetchMyNotifications(1);
        })
        .then((result) => {
          if (active) updateUnreadNotificationCount(result);
        })
        .catch(() => {
          if (active) {
            setPendingInvitationCount(0);
            setUnreadNotificationCount(0);
          }
        });
    };
    refreshCount();
    window.addEventListener('ledgerloop:invitations-updated', refreshCount);
    return () => {
      active = false;
      window.removeEventListener('ledgerloop:invitations-updated', refreshCount);
    };
  }, [location.pathname, user?._id, updateUnreadNotificationCount]);

  useEffect(() => {
    let active = true;
    const refreshNotifications = () => {
      fetchMyNotifications(1)
        .then((result) => { if (active) updateUnreadNotificationCount(result); })
        .catch(() => { if (active) setUnreadNotificationCount(0); });
    };
    refreshNotifications();
    const interval = window.setInterval(refreshNotifications, 60000);
    window.addEventListener('ledgerloop:notifications-updated', refreshNotifications);
    window.addEventListener('focus', refreshNotifications);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener('ledgerloop:notifications-updated', refreshNotifications);
      window.removeEventListener('focus', refreshNotifications);
    };
  }, [location.pathname, user?._id, updateUnreadNotificationCount]);

  const handleLogout = () => {
    logout();
    navigate('/login', { replace: true });
  };

  return (
    <div className="app-shell">
      {mobileOpen && <button className="mobile-scrim" onClick={() => setMobileOpen(false)} aria-label="Close navigation" />}
      <aside className={`sidebar ${mobileOpen ? 'sidebar-open' : ''}`}>
        <div className="brand-lockup">
          <div className="brand-mark"><Command size={19} strokeWidth={2.4} /></div>
          <span>ledger<span className="brand-light">loop</span></span>
          <button className="icon-button mobile-close" onClick={() => setMobileOpen(false)} aria-label="Close menu"><X size={18} /></button>
        </div>

        <div className="workspace-switcher">
          <div className="workspace-avatar">L</div>
          <div className="workspace-text"><strong>Personal workspace</strong><span>Your shared groups</span></div>
          <ChevronDown size={15} />
        </div>

        <div className="sidebar-section-label">WORKSPACE</div>
        <nav className="sidebar-nav" aria-label="Main navigation">
          {navigation.map(({ label, to, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) => `nav-link ${isActive ? 'nav-link-active' : ''}`}
              onClick={() => setMobileOpen(false)}
            >
              <Icon size={18} strokeWidth={1.9} />
              <span>{label}</span>
              {label === 'Invitations' && pendingInvitationCount > 0 && (
                <span className="nav-link-count" aria-label={`${pendingInvitationCount} pending invitations`}>
                  {pendingInvitationCount > 9 ? '9+' : pendingInvitationCount}
                </span>
              )}
            </NavLink>
          ))}
        </nav>
        {user?.role === 'admin' && (
          <>
            <div className="sidebar-section-label admin-sidebar-label">ADMINISTRATION</div>
            <nav className="sidebar-nav" aria-label="Administrator navigation">
              <NavLink
                to="/admin"
                className={({ isActive }) => `nav-link ${isActive || location.pathname.startsWith('/admin/') ? 'nav-link-active' : ''}`}
                onClick={() => setMobileOpen(false)}
              >
                <ShieldCheck size={18} strokeWidth={1.9} />
                <span>Admin overview</span>
              </NavLink>
            </nav>
          </>
        )}

        <div className="sidebar-promo">
          <div className="promo-icon"><WalletCards size={17} /></div>
          <strong>Keep every rupee in sync.</strong>
          <p>Track shared spending and settle up without the awkward math.</p>
          <span className="promo-decoration">₹</span>
        </div>

        <div className="sidebar-bottom">
          <div className="sidebar-profile">
            <Avatar name={user?.name} size="md" />
            <div className="profile-copy"><strong>{user?.name || 'Your account'}</strong><span>{user?.email || ''}</span></div>
            <button className="icon-button profile-logout" onClick={handleLogout} title="Sign out" aria-label="Sign out"><LogOut size={17} /></button>
          </div>
        </div>
      </aside>

      <div className={`main-column${isGroupDetailsPage ? ' main-column-group-detail' : ''}`}>
        <header className="topbar">
          <div className="topbar-left">
            <button className="icon-button mobile-menu-button" onClick={() => setMobileOpen(true)} aria-label="Open navigation"><Menu size={21} /></button>
            <div className="breadcrumbs"><span>Workspace</span><span className="breadcrumb-slash">/</span><strong>{title}</strong></div>
          </div>
          <div className="topbar-right">
            <button
              type="button"
              className="notification-bell-button"
              onClick={handleNotificationBellClick}
              aria-label={unreadNotificationCount > 0 ? `${unreadNotificationCount} unread notifications` : 'Notifications'}
              title="Notifications"
            >
              <Bell size={17} />
              {unreadNotificationCount > 0 && !notificationBadgeDismissed && (
                <span className="notification-bell-count">{unreadNotificationCount > 99 ? '99+' : unreadNotificationCount}</span>
              )}
            </button>
            <span className="secure-indicator"><span className="secure-dot" /> Connected workspace</span>
            <div className="topbar-divider" />
            <Avatar name={user?.name} size="sm" />
            <div className="topbar-user"><strong>{user?.name}</strong><span>Account</span></div>
            <button className="icon-button topbar-logout" onClick={handleLogout} aria-label="Sign out" title="Sign out"><LogOut size={17} /></button>
          </div>
        </header>

        <main className={`page-content${isGroupDetailsPage ? ' page-content-group-detail' : ''}`}>
          <Outlet />
        </main>
        <footer className="app-footer">
          <span>© {new Date().getFullYear()} LedgerLoop</span>
          <span>Shared expenses, clearly settled.</span>
        </footer>
      </div>

      <nav className="mobile-bottom-nav" aria-label="Mobile navigation">
        <NavLink to="/dashboard" end className={({ isActive }) => `mobile-bottom-nav-link ${isActive ? 'mobile-bottom-nav-link-active' : ''}`}>
          <LayoutDashboard size={19} strokeWidth={2} />
          <span>Home</span>
        </NavLink>
        <NavLink to="/analytics" className={({ isActive }) => `mobile-bottom-nav-link ${isActive ? 'mobile-bottom-nav-link-active' : ''}`}>
          <BarChart3 size={19} strokeWidth={2} />
          <span>Insights</span>
        </NavLink>
        <NavLink to="/budgets" className={({ isActive }) => `mobile-bottom-nav-link ${isActive ? 'mobile-bottom-nav-link-active' : ''}`}>
          <PiggyBank size={19} strokeWidth={2} />
          <span>Budgets</span>
        </NavLink>
        <NavLink to="/groups" className={({ isActive }) => `mobile-bottom-nav-link ${isActive ? 'mobile-bottom-nav-link-active' : ''}`}>
          <UsersRound size={19} strokeWidth={2} />
          <span>Groups</span>
        </NavLink>
      </nav>
    </div>
  );
}
