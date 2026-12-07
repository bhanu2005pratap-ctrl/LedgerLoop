import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Crown,
  Link2,
  Mail,
  Pencil,
  ReceiptText,
  RotateCcw,
  Tag,
  Trash2,
  UserMinus,
  UserPlus,
  UsersRound,
  HandCoins,
  History,
} from 'lucide-react';
import { fetchGroupActivity } from '../api/groupActivity';
import { getApiErrorMessage } from '../api/client';
import Button from './Button';
import EmptyState from './EmptyState';
import { formatINRFromPaise } from '../utils/money';
import './GroupActivity.css';

function dateKey(value) {
  const date = new Date(value);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function dayLabel(value) {
  const date = new Date(value);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (dateKey(date) === dateKey(today)) return 'Today';
  if (dateKey(date) === dateKey(yesterday)) return 'Yesterday';
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }).format(date);
}

function timeLabel(value) {
  return new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit' }).format(new Date(value));
}

function activityPresentation(activity) {
  const details = activity.details || {};
  const actor = activity.actorName || 'A group member';
  const amount = Number.isSafeInteger(details.amountPaise)
    ? formatINRFromPaise(details.amountPaise)
    : null;

  switch (activity.type) {
    case 'group.created':
      return { icon: UsersRound, tone: 'green', title: `${actor} created the group`, description: details.groupName || 'Group created' };
    case 'group.renamed':
      return { icon: Pencil, tone: 'amber', title: `${actor} renamed the group`, description: `${details.previousName || 'Previous name'} → ${details.newName || 'New name'}` };
    case 'expense.created':
      return { icon: ReceiptText, tone: 'green', title: `${actor} added an expense`, description: details.description || 'New group expense', amount };
    case 'expense.corrected':
      return {
        icon: Pencil,
        tone: 'amber',
        title: `${actor} corrected an expense`,
        description: `${details.previousDescription || 'Previous expense'}${Number.isSafeInteger(details.previousAmountPaise) ? ` · ${formatINRFromPaise(details.previousAmountPaise)}` : ''} → ${details.description || 'Updated expense'}${amount ? ` · ${amount}` : ''}`,
        note: details.reason || null,
      };
    case 'expense.reversed':
      return { icon: RotateCcw, tone: 'amber', title: `${actor} reversed an expense`, description: details.description || 'Group expense', amount, note: details.reason || null };
    case 'expense.deleted':
      return { icon: Trash2, tone: 'red', title: `${actor} deleted an expense`, description: details.description || 'Group expense', amount, note: details.reason || null };
    case 'expense.category_changed':
      return { icon: Tag, tone: 'amber', title: `${actor} changed an expense category`, description: details.description || 'Group expense', note: `${details.previousCategory || 'Uncategorized'} → ${details.category || 'Uncategorized'}` };
    case 'settlement.recorded':
      return { icon: HandCoins, tone: 'blue', title: `${actor} recorded a settlement`, description: `${details.fromMemberName || actor} paid ${details.toMemberName || 'a group member'}`, amount };
    case 'member.invited':
      return { icon: Mail, tone: 'blue', title: `${actor} sent a group invitation`, description: details.inviteeName ? `Invitation for ${details.inviteeName}` : 'Invitation sent by email', note: details.emailStatus === 'failed' ? 'Email delivery failed; invitation link is available to share' : null };
    case 'member.invitation_resent':
      return { icon: Mail, tone: 'blue', title: `${actor} resent a group invitation`, description: details.inviteeName ? `Invitation for ${details.inviteeName}` : 'Invitation resent by email', note: details.emailStatus === 'failed' ? 'Email delivery failed' : null };
    case 'member.invitation_revoked':
      return { icon: Mail, tone: 'muted', title: `${actor} revoked a group invitation`, description: 'The invitation can no longer be accepted' };
    case 'member.invitation_declined':
      return { icon: Mail, tone: 'muted', title: `${actor} declined a group invitation`, description: 'The invitation was declined' };
    case 'member.joined':
      return { icon: UserPlus, tone: 'green', title: `${details.memberName || actor} joined the group`, description: details.joinedVia === 'shareable_link' ? 'Joined using a shareable group link' : details.joinedVia === 'email_invitation' ? 'Joined using an email invitation' : details.joinedVia === 'owner_added' ? 'Added by the group owner' : details.joinedVia === 'group_creation' ? 'Added when the group was created' : 'Joined the group' };
    case 'member.left':
      return { icon: UserMinus, tone: 'muted', title: `${details.memberName || actor} left the group`, description: 'Membership ended' };
    case 'member.removed':
      return { icon: UserMinus, tone: 'red', title: `${actor} removed a member`, description: `${details.memberName || 'A member'} left the group` };
    case 'ownership.transferred':
      return { icon: Crown, tone: 'amber', title: `${actor} transferred group ownership`, description: `New owner: ${details.newOwnerName || 'Group member'}` };
    case 'join_link.created':
      return { icon: Link2, tone: 'blue', title: `${actor} generated a shareable join link`, description: 'A new link was created; the previous active link was replaced' };
    case 'join_link.revoked':
      return { icon: Link2, tone: 'muted', title: `${actor} revoked a shareable join link`, description: 'The link can no longer be used to join this group' };
    default:
      return { icon: History, tone: 'muted', title: `${actor} updated the group`, description: 'A group activity was recorded' };
  }
}

function activityHref(groupId, activity) {
  if (activity.entityType === 'expense' && activity.entityId) {
    return `/groups/${groupId}/expenses/${activity.entityId}`;
  }
  if (activity.entityType === 'settlement') return `/groups/${groupId}/settlements`;
  return null;
}

export default function GroupActivityFeed({ groupId, limit = 20, compact = false }) {
  const [activities, setActivities] = useState([]);
  const [pagination, setPagination] = useState({ hasMore: false, nextCursor: null });
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');

  const loadFirstPage = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await fetchGroupActivity(groupId, { limit });
      setActivities(result.activities || []);
      setPagination(result.pagination || { hasMore: false, nextCursor: null });
    } catch (requestError) {
      setError(getApiErrorMessage(requestError, 'Could not load group activity.'));
    } finally {
      setLoading(false);
    }
  }, [groupId, limit]);

  useEffect(() => { loadFirstPage(); }, [loadFirstPage]);

  const loadMore = async () => {
    if (!pagination.nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const result = await fetchGroupActivity(groupId, { limit, cursor: pagination.nextCursor });
      setActivities((current) => {
        const seen = new Set(current.map((item) => String(item._id)));
        return [...current, ...(result.activities || []).filter((item) => !seen.has(String(item._id)))];
      });
      setPagination(result.pagination || { hasMore: false, nextCursor: null });
    } catch (requestError) {
      setError(getApiErrorMessage(requestError, 'Could not load more group activity.'));
    } finally {
      setLoadingMore(false);
    }
  };

  const dayGroups = useMemo(() => {
    const groups = [];
    const byDate = new Map();
    activities.forEach((activity) => {
      const key = dateKey(activity.createdAt);
      if (!byDate.has(key)) {
        const group = { key, label: dayLabel(activity.createdAt), items: [] };
        byDate.set(key, group);
        groups.push(group);
      }
      byDate.get(key).items.push(activity);
    });
    return groups;
  }, [activities]);

  if (loading) return <p className="group-activity-state">Loading group activity…</p>;
  if (error && activities.length === 0) return <div className="inline-alert" role="alert">{error}</div>;
  if (activities.length === 0) {
    return <EmptyState icon={History} title="No group activity yet" description="Expenses, settlements and membership changes will appear here as your group uses LedgerLoop." />;
  }

  return (
    <div className={`group-activity-feed${compact ? ' group-activity-feed-compact' : ''}`}>
      {error && <div className="inline-alert" role="alert">{error}</div>}
      {dayGroups.map((group) => (
        <section className="group-activity-day" key={group.key}>
          <h3>{group.label}</h3>
          <div className="group-activity-items">
            {group.items.map((activity) => {
              const presentation = activityPresentation(activity);
              const Icon = presentation.icon;
              const href = activityHref(groupId, activity);
              return (
                <article className="group-activity-item" key={activity._id}>
                  <span className={`group-activity-icon group-activity-icon-${presentation.tone}`}><Icon size={16} /></span>
                  <div className="group-activity-copy">
                    <strong>{presentation.title}</strong>
                    {presentation.description && <span>{presentation.description}</span>}
                    {presentation.note && <small>{presentation.note}</small>}
                    {href && <Link className="group-activity-action" to={href}>{activity.entityType === 'settlement' ? 'View settlements' : 'View expense'} <ArrowRight size={13} /></Link>}
                  </div>
                  <div className="group-activity-side">
                    {presentation.amount && <strong>{presentation.amount}</strong>}
                    <time dateTime={activity.createdAt}>{timeLabel(activity.createdAt)}</time>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      ))}
      {pagination.hasMore && (
        <div className="group-activity-load-more">
          <Button variant="secondary" size="sm" loading={loadingMore} disabled={loadingMore} onClick={loadMore}>Load more activity</Button>
        </div>
      )}
    </div>
  );
}
