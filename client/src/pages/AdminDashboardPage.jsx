import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity, ArrowRight, Bell, CalendarDays, CheckCircle2, CircleDollarSign,
  ClipboardList, Layers3, ReceiptText, Users, UsersRound,
  WalletCards,
} from 'lucide-react';
import {
  Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import PageHeader from '../components/PageHeader';
import StatCard from '../components/StatCard';
import LoadingState from '../components/LoadingState';
import EmptyState from '../components/EmptyState';
import { fetchAdminOverview } from '../api/admin';
import { getApiErrorMessage } from '../api/client';
import { formatINRFromPaise, formatShortDate } from '../utils/money';
import './AdminPages.css';

function shortDateLabel(value) {
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
    .format(new Date(`${value}T12:00:00+05:30`));
}

export default function AdminDashboardPage() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    fetchAdminOverview()
      .then((result) => { if (active) setData(result); })
      .catch((requestError) => { if (active) setError(getApiErrorMessage(requestError, 'Could not load platform metrics.')); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  if (loading) return <LoadingState label="Loading LedgerLoop admin overview…" />;

  if (error) return (
    <div className="page-stack page-stack-narrow">
      <PageHeader eyebrow="SYSTEM ADMINISTRATION" title="Admin overview" description="Platform-wide registrations and product activity." />
      <div className="inline-alert" role="alert">{error}</div>
    </div>
  );

  const users = data.users;
  const expenseTotal = data.groupExpenses.active + data.nonGroupExpenses.active;
  const activeExpenseValue = data.groupExpenses.activeTotalPaise + data.nonGroupExpenses.activeTotalPaise;
  const settlementCount = data.groupSettlements.total + data.nonGroupSettlements.total;
  const settlementValue = data.groupSettlements.totalPaise + data.nonGroupSettlements.totalPaise;

  return (
    <div className="page-stack admin-page">
      <PageHeader
        eyebrow="SYSTEM ADMINISTRATION"
        title="Admin overview"
        description={`LedgerLoop platform metrics · Updated ${new Date(data.generatedAt).toLocaleString('en-IN')}`}
        actions={<Link to="/admin/users" className="button button-secondary"><Users size={16} /> Manage users <ArrowRight size={15} /></Link>}
      />

      <section className="stats-grid admin-primary-stats">
        <StatCard label="Registered users" value={users.total.toLocaleString('en-IN')} note={`+${users.newLast30Days} in the last 30 days`} icon={Users} tone="mint" />
        <StatCard label="Verified accounts" value={users.verified.toLocaleString('en-IN')} note={`${users.unverified.toLocaleString('en-IN')} awaiting verification`} icon={CheckCircle2} tone="blue" />
        <StatCard label="Groups created" value={data.groups.total.toLocaleString('en-IN')} note={`${data.groups.active} with active members`} icon={UsersRound} tone="peach" />
        <StatCard label="Active expenses" value={expenseTotal.toLocaleString('en-IN')} note={formatINRFromPaise(activeExpenseValue) + ' recorded value'} icon={ReceiptText} tone="lilac" />
      </section>

      <section className="admin-metric-grid">
        <article className="panel admin-metric-panel">
          <div className="admin-metric-icon admin-tone-green"><Layers3 size={18} /></div>
          <span>Group expenses</span>
          <strong>{data.groupExpenses.active.toLocaleString('en-IN')}</strong>
          <small>{formatINRFromPaise(data.groupExpenses.activeTotalPaise)} active value</small>
          <small>{data.groupExpenses.total.toLocaleString('en-IN')} records including inactive history</small>
        </article>
        <article className="panel admin-metric-panel">
          <div className="admin-metric-icon admin-tone-blue"><WalletCards size={18} /></div>
          <span>Non-Group expenses</span>
          <strong>{data.nonGroupExpenses.active.toLocaleString('en-IN')}</strong>
          <small>{formatINRFromPaise(data.nonGroupExpenses.activeTotalPaise)} active value</small>
          <small>{data.nonGroupExpenses.total.toLocaleString('en-IN')} records including inactive history</small>
        </article>
        <article className="panel admin-metric-panel">
          <div className="admin-metric-icon admin-tone-peach"><CircleDollarSign size={18} /></div>
          <span>Settlements</span>
          <strong>{settlementCount.toLocaleString('en-IN')}</strong>
          <small>{formatINRFromPaise(settlementValue)} total recorded</small>
          <small>{data.groupSettlements.total} group · {data.nonGroupSettlements.total} non-group</small>
        </article>
        <article className="panel admin-metric-panel">
          <div className="admin-metric-icon admin-tone-purple"><ClipboardList size={18} /></div>
          <span>Budgets</span>
          <strong>{data.budgets.total.toLocaleString('en-IN')}</strong>
          <small>Personal monthly budgets created</small>
          <small>{data.pendingInvitations} pending group invitations</small>
        </article>
        <article className="panel admin-metric-panel">
          <div className="admin-metric-icon admin-tone-gold"><Bell size={18} /></div>
          <span>Notifications</span>
          <strong>{data.notifications.total.toLocaleString('en-IN')}</strong>
          <small>{data.notifications.unread.toLocaleString('en-IN')} currently unread</small>
          <small>Across all user accounts</small>
        </article>
        <article className="panel admin-metric-panel">
          <div className="admin-metric-icon admin-tone-green"><Activity size={18} /></div>
          <span>Group activity events</span>
          <strong>{data.groupActivities.toLocaleString('en-IN')}</strong>
          <small>Recorded group history events</small>
          <small>Group-scoped; excludes non-group ledgers</small>
        </article>
      </section>

      <section className="admin-content-grid">
        <article className="panel admin-chart-panel">
          <div className="panel-heading">
            <div><span className="eyebrow">GROWTH</span><h2>User registrations</h2><p>New accounts per day over the last 30 days</p></div>
            <span className="panel-icon"><CalendarDays size={18} /></span>
          </div>
          {data.signupTrend.every((item) => item.count === 0) ? (
            <EmptyState icon={Users} title="No new registrations in this period" description="New account registrations will appear here." />
          ) : (
            <div className="admin-chart-wrap">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.signupTrend} margin={{ top: 8, right: 8, left: -24, bottom: 0 }}>
                  <CartesianGrid stroke="#eef1f2" vertical={false} />
                  <XAxis dataKey="date" tickFormatter={shortDateLabel} interval={4} axisLine={false} tickLine={false} tick={{ fill: '#87958e', fontSize: 10 }} />
                  <YAxis allowDecimals={false} axisLine={false} tickLine={false} tick={{ fill: '#9ba7a1', fontSize: 10 }} />
                  <Tooltip labelFormatter={(value) => shortDateLabel(value)} formatter={(value) => [value, 'Registrations']} contentStyle={{ border: '1px solid #e8eeeb', borderRadius: 10, fontSize: 11 }} />
                  <Bar dataKey="count" fill="#43896f" radius={[5, 5, 0, 0]} maxBarSize={23} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
          <div className="admin-growth-foot"><span>Last 7 days</span><strong>{users.newLast7Days}</strong><span>Last 30 days</span><strong>{users.newLast30Days}</strong></div>
        </article>

        <article className="panel admin-recent-panel">
          <div className="panel-heading">
            <div><span className="eyebrow">LATEST ACCOUNTS</span><h2>Recent registrations</h2><p>Most recently created user accounts</p></div>
            <Link to="/admin/users" className="subtle-link">All users <ArrowRight size={14} /></Link>
          </div>
          {data.recentUsers.length === 0 ? <EmptyState icon={Users} title="No users registered yet" description="New accounts will appear here." /> : (
            <div className="admin-recent-list">
              {data.recentUsers.map((person) => (
                <div className="admin-recent-user" key={person._id}>
                  <div className="admin-user-avatar">{String(person.name || '?').trim().charAt(0).toUpperCase()}</div>
                  <div className="admin-user-copy"><strong>{person.name}</strong><span>{person.email}</span></div>
                  <div className="admin-user-status"><span className={`admin-status ${person.emailVerified ? 'is-verified' : 'is-pending'}`}>{person.emailVerified ? 'Verified' : 'Pending'}</span><small>{formatShortDate(person.createdAt)}</small></div>
                </div>
              ))}
            </div>
          )}
        </article>
      </section>

      <section className="panel admin-groups-panel">
        <div className="panel-heading"><div><span className="eyebrow">SHARED SPACES</span><h2>Recently created groups</h2><p>Latest groups across LedgerLoop</p></div><span className="panel-icon"><UsersRound size={18} /></span></div>
        {data.recentGroups.length === 0 ? <EmptyState icon={UsersRound} title="No groups created yet" description="Newly created groups will appear here." /> : (
          <div className="admin-group-list">
            {data.recentGroups.map((group) => (
              <div className="admin-group-row" key={group._id}>
                <div className="group-dot-icon"><UsersRound size={17} /></div>
                <div className="admin-user-copy"><strong>{group.name}</strong><span>Created by {group.createdBy} · {formatShortDate(group.createdAt)}</span></div>
                <span className="admin-group-count">{group.activeMembers} active members</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
