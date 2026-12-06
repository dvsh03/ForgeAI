import { useEffect, useState } from 'react';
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

interface VaultKeySelectorProps {
  companyId: string;
  value: string;
  refreshTrigger?: boolean | string;
  onSelect: (selection: VaultKeySelection) => void;
  className?: string;
}

export default function VaultKeySelector({
  companyId,
  value,
  refreshTrigger = true,
  onSelect,
  className = 'dialog-input font-mono',
}: VaultKeySelectorProps) {
  const [secrets, setSecrets] = useState<VaultSecretEntry[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!companyId || refreshTrigger === false) return;
    let active = true;
    setLoading(true);
    apiGet<{ secrets: VaultSecretEntry[] }>(`/api/companies/${companyId}/secrets`)
      .then((res) => {
        if (active) setSecrets(res.secrets || []);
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
  }, [companyId, refreshTrigger]);

  const normalizedValue = value.trim().toUpperCase();
  const matchedInVault = secrets.some((s) => s.key === normalizedValue);

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-xs text-zinc-400">
        <span className="inline-flex items-center gap-1.5">
          <KeyRound className="h-3.5 w-3.5 text-violet-400" />
          Vault API Key (Auto-Configures AI)
        </span>
        <span className="text-[10px] text-zinc-500">
          {loading
            ? 'Loading Vault...'
            : secrets.length > 0
              ? `${secrets.length} saved in Vault`
              : 'Add keys in Settings -> Vault'}
        </span>
      </div>
      <select
        aria-label="Vault API Key"
        value={matchedInVault ? normalizedValue : ''}
        onChange={(e) => {
          const picked = e.target.value;
          if (!picked) {
            onSelect({ secretKeyName: '' });
            return;
          }
          onSelect({
            secretKeyName: picked,
            ...inferAdapterFromSecretKey(picked),
          });
        }}
        className={className}
      >
        <option value="">
          {secrets.length > 0
            ? 'Auto / Default Vault Pool (by Adapter)'
            : 'No Vault keys yet — add in Settings -> Vault'}
        </option>
        {secrets.map((s) => (
          <option key={s._id} value={s.key}>
            {s.key} ({s.maskedPreview})
          </option>
        ))}
      </select>
    </div>
  );
}
