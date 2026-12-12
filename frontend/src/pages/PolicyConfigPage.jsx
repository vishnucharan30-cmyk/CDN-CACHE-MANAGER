import { useCallback, useEffect, useState } from 'react';
import { smartcacheApi } from '../api/smartcacheApi';

const POLICY_DESCRIPTIONS = {
  FIFO: {
    title: 'First-In, First-Out (FIFO)',
    summary:
      'Evicts the oldest inserted entry regardless of subsequent cache hits. Simple O(1) queue behavior.',
  },
  LRU: {
    title: 'Least Recently Used (LRU)',
    summary:
      'Moves accessed entries to the front and evicts the entry unused for the longest time. Ideal for recency-biased traffic.',
  },
  LFU: {
    title: 'Least Frequently Used (LFU)',
    summary:
      'Tracks access counts and evicts the least-used entry (breaking ties by LRU). Ideal when popular assets stay hot.',
  },
};

function formatBytesSummary(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return 'Unlimited';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB (${bytes.toLocaleString()} B)`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB (${bytes.toLocaleString()} B)`;
}

function formatTtlSummary(ms) {
  if (ms === null || ms === undefined) return 'No default expiration (null)';
  return `${ms.toLocaleString()} ms (${(ms / 1000).toFixed(1)} s)`;
}

function configToFormState(cfg) {
  return {
    maxEntries: String(cfg.maxEntries),
    maxBytesValue: String(cfg.maxBytes),
    maxBytesUnit: 'bytes',
    noExpiration: cfg.defaultTtlMs === null,
    defaultTtlValue: cfg.defaultTtlMs === null ? '' : String(cfg.defaultTtlMs),
    defaultTtlUnit: 'ms',
    requestTimeoutMs: String(cfg.requestTimeoutMs),
    maxResponseSizeBytes: String(cfg.maxResponseSizeBytes),
  };
}

export function PolicyConfigPage({ onPolicyChange }) {
  const [policyInfo, setPolicyInfo] = useState(null);
  const [savedConfig, setSavedConfig] = useState(null);
  const [selectedPolicy, setSelectedPolicy] = useState('');
  const [confirmPolicySwitch, setConfirmPolicySwitch] = useState(false);

  const [form, setForm] = useState({
    maxEntries: '',
    maxBytesValue: '',
    maxBytesUnit: 'bytes',
    noExpiration: false,
    defaultTtlValue: '',
    defaultTtlUnit: 'ms',
    requestTimeoutMs: '',
    maxResponseSizeBytes: '',
  });
  const [fieldErrors, setFieldErrors] = useState({});

  const [loading, setLoading] = useState(true);
  const [switchingPolicy, setSwitchingPolicy] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);

  const [loadError, setLoadError] = useState('');
  const [policyFeedback, setPolicyFeedback] = useState(null);
  const [configFeedback, setConfigFeedback] = useState(null);

  const loadData = useCallback(async (signal) => {
    setLoading(true);
    try {
      const [policyRes, configRes] = await Promise.all([
        smartcacheApi.getPolicy({ signal }),
        smartcacheApi.getConfig({ signal }),
      ]);
      setPolicyInfo(policyRes);
      setSelectedPolicy(policyRes.policy);
      setSavedConfig(configRes);
      setForm(configToFormState(configRes));
      setFieldErrors({});
      setLoadError('');
    } catch (err) {
      if (err.name !== 'AbortError') {
        setLoadError(err.message || 'Failed to load policy and configuration');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadData(controller.signal);
    return () => controller.abort();
  }, [loadData]);

  const handleApplyPolicy = async () => {
    if (!selectedPolicy || selectedPolicy === policyInfo?.policy) return;
    setConfirmPolicySwitch(false);
    setSwitchingPolicy(true);
    setPolicyFeedback(null);

    try {
      const res = await smartcacheApi.setPolicy(selectedPolicy);
      const refreshedConfig = await smartcacheApi.getConfig();
      setPolicyInfo((prev) => ({ ...prev, policy: res.policy }));
      setSelectedPolicy(res.policy);
      setSavedConfig(refreshedConfig);
      setPolicyFeedback({ type: 'success', text: res.message });
      if (typeof onPolicyChange === 'function') {
        onPolicyChange(res.policy);
      }
    } catch (err) {
      setPolicyFeedback({ type: 'error', text: err.message || 'Failed to switch policy' });
    } finally {
      setSwitchingPolicy(false);
    }
  };

  const handleMaxBytesUnitChange = (nextUnit) => {
    if (nextUnit === form.maxBytesUnit) return;
    const num = Number(form.maxBytesValue);
    let converted = form.maxBytesValue;
    if (form.maxBytesValue.trim() !== '' && Number.isFinite(num) && num > 0) {
      converted =
        nextUnit === 'mb'
          ? String(Number((num / (1024 * 1024)).toFixed(4)))
          : String(Math.round(num * 1024 * 1024));
    }
    setForm((prev) => ({ ...prev, maxBytesUnit: nextUnit, maxBytesValue: converted }));
  };

  const handleTtlUnitChange = (nextUnit) => {
    if (nextUnit === form.defaultTtlUnit) return;
    const num = Number(form.defaultTtlValue);
    let converted = form.defaultTtlValue;
    if (form.defaultTtlValue.trim() !== '' && Number.isFinite(num) && num >= 0) {
      converted =
        nextUnit === 's' ? String(Number((num / 1000).toFixed(3))) : String(Math.round(num * 1000));
    }
    setForm((prev) => ({ ...prev, defaultTtlUnit: nextUnit, defaultTtlValue: converted }));
  };

  const validateAndBuildPatch = () => {
    const errors = {};

    const maxEntriesNum = Number(form.maxEntries);
    if (
      form.maxEntries.trim() === '' ||
      !Number.isInteger(maxEntriesNum) ||
      maxEntriesNum < 1 ||
      maxEntriesNum > 1_000_000
    ) {
      errors.maxEntries = 'Enter a whole number between 1 and 1,000,000.';
    }

    const rawMaxBytes = Number(form.maxBytesValue);
    const maxBytesNum =
      form.maxBytesUnit === 'mb' ? Math.round(rawMaxBytes * 1024 * 1024) : Math.floor(rawMaxBytes);
    if (
      form.maxBytesValue.trim() === '' ||
      !Number.isFinite(rawMaxBytes) ||
      maxBytesNum < 1
    ) {
      errors.maxBytes =
        form.maxBytesUnit === 'mb'
          ? 'Enter a positive cache size in MB (at least 1 byte).'
          : 'Enter a positive integer cache size in bytes.';
    } else if (form.maxBytesUnit === 'bytes' && !Number.isInteger(rawMaxBytes)) {
      errors.maxBytes = 'Byte capacity must be a whole number when using Bytes.';
    }

    let defaultTtlMs = null;
    if (!form.noExpiration) {
      const rawTtl = Number(form.defaultTtlValue);
      const ttlMs = form.defaultTtlUnit === 's' ? Math.round(rawTtl * 1000) : Math.floor(rawTtl);
      if (form.defaultTtlValue.trim() === '' || !Number.isFinite(rawTtl) || ttlMs < 1) {
        errors.defaultTtl = 'Enter a positive TTL (> 0) or check "No default expiration".';
      } else {
        defaultTtlMs = ttlMs;
      }
    }

    const timeoutNum = Number(form.requestTimeoutMs);
    if (
      form.requestTimeoutMs.trim() === '' ||
      !Number.isInteger(timeoutNum) ||
      timeoutNum < 50 ||
      timeoutNum > 60_000
    ) {
      errors.requestTimeoutMs = 'Enter an integer timeout between 50 and 60,000 ms.';
    }

    const maxResponseNum = Number(form.maxResponseSizeBytes);
    if (
      form.maxResponseSizeBytes.trim() === '' ||
      !Number.isInteger(maxResponseNum) ||
      maxResponseNum < 1 ||
      maxResponseNum > 104_857_600
    ) {
      errors.maxResponseSizeBytes = 'Enter an integer between 1 and 104,857,600 bytes (100 MB).';
    }

    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      return null;
    }

    return {
      maxEntries: maxEntriesNum,
      maxBytes: maxBytesNum,
      defaultTtlMs,
      requestTimeoutMs: timeoutNum,
      maxResponseSizeBytes: maxResponseNum,
    };
  };

  const handleSaveConfig = async (e) => {
    e.preventDefault();
    setConfigFeedback(null);

    const patch = validateAndBuildPatch();
    if (!patch) {
      setConfigFeedback({
        type: 'error',
        text: 'Please fix the highlighted validation errors before saving.',
      });
      return;
    }

    setSavingConfig(true);
    try {
      const res = await smartcacheApi.updateConfig(patch);
      setSavedConfig(res.config);
      setForm(configToFormState(res.config));
      setFieldErrors({});
      setConfigFeedback({
        type: 'success',
        text: res.message || 'Cache configuration updated.',
      });
    } catch (err) {
      setConfigFeedback({
        type: 'error',
        text: err.message || 'Failed to update cache configuration',
      });
    } finally {
      setSavingConfig(false);
    }
  };

  if (loading) {
    return (
      <div className="bg-white rounded-xl border border-slate-200 p-8 text-center text-sm text-slate-500">
        Loading policy and cache configuration...
      </div>
    );
  }

  const supportedPolicies = policyInfo?.supportedPolicies || ['FIFO', 'LRU', 'LFU'];
  const activePolicy = policyInfo?.policy || savedConfig?.policy || '—';
  const hasPolicyChange = selectedPolicy && selectedPolicy !== activePolicy;

  return (
    <div className="space-y-6">
      {loadError && (
        <div
          role="alert"
          className="bg-rose-50 border border-rose-200 text-rose-800 rounded-xl p-4 text-sm flex items-center justify-between gap-3"
        >
          <span>
            <strong>Failed to load configuration:</strong> {loadError}
          </span>
          <button
            type="button"
            onClick={() => loadData()}
            className="px-3 py-1 rounded bg-white border border-rose-300 text-xs font-medium text-rose-800 hover:bg-rose-100 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Section 1: Eviction Policy Management */}
      <section className="bg-white rounded-xl border border-slate-200 p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900">Eviction Policy Management</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Select which custom cache eviction algorithm manages proxy storage.
            </p>
          </div>
          <span className="inline-flex items-center px-3 py-1 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
            Active Policy: {activePolicy}
          </span>
        </div>

        {policyFeedback && (
          <div
            role={policyFeedback.type === 'error' ? 'alert' : 'status'}
            className={`rounded-lg border p-3 text-sm ${
              policyFeedback.type === 'error'
                ? 'bg-rose-50 border-rose-200 text-rose-800'
                : 'bg-emerald-50 border-emerald-200 text-emerald-800'
            }`}
          >
            {policyFeedback.text}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {supportedPolicies.map((policy) => {
            const info = POLICY_DESCRIPTIONS[policy] || { title: policy, summary: '' };
            const isSelected = selectedPolicy === policy;
            const isActive = activePolicy === policy;

            return (
              <label
                key={policy}
                className={`block rounded-xl border p-4 cursor-pointer transition-colors ${
                  isSelected
                    ? 'border-indigo-600 bg-indigo-50/40 ring-1 ring-indigo-600'
                    : 'border-slate-200 hover:border-slate-300 bg-white'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="eviction-policy"
                      value={policy}
                      checked={isSelected}
                      onChange={() => {
                        setSelectedPolicy(policy);
                        setConfirmPolicySwitch(false);
                        setPolicyFeedback(null);
                      }}
                      className="text-indigo-600 focus:ring-indigo-500"
                    />
                    <span className="font-semibold text-sm text-slate-900">{policy}</span>
                  </div>
                  {isActive && (
                    <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-emerald-100 text-emerald-800">
                      Current
                    </span>
                  )}
                </div>
                <div className="text-xs font-medium text-slate-700 mt-2">{info.title}</div>
                <p className="text-xs text-slate-500 mt-1 leading-relaxed">{info.summary}</p>
              </label>
            );
          })}
        </div>

        {confirmPolicySwitch && hasPolicyChange && (
          <div
            role="alertdialog"
            className="bg-amber-50 border border-amber-300 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3"
          >
            <div className="text-sm text-amber-950">
              <div className="font-semibold">
                Switch eviction policy from {activePolicy} to {selectedPolicy}?
              </div>
              <p className="text-xs text-amber-800 mt-0.5">
                Switching policies clears all existing cached entries so the new algorithm starts with consistent internal ordering.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmPolicySwitch(false)}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleApplyPolicy}
                disabled={switchingPolicy}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50 cursor-pointer"
              >
                {switchingPolicy ? 'Switching...' : 'Confirm Switch'}
              </button>
            </div>
          </div>
        )}

        <div className="flex items-center justify-end">
          <button
            type="button"
            disabled={!hasPolicyChange || switchingPolicy}
            onClick={() => setConfirmPolicySwitch(true)}
            className="px-4 py-2 rounded-lg text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            {switchingPolicy ? 'Applying...' : 'Apply Policy'}
          </button>
        </div>
      </section>

      {/* Section 2: Cache & Proxy Limits Configuration */}
      <section className="bg-white rounded-xl border border-slate-200 p-6 space-y-5">
        <div>
          <h3 className="text-base font-semibold text-slate-900">Cache Configuration</h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Configure storage limits, default TTL, origin request timeout, and response size cap.
          </p>
        </div>

        {configFeedback && (
          <div
            role={configFeedback.type === 'error' ? 'alert' : 'status'}
            className={`rounded-lg border p-3 text-sm ${
              configFeedback.type === 'error'
                ? 'bg-rose-50 border-rose-200 text-rose-800'
                : 'bg-emerald-50 border-emerald-200 text-emerald-800'
            }`}
          >
            {configFeedback.text}
          </div>
        )}

        <form onSubmit={handleSaveConfig} noValidate className="space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {/* Max Entries */}
            <div>
              <label htmlFor="maxEntries" className="block text-sm font-medium text-slate-700">
                Maximum Cache Entries
              </label>
              <input
                id="maxEntries"
                type="number"
                min="1"
                max="1000000"
                step="1"
                value={form.maxEntries}
                onChange={(e) => setForm((prev) => ({ ...prev, maxEntries: e.target.value }))}
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <p className="text-xs text-slate-500 mt-1">Allowed range: 1 to 1,000,000 entries.</p>
              {fieldErrors.maxEntries && (
                <p className="text-xs text-rose-600 mt-1">{fieldErrors.maxEntries}</p>
              )}
            </div>

            {/* Max Cache Size */}
            <div>
              <label htmlFor="maxBytesValue" className="block text-sm font-medium text-slate-700">
                Maximum Cache Size
              </label>
              <div className="mt-1 flex gap-2">
                <input
                  id="maxBytesValue"
                  type="number"
                  min="1"
                  step={form.maxBytesUnit === 'mb' ? 'any' : '1'}
                  value={form.maxBytesValue}
                  onChange={(e) => setForm((prev) => ({ ...prev, maxBytesValue: e.target.value }))}
                  className="flex-1 px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
                <select
                  aria-label="Cache size unit"
                  value={form.maxBytesUnit}
                  onChange={(e) => handleMaxBytesUnitChange(e.target.value)}
                  className="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-slate-50"
                >
                  <option value="bytes">Bytes</option>
                  <option value="mb">MB</option>
                </select>
              </div>
              <p className="text-xs text-slate-500 mt-1">
                Stored in bytes (1 MB = 1,048,576 bytes).
              </p>
              {fieldErrors.maxBytes && (
                <p className="text-xs text-rose-600 mt-1">{fieldErrors.maxBytes}</p>
              )}
            </div>

            {/* Default TTL */}
            <div>
              <div className="flex items-center justify-between">
                <label htmlFor="defaultTtlValue" className="block text-sm font-medium text-slate-700">
                  Default TTL
                </label>
                <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.noExpiration}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, noExpiration: e.target.checked }))
                    }
                  />
                  No default expiration
                </label>
              </div>
              <div className="mt-1 flex gap-2">
                <input
                  id="defaultTtlValue"
                  type="number"
                  min="1"
                  step={form.defaultTtlUnit === 's' ? 'any' : '1'}
                  disabled={form.noExpiration}
                  value={form.defaultTtlValue}
                  placeholder={form.noExpiration ? 'Disabled (null)' : ''}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, defaultTtlValue: e.target.value }))
                  }
                  className="flex-1 px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:bg-slate-100 disabled:text-slate-400"
                />
                <select
                  aria-label="TTL unit"
                  disabled={form.noExpiration}
                  value={form.defaultTtlUnit}
                  onChange={(e) => handleTtlUnitChange(e.target.value)}
                  className="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-slate-50 disabled:opacity-50"
                >
                  <option value="ms">ms</option>
                  <option value="s">seconds</option>
                </select>
              </div>
              <p className="text-xs text-slate-500 mt-1">
                Used when origin responses omit Cache-Control max-age.
              </p>
              {fieldErrors.defaultTtl && (
                <p className="text-xs text-rose-600 mt-1">{fieldErrors.defaultTtl}</p>
              )}
            </div>

            {/* Request Timeout */}
            <div>
              <label
                htmlFor="requestTimeoutMs"
                className="block text-sm font-medium text-slate-700"
              >
                Origin Request Timeout (ms)
              </label>
              <input
                id="requestTimeoutMs"
                type="number"
                min="50"
                max="60000"
                step="1"
                value={form.requestTimeoutMs}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, requestTimeoutMs: e.target.value }))
                }
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <p className="text-xs text-slate-500 mt-1">Allowed range: 50 to 60,000 ms.</p>
              {fieldErrors.requestTimeoutMs && (
                <p className="text-xs text-rose-600 mt-1">{fieldErrors.requestTimeoutMs}</p>
              )}
            </div>

            {/* Max Response Size */}
            <div>
              <label
                htmlFor="maxResponseSizeBytes"
                className="block text-sm font-medium text-slate-700"
              >
                Maximum Origin Response Size (bytes)
              </label>
              <input
                id="maxResponseSizeBytes"
                type="number"
                min="1"
                max="104857600"
                step="1"
                value={form.maxResponseSizeBytes}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, maxResponseSizeBytes: e.target.value }))
                }
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <p className="text-xs text-slate-500 mt-1">
                Allowed range: 1 to 104,857,600 bytes (100 MB).
              </p>
              {fieldErrors.maxResponseSizeBytes && (
                <p className="text-xs text-rose-600 mt-1">{fieldErrors.maxResponseSizeBytes}</p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-3 pt-2 border-t border-slate-100">
            <button
              type="button"
              disabled={!savedConfig || savingConfig}
              onClick={() => {
                if (savedConfig) {
                  setForm(configToFormState(savedConfig));
                  setFieldErrors({});
                  setConfigFeedback(null);
                }
              }}
              className="px-4 py-2 rounded-lg text-sm font-medium bg-slate-100 text-slate-700 hover:bg-slate-200 disabled:opacity-50 cursor-pointer"
            >
              Reset Changes
            </button>
            <button
              type="submit"
              disabled={savingConfig || !savedConfig}
              className="px-4 py-2 rounded-lg text-sm font-semibold bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              {savingConfig ? 'Saving...' : 'Save Configuration'}
            </button>
          </div>
        </form>
      </section>

      {/* Section 3: Saved Backend Configuration Summary */}
      {savedConfig && (
        <section className="bg-white rounded-xl border border-slate-200 p-6">
          <h3 className="text-sm font-semibold text-slate-900 uppercase tracking-wider">
            Saved Backend Configuration
          </h3>
          <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 mt-4 text-sm">
            <div>
              <dt className="text-slate-500 text-xs">Active Policy</dt>
              <dd className="font-semibold text-indigo-700 mt-0.5">{savedConfig.policy}</dd>
            </div>
            <div>
              <dt className="text-slate-500 text-xs">Maximum Entries</dt>
              <dd className="font-semibold text-slate-900 mt-0.5">
                {savedConfig.maxEntries.toLocaleString()} entries
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 text-xs">Maximum Cache Size</dt>
              <dd className="font-semibold text-slate-900 mt-0.5">
                {formatBytesSummary(savedConfig.maxBytes)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 text-xs">Default TTL</dt>
              <dd className="font-semibold text-slate-900 mt-0.5">
                {formatTtlSummary(savedConfig.defaultTtlMs)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 text-xs">Origin Request Timeout</dt>
              <dd className="font-semibold text-slate-900 mt-0.5">
                {savedConfig.requestTimeoutMs.toLocaleString()} ms
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 text-xs">Max Response Size</dt>
              <dd className="font-semibold text-slate-900 mt-0.5">
                {formatBytesSummary(savedConfig.maxResponseSizeBytes)}
              </dd>
            </div>
          </dl>
        </section>
      )}
    </div>
  );
}
