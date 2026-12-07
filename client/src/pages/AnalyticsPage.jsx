import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  BarChart3,
  CalendarDays,
  Coins,
  ReceiptText,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { fetchAnalytics } from '../api/finance';
import { getApiErrorMessage } from '../api/client';
import PageHeader from '../components/PageHeader';
import StatCard from '../components/StatCard';
import EmptyState from '../components/EmptyState';
import LoadingState from '../components/LoadingState';
import Button from '../components/Button';
import { formatINRFromPaise } from '../utils/money';
import { getExpenseCategoryLabel } from '../utils/expenseCategories';
import './AnalyticsPage.css';

const RANGE_OPTIONS = [
  { value: '1m', label: 'This month' },
  { value: '3m', label: '3 months' },
  { value: '6m', label: '6 months' },
  { value: '12m', label: '12 months' },
  { value: 'all', label: 'All time' },
];

function compactRupees(value) {
  if (value >= 100000) return `₹${(value / 100000).toFixed(1)}L`;
  if (value >= 1000) return `₹${(value / 1000).toFixed(1)}k`;
  return `₹${Math.round(value)}`;
}

function MobileTrendChart({ data, metricLabel }) {
  if (!data.length) {
    return <div className="analytics-mobile-chart-empty">No monthly spending data yet.</div>;
  }

  const chart = { width: 360, height: 226, left: 57, right: 350, top: 15, bottom: 181 };
  const plotWidth = chart.right - chart.left;
  const plotHeight = chart.bottom - chart.top;
  const maxValue = Math.max(1, ...data.map((item) => Math.max(0, item.amountRupees)));
  const domainMax = maxValue * 1.12;
  const points = data.map((item, index) => ({
    ...item,
    x: data.length === 1 ? chart.left + plotWidth / 2 : chart.left + (index / (data.length - 1)) * plotWidth,
    y: chart.top + (1 - Math.max(0, item.amountRupees) / domainMax) * plotHeight,
  }));
  const linePath = points.map((point, index) => `${index === 0 ? 'M' : 'L'} ${point.x} ${point.y}`).join(' ');
  const areaPath = `${linePath} L ${points[points.length - 1].x} ${chart.bottom} L ${points[0].x} ${chart.bottom} Z`;
  const labelStep = Math.max(1, Math.ceil((data.length - 1) / 5));

  return (
    <svg
      className="analytics-mobile-chart"
      viewBox={`0 0 ${chart.width} ${chart.height}`}
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label={`Monthly ${metricLabel.toLowerCase()} spending chart`}
    >
      <defs>
        <linearGradient id="analytics-mobile-fill" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="#5aa17d" stopOpacity=".2" />
          <stop offset="100%" stopColor="#5aa17d" stopOpacity="0" />
        </linearGradient>
      </defs>
      {[0, 1, 2, 3, 4].map((tick) => {
        const y = chart.top + (tick / 4) * plotHeight;
        const value = domainMax * (1 - tick / 4);
        return (
          <g key={tick}>
            <line x1={chart.left} x2={chart.right} y1={y} y2={y} stroke="#e9f0eb" strokeDasharray={tick === 4 ? undefined : '3 5'} />
            <text x={chart.left - 8} y={y + 3} textAnchor="end" className="analytics-mobile-axis-label">{compactRupees(value)}</text>
          </g>
        );
      })}
      <path d={areaPath} fill="url(#analytics-mobile-fill)" />
      <path d={linePath} fill="none" stroke="#438968" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      {points.map((point, index) => (
        <g key={`${point.label}-${index}`}>
          <circle cx={point.x} cy={point.y} r="4" fill="#fff" stroke="#438968" strokeWidth="2.5" vectorEffect="non-scaling-stroke">
            <title>{`${point.label}: ${formatINRFromPaise(Math.round(point.amountRupees * 100))}`}</title>
          </circle>
          {(index % labelStep === 0 || index === points.length - 1) && (
            <text x={point.x} y={chart.bottom + 22} textAnchor="middle" className="analytics-mobile-axis-label">{point.label}</text>
          )}
        </g>
      ))}
    </svg>
  );
}

export default function AnalyticsPage() {
  const [range, setRange] = useState('6m');
  const [metric, setMetric] = useState('mySharePaise');
  const [analytics, setAnalytics] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retryAttempt, setRetryAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    setAnalytics(null);

    fetchAnalytics(range)
      .then((result) => {
        if (active) setAnalytics(result);
      })
      .catch((requestError) => {
        if (active) setError(getApiErrorMessage(requestError, 'We could not load your spending analytics.'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => { active = false; };
  }, [range, retryAttempt]);

  const summary = analytics?.summary || {
    groupSpendPaise: 0,
    mySharePaise: 0,
    paidByMePaise: 0,
    activeExpenseCount: 0,
    joinedGroupCount: 0,
  };

  const metricLabel = metric === 'mySharePaise' ? 'Your share' : 'Group total';
  const monthlyData = useMemo(() => (analytics?.monthly || []).map((item) => ({
    ...item,
    amountRupees: Number(item[metric] || 0) / 100,
  })), [analytics, metric]);

  // Category spending is the signed-in user's allocated split only, never the
  // full bill amount they happened to pay or the group's total expense amount.
  const categoryData = useMemo(() => (analytics?.categories || [])
    .map((item) => ({
      ...item,
      label: getExpenseCategoryLabel(item.category),
      mySharePaise: Number(item.mySharePaise || 0),
      myExpenseCount: Number(item.myExpenseCount || 0),
    }))
    .filter((item) => item.mySharePaise > 0)
    .sort((a, b) => b.mySharePaise - a.mySharePaise || a.label.localeCompare(b.label)), [analytics]);

  const categoryMax = Math.max(1, ...categoryData.map((item) => item.mySharePaise));
  const categoryTotalPaise = categoryData.reduce((total, item) => total + item.mySharePaise, 0);
  const hasActivity = summary.activeExpenseCount > 0;

  if (loading && !analytics) return <LoadingState label="Calculating your spending…" />;

  return (
    <div className="page-stack analytics-page">
      <PageHeader
        eyebrow="MAKE SENSE OF SHARED SPENDING"
        title="Spending analytics"
        description="Track your personal split across groups and one-to-one expenses, and see where your share goes."
        actions={(
          <div className="analytics-range-picker" aria-label="Analytics date range">
            {RANGE_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                className={range === option.value ? 'analytics-range-active' : ''}
                onClick={() => setRange(option.value)}
                aria-pressed={range === option.value}
              >
                {option.label}
              </button>
            ))}
          </div>
        )}
      />

      {analytics && <section className="stats-grid analytics-stats-grid">
        <StatCard
          label="Your share"
          value={formatINRFromPaise(summary.mySharePaise)}
          note="Your allocated share of active expenses"
          icon={Wallet}
          tone="mint"
        />
        <StatCard
          label="Total group spend"
          value={formatINRFromPaise(summary.groupSpendPaise)}
          note="Active expenses across your groups"
          icon={Coins}
          tone="blue"
        />
        <StatCard
          label="Paid by you"
          value={formatINRFromPaise(summary.paidByMePaise)}
          note="Full bills you paid in groups and non-group expenses"
          icon={TrendingUp}
          tone="peach"
        />
        <StatCard
          label="Active expenses"
          value={String(summary.activeExpenseCount)}
          note={`${summary.joinedGroupCount} groups + non-group entries`}
          icon={ReceiptText}
          tone="lilac"
        />
      </section>}

      {!analytics ? (
        <div className="panel analytics-empty-panel">
          <EmptyState
            icon={BarChart3}
            title="Analytics unavailable"
            description={error || 'We could not retrieve your spending data right now.'}
            action={<Button onClick={() => setRetryAttempt((attempt) => attempt + 1)}>Try again</Button>}
          />
        </div>
      ) : !hasActivity ? (
        <div className="panel analytics-empty-panel">
          <EmptyState
            icon={BarChart3}
            title="No active spending in this period"
            description="Add an expense to one of your groups and analytics will appear here. Reversed and deleted records are kept out of spending totals."
            action={<Link className="text-link" to="/groups">Go to your groups <ArrowRight size={15} /></Link>}
          />
        </div>
      ) : (
        <>
          <section className="analytics-lower-grid">
            <div className="panel analytics-category-panel">
              <div className="panel-heading">
                <div>
                  <span className="eyebrow">WHERE IT GOES</span>
                  <h2>Your share by category</h2>
                  <p>Your allocated split from active group and non-group expenses, grouped by category.</p>
                </div>
                <span className="panel-icon"><BarChart3 size={18} /></span>
              </div>
              {categoryData.length === 0 ? (
                <div className="analytics-subempty">No category spending to show for this period.</div>
              ) : (
                <div className="analytics-category-list">
                  {categoryData.map((item) => (
                    <div className="analytics-category-row" key={item.category}>
                      <div className="analytics-category-copy">
                        <strong>{item.label}</strong>
                        <span>{item.myExpenseCount} {item.myExpenseCount === 1 ? 'expense' : 'expenses'}</span>
                      </div>
                      <div className="analytics-category-metric">
                        <strong>{formatINRFromPaise(item.mySharePaise)}</strong>
                        <div
                          className="analytics-category-track"
                          role="img"
                          aria-label={`Your share is ${formatINRFromPaise(item.mySharePaise)} for ${item.label}`}
                        >
                          <span style={{ width: `${(item.mySharePaise / categoryMax) * 100}%` }} />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <div className="analytics-category-total">
                <span>Total personal spending</span>
                <strong>{formatINRFromPaise(categoryTotalPaise)}</strong>
              </div>
            </div>

            <div className="panel analytics-groups-panel">
              <div className="panel-heading">
                <div><span className="eyebrow">YOUR SHARED SPACES</span><h2>Spending by group</h2><p>Your share compared with each group’s total.</p></div>
                <span className="panel-icon"><Wallet size={18} /></span>
              </div>
              {(analytics?.groups || []).length === 0 ? (
                <div className="analytics-subempty">No groups are available for analytics.</div>
              ) : (
                <div className="analytics-group-list">
                  {analytics.groups.map((group) => (
                    <Link to={`/groups/${group.groupId}`} className="analytics-group-row" key={group.groupId}>
                      <div className="analytics-group-copy">
                        <strong>{group.groupName}</strong>
                        <span>{group.activeExpenseCount} active {group.activeExpenseCount === 1 ? 'expense' : 'expenses'}</span>
                      </div>
                      <div className="analytics-group-values">
                        <strong>{formatINRFromPaise(group.mySharePaise)}</strong>
                        <span>your share</span>
                        <small>{formatINRFromPaise(group.groupSpendPaise)} group total</small>
                      </div>
                      <ArrowRight size={15} />
                    </Link>
                  ))}
                </div>
              )}
            </div>
          </section>

          <section className="panel analytics-chart-panel">
            <div className="panel-heading analytics-panel-heading">
              <div>
                <span className="eyebrow">SPENDING OVER TIME</span>
                <h2>{metricLabel} by month</h2>
                <p>Based on when an expense was recorded, shown in India Standard Time.</p>
              </div>
              <span className="panel-icon"><CalendarDays size={18} /></span>
            </div>
            <div className="analytics-chart-toggle" role="group" aria-label="Chart amount">
              <button
                type="button"
                className={metric === 'mySharePaise' ? 'analytics-toggle-active' : ''}
                onClick={() => setMetric('mySharePaise')}
              >
                Your share
              </button>
              <button
                type="button"
                className={metric === 'groupSpendPaise' ? 'analytics-toggle-active' : ''}
                onClick={() => setMetric('groupSpendPaise')}
              >
                Group total
              </button>
            </div>
            <div className="analytics-line-chart">
              <div className="analytics-desktop-chart">
                <ResponsiveContainer width="100%" height="100%" minWidth={240} minHeight={220}>
                  <LineChart data={monthlyData} margin={{ top: 12, right: 16, left: 2, bottom: 0 }}>
                  <CartesianGrid stroke="#edf2ef" vertical={false} />
                  <XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fill: '#899990', fontSize: 10 }} dy={8} />
                  <YAxis
                    axisLine={false}
                    tickLine={false}
                    tick={{ fill: '#9aa69f', fontSize: 9 }}
                    tickFormatter={compactRupees}
                    width={54}
                  />
                  <Tooltip
                    formatter={(value) => [formatINRFromPaise(Math.round(Number(value) * 100)), metricLabel]}
                    labelStyle={{ color: '#456357', fontWeight: 700 }}
                    contentStyle={{ border: '1px solid #e5ece7', borderRadius: 11, fontSize: 11 }}
                  />
                  <Line
                    type="monotone"
                    dataKey="amountRupees"
                    name={metricLabel}
                    stroke="#4b9276"
                    strokeWidth={2.6}
                    dot={{ r: 3, fill: '#4b9276', strokeWidth: 0 }}
                    activeDot={{ r: 5 }}
                  />
                  </LineChart>
                </ResponsiveContainer>
              </div>
              <MobileTrendChart data={monthlyData} metricLabel={metricLabel} />
            </div>
          </section>

          <p className="analytics-footnote">
            Category spending and the monthly “Your share” series include your split allocations from groups and non-group expenses only. “Paid by you” is separate and counts full bills you paid. Group total excludes one-to-one expenses. Settlements are not spending; reversed and deleted expenses are excluded. Corrected expenses count only through their active replacement record.
          </p>
        </>
      )}
      {loading && analytics && <div className="analytics-refresh-note">Updating the selected period…</div>}
    </div>
  );
}
