import { useEffect, useState } from 'react';
import { smartcacheApi } from './api/smartcacheApi';
import { Layout } from './components/Layout';
import { OverviewPage } from './pages/OverviewPage';
import { CacheExplorerPage } from './pages/CacheExplorerPage';
import { PolicyConfigPage } from './pages/PolicyConfigPage';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { BenchmarkPage } from './pages/BenchmarkPage';

const PAGE_COMPONENTS = {
  overview: OverviewPage,
  explorer: CacheExplorerPage,
  policy: PolicyConfigPage,
  analytics: AnalyticsPage,
  benchmarks: BenchmarkPage,
};

export default function App() {
  const [activePage, setActivePage] = useState('overview');
  const [health, setHealth] = useState(null);
  const [healthError, setHealthError] = useState('');

  const refreshHealth = async (signal) => {
    const data = await smartcacheApi.getHealth({ signal });
    setHealth(data);
    setHealthError('');
    return data;
  };

  useEffect(() => {
    let active = true;
    let timerId = null;
    let controller = null;

    const pollHealth = async () => {
      controller = new AbortController();
      try {
        const data = await smartcacheApi.getHealth({ signal: controller.signal });
        if (active) {
          setHealth(data);
          setHealthError('');
        }
      } catch (err) {
        if (active && err.name !== 'AbortError') {
          setHealth(null);
          setHealthError(err.message || 'Backend unreachable');
        }
      } finally {
        if (active) {
          timerId = setTimeout(pollHealth, 10000);
        }
      }
    };

    pollHealth();
    return () => {
      active = false;
      if (timerId) clearTimeout(timerId);
      if (controller) controller.abort();
    };
  }, []);

  const ActivePageComponent = PAGE_COMPONENTS[activePage] || OverviewPage;

  return (
    <Layout
      activePage={activePage}
      onNavigate={setActivePage}
      health={health}
      healthError={healthError}
    >
      <ActivePageComponent onPolicyChange={() => refreshHealth().catch(() => {})} />
    </Layout>
  );
}
