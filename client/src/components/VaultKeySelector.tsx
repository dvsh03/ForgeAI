import { useEffect, useRef, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { apiGet } from '../lib/api';
import type { AgentAdapterType } from '../types/models';

export interface VaultSecretEntry {
  _id: string;
  key: string;
  maskedPreview: string;
}

export interface VaultKeySelection {
  secretKeyName: string;
  adapterType?: AgentAdapterType;
  baseUrl?: string;
  isManualMode?: boolean;
}

export function inferAdapterFromSecretKey(keyName: string): Omit<VaultKeySelection, 'secretKeyName'> {
  const upper = keyName.trim().toUpperCase();
  if (upper.startsWith('GEMINI_')) return { adapterType: 'gemini_llm', baseUrl: '' };
  if (upper.startsWith('GROQ_')) return { adapterType: 'groq_llm', baseUrl: '' };
  if (upper.startsWith('ANTHROPIC_') || upper.startsWith('CLAUDE_')) {
    return { adapterType: 'anthropic_llm', baseUrl: '' };
  }
  if (upper.startsWith('OPENROUTER_')) {
    return { adapterType: 'openai_compatible', baseUrl: 'https://openrouter.ai/api/v1' };
  }
  if (upper.startsWith('DEEPSEEK_')) {
    return { adapterType: 'openai_compatible', baseUrl: 'https://api.deepseek.com/v1' };
  }
  if (upper.startsWith('MISTRAL_')) {
    return { adapterType: 'openai_compatible', baseUrl: 'https://api.mistral.ai/v1' };
  }
  if (upper.startsWith('TOGETHER_')) {
    return { adapterType: 'openai_compatible', baseUrl: 'https://api.together.xyz/v1' };
  }
  if (upper.startsWith('XAI_')) {
    return { adapterType: 'openai_compatible', baseUrl: 'https://api.x.ai/v1' };
  }
  if (upper.startsWith('OPENAI_')) {
    return { adapterType: 'openai_compatible', baseUrl: 'https://api.openai.com/v1' };
  }
  if (upper.startsWith('WEBHOOK_')) {
    return { adapterType: 'http_webhook', baseUrl: '' };
  }
  return {};
}

export function formatVaultKeyDisplayLabel(keyName: string): string {
  const upper = keyName.trim().toUpperCase();
  const suffixMatch = upper.match(/_(\d+)$/);
  const slotNum = suffixMatch ? suffixMatch[1] : '1';

  const prefixLabels: Array<[string, string]> = [
    ['GEMINI_', 'Gemini'],
    ['ANTHROPIC_', 'Claude'],
    ['CLAUDE_', 'Claude'],
    ['GROQ_', 'Groq'],
    ['OPENROUTER_', 'OpenRouter'],
    ['OPENAI_', 'OpenAI'],
    ['DEEPSEEK_', 'DeepSeek'],
    ['MISTRAL_', 'Mistral'],
    ['TOGETHER_', 'Together'],
    ['XAI_', 'xAI'],
    ['WEBHOOK_', 'Webhook'],
  ];

  for (const [prefix, label] of prefixLabels) {
    if (upper.startsWith(prefix)) {
      return `${label} ${slotNum} — ${upper}`;
    }
  }
  return upper;
}

interface VaultKeySelectorProps {
  companyId: string;
  value: string;
  label?: string;
  isManualMode?: boolean;
  autoSelectFirstIfEmpty?: boolean;
  refreshTrigger?: boolean | string;
  onSelect: (selection: VaultKeySelection) => void;
  className?: string;
}

export default function VaultKeySelector({
  companyId,
  value,
  label = 'AI adapter',
  isManualMode = false,
  autoSelectFirstIfEmpty = false,
  refreshTrigger = true,
  onSelect,
  className = 'dialog-input font-mono',
}: VaultKeySelectorProps) {
  const [secrets, setSecrets] = useState<VaultSecretEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const currentValueRef = useRef(value);
  currentValueRef.current = value;

  useEffect(() => {
    if (!companyId || refreshTrigger === false) return;
    let active = true;
    setLoading(true);
    apiGet<{ secrets: VaultSecretEntry[] }>(`/api/companies/${companyId}/secrets`)
      .then((res) => {
        if (!active) return;
        const list = res.secrets || [];
        setSecrets(list);
        if (autoSelectFirstIfEmpty && !currentValueRef.current && list.length > 0 && !isManualMode) {
          const firstKey = list[0].key;
          onSelectRef.current({
            secretKeyName: firstKey,
            ...inferAdapterFromSecretKey(firstKey),
            isManualMode: false,
          });
        }
      })
      .catch(() => {
        if (active) setSecrets([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [companyId, refreshTrigger, autoSelectFirstIfEmpty, isManualMode]);

  const normalizedValue = value.trim().toUpperCase();
  const matchedInVault = secrets.some((s) => s.key === normalizedValue);
  const selectValue = isManualMode ? '__MANUAL__' : matchedInVault ? normalizedValue : '';

  return (
    <label className="block text-xs text-zinc-400">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1">
          <KeyRound className="h-3 w-3 text-violet-400" />
          {label}
        </span>
        <span className="text-[10px] text-zinc-500">
          {loading
            ? 'Loading...'
            : secrets.length > 0
              ? `${secrets.length} key(s)`
              : 'Vault empty'}
        </span>
      </div>
      <select
        aria-label={label}
        value={selectValue}
        onChange={(e) => {
          const picked = e.target.value;
          if (picked === '__MANUAL__') {
            onSelect({ secretKeyName: normalizedValue, isManualMode: true });
            return;
          }
          if (!picked) {
            onSelect({ secretKeyName: '', isManualMode: false });
            return;
          }
          onSelect({
            secretKeyName: picked,
            ...inferAdapterFromSecretKey(picked),
            isManualMode: false,
          });
        }}
        className={className}
      >
        {secrets.length === 0 ? (
          <option value="">No Vault API keys added yet (Add in Settings -&gt; Vault)</option>
        ) : (
          !matchedInVault &&
          !isManualMode && (
            <option value="">Choose an API key from your Vault...</option>
          )
        )}
        {secrets.map((s) => (
          <option key={s._id} value={s.key}>
            {formatVaultKeyDisplayLabel(s.key)} ({s.maskedPreview})
          </option>
        ))}
        <option value="__MANUAL__">Manual / Advanced Setup (Ollama Local / HTTP Webhook)...</option>
      </select>
    </label>
  );
}
