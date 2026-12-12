const ACCENT_STYLES = {
  slate: 'border-slate-200 bg-white',
  emerald: 'border-emerald-200 bg-emerald-50/30',
  amber: 'border-amber-200 bg-amber-50/30',
  indigo: 'border-indigo-200 bg-indigo-50/30',
  rose: 'border-rose-200 bg-rose-50/30',
};

export function StatCard({ label, value, hint, accent = 'slate' }) {
  return (
    <div
      className={`rounded-xl border p-4 shadow-xs ${
        ACCENT_STYLES[accent] || ACCENT_STYLES.slate
      }`}
    >
      <div className="text-xs font-medium uppercase tracking-wider text-slate-500">
        {label}
      </div>
      <div className="text-2xl font-bold text-slate-900 mt-1">{value}</div>
      {hint && <div className="text-xs text-slate-500 mt-1">{hint}</div>}
    </div>
  );
}
