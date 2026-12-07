import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  Plus,
  Sparkles,
  TrendingUp,
  UsersRound,
  Wallet,
  WalletCards,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { fetchGroups } from '../api/groups';
import { fetchAnalytics, fetchBalances, fetchExpenses } from '../api/finance';
import { fetchDirectPeople } from '../api/directExpenses';
import { getApiErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import PageHeader from '../components/PageHeader';
import Button from '../components/Button';
import StatCard from '../components/StatCard';
import Avatar from '../components/Avatar';
import EmptyState from '../components/EmptyState';
import LoadingState from '../components/LoadingState';
import ExpenseItem from '../components/ExpenseItem';
import { formatINRFromPaise, formatShortDate } from '../utils/money';

function memberBalanceForUser(balances, userId) {
  return balances.find((item) => String(item.memberId) === String(userId))?.balancePaise || 0;
}

function compactSpendLabel(value) {
  if (value >= 100000) return `₹${(value / 100000).toFixed(1)}L`;
  if (value >= 1000) return `₹${(value / 1000).toFixed(1)}k`;
  return `₹${Math.round(value)}`;
}

function MobileGroupSpendChart({ groups }) {
  const entries = groups.slice(0, 6).map((group) => ({
    ...group,
    spendRupees: Number(group.spendPaise || 0) / 100,
  }));
  if (!entries.length) return null;

  const chart = { width: 360, height: 220, left: 52, right: 352, top: 14, bottom: 177 };
  const plotWidth = chart.right - chart.left;
  const plotHeight = chart.bottom - chart.top;
  const maxValue = Math.max(1, ...entries.map((group) => group.spendRupees));
  const domainMax = maxValue * 1.12;
  const slotWidth = plotWidth / entries.length;
  const barWidth = Math.min(32, slotWidth * 0.56);
  const colors = ['#2b806d', '#8bb9ad', '#b1c9df', '#d8b18b', '#a7a1c9', '#8fa9a0'];

  return (
    <svg className="dashboard-mobile-chart" viewBox={`0 0 ${chart.width} ${chart.height}`} role="img" aria-label="Group spending this month">
      {[0, 1, 2, 3, 4].map((tick) => {
        const y = chart.top + (tick / 4) * plotHeight;
        const value = domainMax * (1 - tick / 4);
        return (
          <g key={tick}>
            <line x1={chart.left} x2={chart.right} y1={y} y2={y} stroke="#e9f0eb" strokeDasharray={tick === 4 ? undefined : '3 5'} />
            <text x={chart.left - 8} y={y + 3} textAnchor="end" className="dashboard-mobile-axis-label">{compactSpendLabel(value)}</text>
          </g>
        );
      })}
      {entries.map((group, index) => {
        const height = (group.spendRupees / domainMax) * plotHeight;
        const x = chart.left + (index * slotWidth) + ((slotWidth - barWidth) / 2);
        const y = chart.bottom - height;
        const label = group.name.length > 6 ? `${group.name.slice(0, 5)}…` : group.name;
        return (
          <g key={group._id}>
            <rect x={x} y={y} width={barWidth} height={Math.max(0, height)} rx="5" fill={colors[index % colors.length]}>
              <title>{`${group.name}: ${formatINRFromPaise(group.spendPaise)}`}</title>
            </rect>
            <text x={x + barWidth / 2} y={chart.bottom + 19} textAnchor="middle" className="dashboard-mobile-axis-label">{label}</text>
          </g>
        );
      })}
    </svg>
  );
}

export default function DashboardPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [data, setData] = useState({ groups: [], recentExpenses: [], balances: [], directLedgers: [], spendAnalyticsAvailable: true });

  useEffect(() => {
    let active = true;

    async function loadDashboard() {
      setLoading(true);
      setError('');
      try {
        const [groups, currentMonthAnalytics, directLedgers] = await Promise.all([
          fetchGroups(),
          fetchAnalytics('1m').catch(() => null),
          // Non-group balances are independent of group loading. A failure in
          // this endpoint should not prevent the main dashboard from rendering.
          fetchDirectPeople().catch(() => []),
        ]);
        const groupSpendById = new Map(
          (currentMonthAnalytics?.groups || []).map((item) => [String(item.groupId), item.groupSpendPaise]),
        );
        const groupDetails = await Promise.all(groups.map(async (group) => {
          const [balancesResult, expensesResult] = await Promise.allSettled([
            fetchBalances(group._id),
            fetchExpenses(group._id, { page: 1, limit: 100 }),
          ]);
          return {
            group,
            balances: balancesResult.status === 'fulfilled' ? balancesResult.value : [],
            expenses: expensesResult.status === 'fulfilled' ? expensesResult.value.expenses : [],
          };
        }));

        const enrichedGroups = groupDetails.map((item) => ({
          ...item.group,
          myBalancePaise: memberBalanceForUser(item.balances, user?._id),
          spendPaise: groupSpendById.get(String(item.group._id)) || 0,
          recentExpenseCount: item.expenses.length,
        }));
        const recentExpenses = groupDetails.flatMap((item) =>
          item.expenses.map((expense) => ({ ...expense, groupName: item.group.name, groupId: item.group._id })),
        ).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 7);
        const balances = groupDetails.flatMap((item) => item.balances.map((balance) => ({
          ...balance,
          groupName: item.group.name,
          groupId: item.group._id,
        })));

        if (active) setData({ groups: enrichedGroups, recentExpenses, balances, directLedgers, spendAnalyticsAvailable: Boolean(currentMonthAnalytics) });
      } catch (requestError) {
        if (active) setError(getApiErrorMessage(requestError, 'We could not load your workspace.'));
      } finally {
        if (active) setLoading(false);
      }
    }

    loadDashboard();
    return () => { active = false; };
  }, [user?._id]);

  const summary = useMemo(() => {
    const mine = data.balances.filter((item) => String(item.memberId) === String(user?._id));
    const net = mine.reduce((sum, item) => sum + item.balancePaise, 0);
    const owedToYou = mine.filter((item) => item.balancePaise > 0).reduce((sum, item) => sum + item.balancePaise, 0);
    const youOwe = mine.filter((item) => item.balancePaise < 0).reduce((sum, item) => sum + Math.abs(item.balancePaise), 0);
    return { net, owedToYou, youOwe };
  }, [data, user?._id]);

  if (loading) return <LoadingState label="Gathering your group balances…" />;

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="YOUR MONEY, IN GOOD COMPANY"
        title={`Good ${getGreeting()}, ${user?.name?.split(' ')[0] || 'there'}.`}
        description="Here’s the latest on the shared expenses you’re part of."
        actions={<Button onClick={() => navigate('/groups')}><Plus size={17} /> New group</Button>}
      />

      {error && <div className="inline-alert" role="alert">{error}</div>}

      <section className="stats-grid">
        <StatCard label="Net balance" value={formatINRFromPaise(summary.net)} note={summary.net > 0 ? 'You are owed overall' : summary.net < 0 ? 'You owe overall' : 'You are all settled up'} icon={Wallet} tone="mint" />
        <StatCard label="You’re owed" value={formatINRFromPaise(summary.owedToYou)} note="Across your groups" icon={ArrowDownLeft} tone="blue" />
        <StatCard label="You owe" value={formatINRFromPaise(summary.youOwe)} note="Across your groups" icon={ArrowUpRight} tone="peach" />
        <StatCard label="Groups joined" value={String(data.groups.length).padStart(2, '0')} note="Shared spaces you’re in" icon={UsersRound} tone="lilac" />
      </section>

      <section className="dashboard-grid dashboard-balance-grid">
        <div className="panel balance-panel">
          <div className="panel-heading"><div><span className="eyebrow">YOUR GROUPS</span><h2>Balances by group</h2><p>Your net position in each space</p></div><Link to="/groups" className="icon-link" aria-label="View all groups"><ArrowRight size={18} /></Link></div>
          {data.groups.length === 0 ? (
            <EmptyState icon={UsersRound} title="No groups yet" description="Start a group for a trip, home or shared plan." action={<Link to="/groups" className="text-link">Explore groups <ArrowRight size={15} /></Link>} />
          ) : (
            <div className="balance-group-list">
              {data.groups.slice(0, 5).map((group) => (
                <Link className="balance-group-row" to={`/groups/${group._id}`} key={group._id}>
                  <div className="group-dot-icon"><UsersRound size={17} /></div>
                  <div className="balance-group-copy"><strong>{group.name}</strong><span>{group.members?.filter((member) => member.membershipStatus !== 'inactive').length || 0} members</span></div>
                  <div className={`balance-group-value ${group.myBalancePaise > 0 ? 'positive' : group.myBalancePaise < 0 ? 'negative' : 'neutral'}`}>
                    <strong>{formatINRFromPaise(Math.abs(group.myBalancePaise))}</strong>
                    <span>{group.myBalancePaise > 0 ? 'You’re owed' : group.myBalancePaise < 0 ? 'You owe' : 'Settled'}</span>
                  </div>
                </Link>
              ))}
            </div>
          )}
          {data.groups.length > 5 && <Link to="/groups" className="panel-bottom-link">View all {data.groups.length} groups <ArrowRight size={14} /></Link>}
        </div>

        <div className="panel balance-panel non-group-balance-panel">
          <div className="panel-heading">
            <div><span className="eyebrow">PERSONAL SHARING</span><h2>Non-Group Balances</h2><p>Your position in each independent participant ledger</p></div>
            <Link to="/direct-expenses" className="icon-link" aria-label="View all Non-Group Expenses"><ArrowRight size={18} /></Link>
          </div>
          {data.directLedgers.length === 0 ? (
            <EmptyState icon={WalletCards} title="No Non-Group balances yet" description="Shared expenses with people outside your groups will appear here." action={<Link to="/direct-expenses" className="text-link">Open Non-Group Expenses <ArrowRight size={15} /></Link>} />
          ) : (
            <div className="balance-group-list">
              {data.directLedgers.slice(0, 5).map((ledger) => {
                const otherPeople = (ledger.participants || []).filter((person) => String(person._id) !== String(user?._id));
                const names = otherPeople.map((person) => person.name).filter(Boolean);
                const title = names.length > 2 ? `${names.slice(0, 2).join(', ')} +${names.length - 2} others` : names.join(', ') || 'Shared ledger';
                const balancePaise = Number(ledger.currentBalancePaise || 0);
                return (
                  <Link className="balance-group-row direct-balance-group-row" to={`/direct-expenses/ledger/${ledger.ledgerSlug}`} key={ledger.ledgerSlug}>
                    <div className="group-dot-icon"><WalletCards size={17} /></div>
                    <div className="balance-group-copy"><strong>{title}</strong><span>{ledger.participants?.length || 0} participants · Last activity {formatShortDate(ledger.lastActivityAt)}</span></div>
                    <div className={`balance-group-value ${balancePaise > 0 ? 'positive' : balancePaise < 0 ? 'negative' : 'neutral'}`}>
                      <strong>{formatINRFromPaise(Math.abs(balancePaise))}</strong>
                      <span>{balancePaise > 0 ? 'You’re owed' : balancePaise < 0 ? 'You owe' : 'Settled'}</span>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
          {data.directLedgers.length > 5 && <Link to="/direct-expenses" className="panel-bottom-link">View all {data.directLedgers.length} Non-Group ledgers <ArrowRight size={14} /></Link>}
        </div>
      </section>

      <section className="panel recent-panel">
        <div className="panel-heading">
          <div><span className="eyebrow">THE LATEST</span><h2>Recent activity</h2><p>Expenses recently added to your groups</p></div>
          <Link to="/groups" className="subtle-link">Explore groups <ArrowRight size={15} /></Link>
        </div>
        {data.recentExpenses.length === 0 ? (
          <EmptyState icon={Sparkles} title="Nothing to catch up on" description="When someone adds an expense to your group, it’ll show up here." />
        ) : (
          <div className="expense-list">
            {data.recentExpenses.slice(0, 5).map((expense) => (
              <ExpenseItem key={expense._id} expense={expense} currentUserId={user?._id} groupName={expense.groupName} onOpen={() => navigate(`/groups/${expense.groupId}/expenses/${expense._id}`)} />
            ))}
          </div>
        )}
      </section>

        <div className="panel spend-panel dashboard-activity-panel">
          <div className="panel-heading">
            <div><span className="eyebrow">AT A GLANCE</span><h2>Group activity</h2><p>Recorded spend this month by group</p></div>
            <span className="panel-icon"><TrendingUp size={18} /></span>
          </div>
          {data.groups.length === 0 ? (
            <EmptyState icon={WalletCards} title="Your activity starts here" description="Create a group to start tracking shared spending." action={<Link className="text-link" to="/groups">Create your first group <ArrowRight size={15} /></Link>} />
          ) : (
            <div className="chart-wrap">
              <div className="dashboard-desktop-chart">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.groups.slice(0, 6).map((group) => ({ name: shorten(group.name), spend: group.spendPaise / 100 }))} margin={{ top: 12, right: 12, left: -17, bottom: 0 }}>
                    <CartesianGrid stroke="#eef1f2" vertical={false} />
                    <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fill: '#7c8989', fontSize: 11 }} dy={9} />
                    <YAxis axisLine={false} tickLine={false} tick={{ fill: '#9ba4a3', fontSize: 10 }} tickFormatter={compactSpendLabel} />
                    <Tooltip formatter={(value) => [formatINRFromPaise(Math.round(value * 100)), 'Recorded spend']} cursor={{ fill: '#f5f8f7' }} contentStyle={{ border: '1px solid #e8eeeb', borderRadius: 12, boxShadow: '0 8px 24px rgba(20,40,35,.08)' }} />
                    <Bar dataKey="spend" radius={[7, 7, 2, 2]} maxBarSize={42}>
                      {data.groups.slice(0, 6).map((group, index) => <Cell key={group._id} fill={['#2b806d', '#8bb9ad', '#b1c9df', '#d8b18b', '#a7a1c9', '#8fa9a0'][index % 6]} />)}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <MobileGroupSpendChart groups={data.groups} />
            </div>
          )}
          <div className="chart-footnote"><span className="chart-legend-dot" /> {data.spendAnalyticsAvailable ? 'Current-month active expense totals · reversals and deletions excluded' : 'Current-month spending summary is unavailable. Open Analytics and refresh to retry.'}</div>
        </div>

      <div className="dashboard-bottom-note"><div className="note-sparkle"><Sparkles size={16} /></div><span><strong>A little clarity goes a long way.</strong> LedgerLoop keeps the record straight, so your group can focus on the good stuff.</span></div>
    </div>
  );
}

function getGreeting() {
  const hour = new Date().getHours();
  if (hour < 12) return 'morning';
  if (hour < 17) return 'afternoon';
  return 'evening';
}

function shorten(value = '') {
  return value.length > 13 ? `${value.slice(0, 12)}…` : value;
}
