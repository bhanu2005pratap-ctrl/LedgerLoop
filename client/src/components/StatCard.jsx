export default function StatCard({ label, value, note, icon: Icon, tone = 'mint' }) {
  return (
    <article className="stat-card">
      <div className={`stat-icon stat-${tone}`}>
        {Icon && <Icon size={19} strokeWidth={1.9} />}
      </div>
      <p className="stat-label">{label}</p>
      <div className="stat-value">{value}</div>
      {note && <p className="stat-note">{note}</p>}
    </article>
  );
}
