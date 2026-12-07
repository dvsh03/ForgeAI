import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, Sparkles } from 'lucide-react';
import { apiGet } from '../lib/api';
import type { AgentAdapterType } from '../types/models';

interface ModelsResponse {
  source: 'live' | 'curated';
  provider: string;
  models: string[];
  recommendedModel: string;
}

interface ModelSelectorFieldProps {
  companyId: string;
  adapterType: AgentAdapterType;
  baseUrl?: string;
  secretKeyName?: string;
  value: string;
  onChange: (nextModel: string) => void;
  autoFillOnAdapterChange?: boolean;
  className?: string;
}

export default function ModelSelectorField({
  companyId,
  adapterType,
  baseUrl = '',
  secretKeyName = '',
  value,
  onChange,
  autoFillOnAdapterChange = true,
  className = 'dialog-input font-mono',
}: ModelSelectorFieldProps) {
  const [models, setModels] = useState<string[]>([]);
  const [source, setSource] = useState<'live' | 'curated'>('curated');
  const [providerLabel, setProviderLabel] = useState('');
  const [loading, setLoading] = useState(false);
  const [customMode, setCustomMode] = useState(false);
  const lastAutoSignature = useRef<string>('');
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const fetchModels = useCallback(
    async (applyAutoFill: boolean, signal?: AbortSignal) => {
      if (!companyId || adapterType === 'http_webhook') return;
      setLoading(true);
      try {
        const params = new URLSearchParams({
          adapterType,
          ...(baseUrl ? { baseUrl } : {}),
          ...(secretKeyName ? { secretKeyName } : {}),
        });
        const data = await apiGet<ModelsResponse>(
          `/api/companies/${companyId}/secrets/models?${params.toString()}`,
        );
        if (signal?.aborted) return;
        const list = Array.isArray(data.models) ? data.models : [];
        setModels(list);
        setSource(data.source);
        setProviderLabel(data.provider);

        const sig = `${adapterType}|${baseUrl}|${secretKeyName}`;
        if (
          applyAutoFill &&
          data.recommendedModel &&
          lastAutoSignature.current !== sig
        ) {
          lastAutoSignature.current = sig;
          onChangeRef.current(data.recommendedModel);
          setCustomMode(false);
        }
      } catch {
        if (!signal?.aborted) setModels([]);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [companyId, adapterType, baseUrl, secretKeyName],
  );

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void fetchModels(autoFillOnAdapterChange, controller.signal);
    }, 200);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [fetchModels, autoFillOnAdapterChange]);

  if (adapterType === 'http_webhook') {
    return null;
  }

  const isKnownOption = models.includes(value);
  const selectValue = customMode
    ? '__CUSTOM__'
    : isKnownOption
      ? value
      : models.length === 0 && value
        ? value
        : value
          ? '__CUSTOM__'
          : '';

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
        <span>Model</span>
        <div className="flex items-center gap-1.5">
          {providerLabel && (
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                source === 'live'
                  ? 'border border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : 'border border-zinc-700 bg-zinc-900 text-zinc-400'
              }`}
            >
              <Sparkles className="h-2.5 w-2.5" />
              {source === 'live'
                ? `Live from ${providerLabel} key (${models.length})`
                : `${providerLabel} presets`}
            </span>
          )}
          <button
            type="button"
            onClick={() => void fetchModels(false)}
            disabled={loading}
            title="Refresh available models from your Vault API key"
            className="rounded border border-zinc-800 p-1 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200 disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      <select
        aria-label="Model"
        value={selectValue}
        onChange={(e) => {
          const picked = e.target.value;
          if (picked === '__CUSTOM__') {
            setCustomMode(true);
          } else {
            setCustomMode(false);
            onChange(picked);
          }
        }}
        className={className}
      >
        {models.length === 0 && value && <option value={value}>{value}</option>}
        {models.map((m) => (
          <option key={m} value={m}>
            {m}
          </option>
        ))}
        <option value="__CUSTOM__">Custom model ID...</option>
      </select>

      {(customMode || (value && !isKnownOption)) && (
        <input
          required
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="Enter custom model ID (e.g. llama-3.3-70b-versatile)"
          className={className}
        />
      )}
    </div>
  );
}
