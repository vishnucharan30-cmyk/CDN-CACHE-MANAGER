import { useState } from 'react';

export const NAV_ITEMS = [
  { id: 'overview', label: 'Overview', description: 'Live proxy status & KPIs' },
  { id: 'explorer', label: 'Cache Explorer', description: 'Cached objects & TTLs' },
  { id: 'policy', label: 'Policy & Configuration', description: 'Eviction policy & limits' },
  { id: 'analytics', label: 'Analytics', description: 'Latency & request history' },
  { id: 'benchmarks', label: 'Benchmark Dashboard', description: 'Naive vs Optimized results' },
];

export function Layout({ activePage, onNavigate, health, healthError, children }) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const isHealthy = health?.status === 'ok';
  const currentItem = NAV_ITEMS.find((item) => item.id === activePage) || NAV_ITEMS[0];

  return (
    <div className="min-h-screen flex flex-col md:flex-row bg-slate-50 text-slate-900">
      {/* Mobile Header */}
      <header className="md:hidden flex items-center justify-between px-4 py-3 bg-slate-900 text-white">
        <div>
          <span className="font-bold tracking-tight text-lg">SmartCache</span>
          <span className="ml-2 text-xs text-slate-400">CDN Proxy</span>
        </div>
        <button
          type="button"
          onClick={() => setMobileMenuOpen((prev) => !prev)}
          className="px-3 py-1.5 rounded bg-slate-800 text-sm font-medium hover:bg-slate-700"
        >
          {mobileMenuOpen ? 'Close' : 'Menu'}
        </button>
      </header>

      {/* Sidebar */}
      <aside
        className={`${
          mobileMenuOpen ? 'flex flex-col' : 'hidden'
        } md:flex md:flex-col w-full md:w-64 shrink-0 bg-slate-900 text-slate-100`}
      >
        <div className="hidden md:block px-6 py-5 border-b border-slate-800">
          <h1 className="text-xl font-bold tracking-tight text-white">SmartCache</h1>
          <p className="text-xs text-slate-400 mt-1">CDN Cache Management System</p>
        </div>

        <nav className="p-3 space-y-1 flex-1" aria-label="Primary navigation">
          {NAV_ITEMS.map((item) => {
            const active = item.id === activePage;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onNavigate(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`w-full text-left px-3 py-2.5 rounded-lg transition-colors ${
                  active
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <div className="text-sm font-medium">{item.label}</div>
                <div
                  className={`text-xs ${
                    active ? 'text-indigo-100' : 'text-slate-400'
                  }`}
                >
                  {item.description}
                </div>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-800 text-xs text-slate-400">
          <div>Backend API: localhost:4000</div>
          <div className="mt-1">
            Status:{' '}
            <span className={isHealthy ? 'text-emerald-400 font-medium' : 'text-rose-400 font-medium'}>
              {isHealthy ? 'Connected' : 'Disconnected'}
            </span>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="bg-white border-b border-slate-200 px-6 py-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">{currentItem.label}</h2>
            <p className="text-sm text-slate-500">{currentItem.description}</p>
          </div>

          <div className="flex items-center gap-3 text-sm">
            {health?.policy && (
              <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                Policy: {health.policy}
              </span>
            )}
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border ${
                isHealthy
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : 'bg-rose-50 text-rose-700 border-rose-200'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  isHealthy ? 'bg-emerald-500' : 'bg-rose-500'
                }`}
              />
              {isHealthy ? 'Backend Online' : healthError || 'Backend Offline'}
            </span>
          </div>
        </header>

        <main className="flex-1 p-6 max-w-7xl w-full mx-auto">{children}</main>
      </div>
    </div>
  );
}
