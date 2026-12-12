import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SUPPORTED_POLICIES } from '../config/configStore.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_BENCHMARK_RESULTS_PATH = path.resolve(
  __dirname,
  '../../benchmarks/results/benchmark-results.json'
);

export function createManagementRouter({
  cacheManager,
  configStore,
  benchmarkResultsPath = DEFAULT_BENCHMARK_RESULTS_PATH,
}) {
  const router = express.Router();

  router.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'smartcache-proxy',
      policy: cacheManager.getActivePolicy(),
      uptimeSeconds: Number(process.uptime().toFixed(2)),
      timestamp: new Date().toISOString(),
    });
  });

  router.get('/cache/stats', (_req, res) => {
    res.json(cacheManager.getStats());
  });

  router.get('/cache/history', (req, res) => {
    const rawLimit = Number.parseInt(req.query.limit, 10);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : undefined;
    res.json(cacheManager.getHistory(limit));
  });

  router.get('/benchmarks', async (_req, res) => {
    try {
      const raw = await fs.readFile(benchmarkResultsPath, 'utf8');
      const parsed = JSON.parse(raw);
      res.json(parsed);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        res.status(404).json({
          error: 'Benchmark results not found. Run npm run benchmark first.',
          code: 'BENCHMARK_RESULTS_NOT_FOUND',
        });
        return;
      }
      res.status(500).json({
        error: 'Failed to read benchmark results',
        code: 'BENCHMARK_RESULTS_INVALID',
      });
    }
  });

  router.get('/cache/entries', (_req, res) => {
    const entries = cacheManager.getEntries();
    res.json({
      policy: cacheManager.getActivePolicy(),
      count: entries.length,
      entries,
    });
  });

  router.get('/cache/policy', (_req, res) => {
    res.json({
      policy: cacheManager.getActivePolicy(),
      supportedPolicies: SUPPORTED_POLICIES,
    });
  });

  router.put('/cache/policy', (req, res, next) => {
    try {
      const result = cacheManager.setPolicy(req.body?.policy);
      res.json({
        message: result.clearedOnSwitch
          ? `Switched eviction policy from ${result.previousPolicy} to ${result.policy}; cleared ${result.entriesCleared} existing entries to maintain consistent eviction ordering.`
          : `Cache policy is already set to ${result.policy}.`,
        ...result,
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/cache/config', (_req, res) => {
    res.json(configStore.getConfig());
  });

  router.put('/cache/config', (req, res, next) => {
    try {
      const updated = cacheManager.updateConfig(req.body);
      res.json({
        message: 'Cache configuration updated',
        config: updated,
      });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/cache', (req, res) => {
    const resetStats = req.query.resetStats === 'true';
    const result = cacheManager.clear({ resetStats });
    res.json({
      message: 'Cache cleared',
      entriesRemoved: result.entriesRemoved,
      stats: cacheManager.getStats(),
    });
  });

  router.delete('/cache/:key', (req, res) => {
    const result = cacheManager.deleteEntry(req.params.key);
    if (!result.deleted) {
      res.status(404).json({
        error: 'Cache entry not found',
        key: result.key,
        deleted: false,
      });
      return;
    }
    res.json({
      message: 'Cache entry invalidated',
      key: result.key,
      deleted: true,
    });
  });

  return router;
}
