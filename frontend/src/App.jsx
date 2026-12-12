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

  useEffect(() => {
    let active = true;

    const loadHealth = () => {
      smartcacheApi
        .getHealth()
        .then((data) => {
          if (active) {
            setHealth(data);
            setHealthError('');
          }
        })
        .catch((err) => {
          if (active) {
            setHealth(null);
            setHealthError(err.message);
          }
        });
    };

    loadHealth();
    const timer = setInterval(loadHealth, 10000);
    return () => {
      active = false;
      clearInterval(timer);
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
      <ActivePageComponent />
    </Layout>
  );
}
