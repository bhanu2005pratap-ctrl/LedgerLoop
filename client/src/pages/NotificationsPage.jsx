import { useCallback, useEffect, useState } from 'react';
import { Bell, Mail, Wallet } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import PageHeader from '../components/PageHeader';
import EmptyState from '../components/EmptyState';
import LoadingState from '../components/LoadingState';
import { useToast } from '../context/ToastContext';
import { getApiErrorMessage } from '../api/client';
import {
  fetchMyNotifications,
  markNotificationRead,
  notifyNotificationsUpdated,
} from '../api/notifications';
import '../styles/notifications.css';

function timeLabel(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit',
  }).format(date);
}

function NotificationIcon({ type }) {
  if (type === 'group_invitation') return <Mail size={18} />;
  if (type === 'budget_threshold') return <Wallet size={18} />;
  return <Bell size={18} />;
}

export default function NotificationsPage() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [openingId, setOpeningId] = useState('');

  const loadNotifications = useCallback(async () => {
    setError('');
    try {
      const result = await fetchMyNotifications(100);
      setNotifications(result.notifications || []);
      setUnreadCount(Number(result.unreadCount || 0));
    } catch (requestError) {
      setError(getApiErrorMessage(requestError, 'Could not load notifications.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadNotifications(); }, [loadNotifications]);

  async function handleOpen(notification) {
    setOpeningId(notification._id);
    try {
      if (!notification.readAt) {
        await markNotificationRead(notification._id);
        setNotifications((current) => current.map((item) => item._id === notification._id
          ? { ...item, readAt: new Date().toISOString() }
          : item));
        setUnreadCount((count) => Math.max(0, count - 1));
        notifyNotificationsUpdated();
      }
      if (notification.actionUrl) navigate(notification.actionUrl);
    } catch (requestError) {
      toast(getApiErrorMessage(requestError, 'Could not open this notification.'), 'error');
    } finally {
      setOpeningId('');
    }
  }

  if (loading) return <LoadingState label="Loading notifications…" />;

  return (
    <div className="page-stack notifications-page">
      <PageHeader
        eyebrow="YOUR UPDATES"
        title="Notifications"
        description={unreadCount ? `${unreadCount} unread notification${unreadCount === 1 ? '' : 's'}.` : 'You are all caught up.'}
      />

      {error && <div className="inline-alert" role="alert">{error}<button type="button" onClick={loadNotifications}>Retry</button></div>}

      {notifications.length === 0 ? (
        <EmptyState icon={Bell} title="No notifications yet" description="Group invitations and monthly budget alerts will appear here." />
      ) : (
        <section className="panel notification-list" aria-label="Your notifications">
          {notifications.map((notification) => (
            <button
              type="button"
              className={`notification-row ${notification.readAt ? 'notification-read' : 'notification-unread'}`}
              key={notification._id}
              onClick={() => handleOpen(notification)}
              disabled={openingId === notification._id}
            >
              <span className={`notification-icon ${notification.type === 'budget_threshold' ? 'notification-budget-icon' : 'notification-invitation-icon'}`}>
                <NotificationIcon type={notification.type} />
              </span>
              <span className="notification-content">
                <span className="notification-heading">
                  <strong>{notification.title}</strong>
                  {!notification.readAt && <span className="notification-unread-dot" aria-label="Unread" />}
                </span>
                <span className="notification-message">{notification.message}</span>
                <span className="notification-meta">
                  {timeLabel(notification.createdAt)}
                  {notification.type === 'budget_threshold' && notification.emailStatus === 'failed' && <span>Email delivery failed</span>}
                  {notification.type === 'group_invitation' && notification.emailStatus === 'failed' && <span>In-app alert available · email delivery failed</span>}
                </span>
              </span>
              {notification.actionUrl && <span className="notification-action">View</span>}
            </button>
          ))}
        </section>
      )}
    </div>
  );
}
