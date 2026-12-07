import { useEffect, useState } from 'react';
import { BookOpen, Copy, Globe, KeyRound, Plus, RotateCcw, Save, Trash2, X } from 'lucide-react';
import type { Agent, AgentAdapterType, AgentApiKeyItem, CustomTool, Skill } from '../types/models';
import { apiDelete, apiGet, apiPatch, apiPost } from '../lib/api';
import ModelSelectorField from './ModelSelectorField';
import VaultKeySelector from './VaultKeySelector';

interface AgentDrawerProps {
  agent: Agent;
  onClose: () => void;
  onUpdated: (agent: Agent) => void;
  onRequestDelete?: (agent: Agent) => void;
}

export default function AgentDrawer({ agent, onClose, onUpdated, onRequestDelete }: AgentDrawerProps) {
  const [tab, setTab] = useState<'instructions' | 'history' | 'budget' | 'skills'>('instructions');
  const [draft, setDraft] = useState(agent.instructionsMarkdown);
  const [adapterType, setAdapterType] = useState<AgentAdapterType>(agent.adapterType);
  const [model, setModel] = useState(agent.adapterConfig.model || '');
  const [baseUrl, setBaseUrl] = useState(agent.adapterConfig.baseUrl || '');
  const [secretKeyName, setSecretKeyName] = useState(agent.adapterConfig.secretKeyName || '');
  const [webhookUrl, setWebhookUrl] = useState(agent.adapterConfig.webhookUrl || '');
  const [budget, setBudget] = useState(agent.budgetMonthlyCents);
  const [heartbeatCron, setHeartbeatCron] = useState(agent.adapterConfig.heartbeatCron || '0 * * * *');
  const [autoHeartbeatEnabled, setAutoHeartbeatEnabled] = useState(Boolean(agent.adapterConfig.autoHeartbeatEnabled));
  const [selectedSkillIds, setSelectedSkillIds] = useState<string[]>(agent.skillIds || []);
  const [selectedToolIds, setSelectedToolIds] = useState<string[]>(agent.customToolIds || []);
  const [enableBuiltinWebTools, setEnableBuiltinWebTools] = useState<boolean>(
    agent.enableBuiltinWebTools !== false,
  );
  const [companySkills, setCompanySkills] = useState<Skill[]>([]);
  const [companyTools, setCompanyTools] = useState<CustomTool[]>([]);
  const [apiKeys, setApiKeys] = useState<AgentApiKeyItem[]>([]);
  const [newKeyLabel, setNewKeyLabel] = useState('External MCP Client');
  const [revealedToken, setRevealedToken] = useState('');
  const [saving, setSaving] = useState(false);
  const [adapterDirty, setAdapterDirty] = useState(false);
  const [manualAdapterOpen, setManualAdapterOpen] = useState(
    agent.adapterType === 'http_webhook' || /localhost|127\.0\.0\.1/.test(agent.adapterConfig.baseUrl || ''),
  );
  const [errorMessage, setErrorMessage] = useState('');
  const [revisions, setRevisions] = useState<Array<{ _id: string; changedKeys: string[]; createdAt: string }>>([]);

  useEffect(() => {
    setDraft(agent.instructionsMarkdown);
    setAdapterType(agent.adapterType);
    setModel(agent.adapterConfig.model || '');
    setBaseUrl(agent.adapterConfig.baseUrl || '');
    setSecretKeyName(agent.adapterConfig.secretKeyName || '');
    setWebhookUrl(agent.adapterConfig.webhookUrl || '');
    setBudget(agent.budgetMonthlyCents);
    setHeartbeatCron(agent.adapterConfig.heartbeatCron || '0 * * * *');
    setAutoHeartbeatEnabled(Boolean(agent.adapterConfig.autoHeartbeatEnabled));
    setSelectedSkillIds(agent.skillIds || []);
    setSelectedToolIds(agent.customToolIds || []);
    setEnableBuiltinWebTools(agent.enableBuiltinWebTools !== false);
    setAdapterDirty(false);
    setManualAdapterOpen(
      agent.adapterType === 'http_webhook' || /localhost|127\.0\.0\.1/.test(agent.adapterConfig.baseUrl || ''),
    );
    setRevealedToken('');
    setErrorMessage('');
  }, [agent]);

  useEffect(() => {
    if (tab === 'history') {
      apiGet<Array<{ _id: string; changedKeys: string[]; createdAt: string }>>(`/api/agents/${agent._id}/revisions`)
        .then(setRevisions)
        .catch(() => setRevisions([
          { _id: 'rev_initial', changedKeys: ['instructionsMarkdown', 'adapterType'], createdAt: agent.updatedAt },
        ]));
    }
    if (tab === 'skills') {
      apiGet<{ skills: Skill[] }>(`/api/companies/${agent.companyId}/skills`)
        .then((res) => setCompanySkills(res.skills || []))
        .catch(() => setCompanySkills([]));
      apiGet<{ tools: CustomTool[] }>(`/api/companies/${agent.companyId}/tools`)
        .then((res) => setCompanyTools(res.tools || []))
        .catch(() => setCompanyTools([]));
      apiGet<{ apiKeys: AgentApiKeyItem[] }>(`/api/agents/${agent._id}/api-keys`)
        .then((res) => setApiKeys(res.apiKeys || []))
        .catch(() => setApiKeys([]));
    }
  }, [tab, agent]);

  const restoreRevision = async (revisionId: string) => {
    setErrorMessage('');
    try {
      const updated = await apiPost<Agent>(`/api/agents/${agent._id}/revisions/${revisionId}/rollback`);
      setDraft(updated.instructionsMarkdown);
      setAdapterType(updated.adapterType);
      setModel(updated.adapterConfig.model || '');
      setBaseUrl(updated.adapterConfig.baseUrl || '');
      setSecretKeyName(updated.adapterConfig.secretKeyName || '');
      setWebhookUrl(updated.adapterConfig.webhookUrl || '');
      setBudget(updated.budgetMonthlyCents);
      setHeartbeatCron(updated.adapterConfig.heartbeatCron || '0 * * * *');
      setAutoHeartbeatEnabled(Boolean(updated.adapterConfig.autoHeartbeatEnabled));
      setSelectedToolIds(updated.customToolIds || []);
      setSelectedSkillIds(updated.skillIds || []);
      setEnableBuiltinWebTools(updated.enableBuiltinWebTools !== false);
      setAdapterDirty(false);
      onUpdated(updated);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to roll back agent configuration.');
    }
  };

  const save = async () => {
    setSaving(true);
    setErrorMessage('');
    try {
      const updated = await apiPatch<Agent>(`/api/agents/${agent._id}`, {
        instructionsMarkdown: draft,
        adapterType,
        model,
        baseUrl,
        secretKeyName,
        webhookUrl,
        budgetMonthlyCents: budget,
        heartbeatCron,
        autoHeartbeatEnabled,
        skillIds: selectedSkillIds,
        customToolIds: selectedToolIds,
        enableBuiltinWebTools,
      });
      onUpdated(updated);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to save agent changes.');
    } finally {
      setSaving(false);
    }
  };

  const toggleSkill = (skillId: string) => {
    setSelectedSkillIds((prev) =>
      prev.includes(skillId) ? prev.filter((id) => id !== skillId) : [...prev, skillId],
    );
  };

  const toggleTool = (toolId: string) => {
    setSelectedToolIds((prev) =>
      prev.includes(toolId) ? prev.filter((id) => id !== toolId) : [...prev, toolId],
    );
  };

  const generateApiKey = async () => {
    setErrorMessage('');
    try {
      const res = await apiPost<{ apiKey: AgentApiKeyItem; rawToken: string }>(
        `/api/agents/${agent._id}/api-keys`,
        { label: newKeyLabel.trim() || 'External Agent Key' },
      );
      setRevealedToken(res.rawToken);
      setApiKeys((prev) => [res.apiKey, ...prev]);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to generate API key.');
    }
  };

  const revokeApiKey = async (keyId: string) => {
    setErrorMessage('');
    try {
      const res = await apiDelete<{ apiKey: AgentApiKeyItem }>(`/api/agents/${agent._id}/api-keys/${keyId}`);
      setApiKeys((prev) => prev.map((k) => (k._id === keyId ? res.apiKey : k)));
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to revoke API key.');
    }
  };

  return (
    <div className="fixed inset-y-0 right-0 z-50 w-[520px] border-l border-zinc-700 bg-zinc-950 shadow-2xl">
      <header className="flex h-16 items-center justify-between border-b border-zinc-800 px-5">
        <div>
          <p className="text-sm font-semibold text-zinc-100">{agent.name}</p>
          <p className="text-xs text-zinc-500">{agent.title || agent.role}</p>
        </div>
        <button type="button" onClick={onClose} className="rounded-md p-2 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"><X className="h-4 w-4" /></button>
      </header>

      <div className="flex border-b border-zinc-800 px-5">
        {(['instructions', 'history', 'budget', 'skills'] as const).map((item) => (
          <button
            key={item}
            type="button"
            onClick={() => setTab(item)}
            className={`border-b-2 px-3 py-3 text-xs capitalize ${tab === item ? 'border-violet-500 text-violet-300' : 'border-transparent text-zinc-500'}`}
          >
            {item === 'budget' ? 'Budget & Cron' : item === 'skills' ? 'Skills & MCP' : item}
          </button>
        ))}
      </div>

      <div className="h-[calc(100%-9.25rem)] overflow-y-auto p-5">
        {tab === 'instructions' && (
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            maxLength={15000}
            className="h-[32rem] w-full resize-none rounded-lg border border-zinc-800 bg-zinc-900 p-4 font-mono text-xs leading-6 text-zinc-200 outline-none focus:border-violet-500"
          />
        )}
        {tab === 'history' && (
          <div className="space-y-2">
            {revisions.map((revision) => (
              <div key={revision._id} className="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-900 p-3">
                <div>
                  <p className="text-xs font-medium text-zinc-200">{revision.changedKeys.join(', ')}</p>
                  <p className="mt-1 text-[10px] text-zinc-500">{new Date(revision.createdAt).toLocaleString()}</p>
                </div>
                <button type="button" onClick={() => restoreRevision(revision._id)} className="flex items-center gap-1.5 rounded-md border border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800">
                  <RotateCcw className="h-3.5 w-3.5" />Restore
                </button>
              </div>
            ))}
          </div>
        )}
        {tab === 'budget' && (
          <div className="space-y-4">
            <VaultKeySelector
              companyId={agent.companyId}
              value={secretKeyName}
              isManualMode={manualAdapterOpen}
              refreshTrigger={tab === 'budget'}
              onSelect={(sel) => {
                setAdapterDirty(true);
                setManualAdapterOpen(Boolean(sel.isManualMode));
                setSecretKeyName(sel.secretKeyName);
                if (sel.adapterType) setAdapterType(sel.adapterType);
                if (sel.baseUrl !== undefined) setBaseUrl(sel.baseUrl);
              }}
              className="mt-1.5 w-full rounded-md border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-200"
            />
            {manualAdapterOpen && (
              <>
                <label className="block text-xs text-zinc-400">AI Provider Adapter (Advanced)
                  <select
                    value={adapterType}
                    onChange={(e) => {
                      setAdapterDirty(true);
                      setAdapterType(e.target.value as AgentAdapterType);
                    }}
                    className="mt-2 w-full rounded-md border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-200"
                  >
                    <option value="groq_llm">Groq</option>
                    <option value="gemini_llm">Gemini</option>
                    <option value="openai_compatible">Universal (OpenRouter / OpenAI / DeepSeek / Ollama)</option>
                    <option value="anthropic_llm">Anthropic Claude</option>
                    <option value="http_webhook">HTTP Webhook</option>
                  </select>
                </label>
                {adapterType === 'openai_compatible' && (
                  <div className="grid grid-cols-2 gap-3">
                    <label className="block text-xs text-zinc-400">Base URL
                      <input value={baseUrl} onChange={(e) => { setAdapterDirty(true); setBaseUrl(e.target.value); }} placeholder="https://openrouter.ai/api/v1" className="mt-2 w-full rounded-md border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-200" />
                    </label>
                    <label className="block text-xs text-zinc-400">Vault Secret Key Name
                      <input value={secretKeyName} onChange={(e) => { setAdapterDirty(true); setSecretKeyName(e.target.value.toUpperCase()); }} placeholder="OPENROUTER_API_KEY" className="mt-2 w-full rounded-md border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-200" />
                    </label>
                  </div>
                )}
                {adapterType === 'anthropic_llm' && (
                  <label className="block text-xs text-zinc-400">Vault Secret Key Name
                    <input value={secretKeyName} onChange={(e) => { setAdapterDirty(true); setSecretKeyName(e.target.value.toUpperCase()); }} placeholder="ANTHROPIC_API_KEY" className="mt-2 w-full rounded-md border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-200" />
                  </label>
                )}
                {adapterType === 'http_webhook' && (
                  <label className="block text-xs text-zinc-400">Webhook URL
                    <input value={webhookUrl} onChange={(e) => setWebhookUrl(e.target.value)} placeholder="https://your-agent.example.com/run" className="mt-2 w-full rounded-md border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-200" />
                  </label>
                )}
              </>
            )}
            <ModelSelectorField
              companyId={agent.companyId}
              adapterType={adapterType}
              baseUrl={baseUrl}
              secretKeyName={secretKeyName}
              value={model}
              onChange={setModel}
              autoFillOnAdapterChange={adapterDirty}
              className="mt-2 w-full rounded-md border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono text-sm text-zinc-200"
            />
            <label className="block text-xs text-zinc-400">Monthly budget (USD cents)
              <input type="number" min="0" value={budget} onChange={(event) => setBudget(Number(event.target.value))} className="mt-2 w-full rounded-md border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-200" />
            </label>
            <label className="block text-xs text-zinc-400">Heartbeat schedule (5-field cron)
              <input value={heartbeatCron} onChange={(event) => setHeartbeatCron(event.target.value)} placeholder="0 * * * *" className="mt-2 w-full rounded-md border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono text-sm text-zinc-200" />
            </label>
            <label className="flex items-center justify-between rounded-lg border border-zinc-800 px-3 py-3 text-xs text-zinc-300">
              Enable automatic scheduled heartbeats
              <input
                type="checkbox"
                checked={autoHeartbeatEnabled}
                onChange={(event) => setAutoHeartbeatEnabled(event.target.checked)}
                className="h-4 w-4 accent-violet-600"
              />
            </label>
          </div>
        )}
        {tab === 'skills' && (
          <div className="space-y-6">
            <div className="rounded-xl border border-emerald-500/25 bg-emerald-950/15 p-3.5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Globe className="h-4 w-4 text-emerald-400" />
                    <span className="text-xs font-semibold text-zinc-100">
                      Built-in Free Tools: Wikipedia Search + Public URL Reader
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        enableBuiltinWebTools
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : 'bg-zinc-800 text-zinc-400'
                      }`}
                    >
                      {enableBuiltinWebTools ? 'Active (Zero-Key)' : 'Disabled'}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-zinc-400">
                    Gives this agent live zero-API-key research tools during runs (SSRF-guarded, click Save changes below).
                  </p>
                  <div className="mt-2 flex flex-wrap gap-1.5 font-mono text-[10px]">
                    <span className="rounded border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-cyan-300">
                      wikipedia_search
                    </span>
                    <span className="rounded border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-cyan-300">
                      fetch_public_url
                    </span>
                  </div>
                </div>
                <input
                  type="checkbox"
                  aria-label="Enable Built-in Free Web Tools"
                  checked={enableBuiltinWebTools}
                  onChange={(e) => setEnableBuiltinWebTools(e.target.checked)}
                  className="mt-1 h-4 w-4 shrink-0 accent-emerald-500"
                />
              </div>
            </div>

            <div>
              <div className="flex items-center gap-2 text-xs font-semibold text-zinc-200">
                <BookOpen className="h-4 w-4 text-violet-400" />
                Attached Skills
              </div>
              <p className="mt-1 text-[11px] text-zinc-500">
                Selected skills inject into this agent&apos;s heartbeat prompt (click Save changes below to persist).
              </p>
              <div className="mt-3 space-y-2">
                {companySkills.length === 0 ? (
                  <p className="text-xs text-zinc-500">No workspace skills defined yet. Add some under Skills in the sidebar.</p>
                ) : (
                  companySkills.map((skill) => (
                    <label
                      key={skill._id}
                      className="flex cursor-pointer items-center justify-between rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2.5 text-xs"
                    >
                      <div>
                        <p className="font-medium text-zinc-200">
                          {skill.name} <span className="font-mono text-[10px] text-zinc-500">v{skill.version}</span>
                        </p>
                        <p className="text-[11px] text-zinc-500">{skill.category}</p>
                      </div>
                      <input
                        type="checkbox"
                        checked={selectedSkillIds.includes(skill._id)}
                        onChange={() => toggleSkill(skill._id)}
                        className="h-4 w-4 accent-violet-600"
                      />
                    </label>
                  ))
                )}
              </div>
            </div>

            <div className="border-t border-zinc-800 pt-5">
              <div className="flex items-center gap-2 text-xs font-semibold text-zinc-200">
                <Globe className="h-4 w-4 text-emerald-400" />
                Attached External Tools &amp; MCP Integrations
              </div>
              <p className="mt-1 text-[11px] text-zinc-500">
                Enable external HTTP APIs or MCP server tools this agent can invoke during runs (click Save changes below).
              </p>
              <div className="mt-3 space-y-2">
                {companyTools.length === 0 ? (
                  <p className="text-xs text-zinc-500">No external tools defined yet. Add some under Skills &rarr; External Tools &amp; MCP.</p>
                ) : (
                  companyTools.map((tool) => (
                    <label
                      key={tool._id}
                      className="flex cursor-pointer items-center justify-between rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2.5 text-xs"
                    >
                      <div className="min-w-0 pr-2">
                        <p className="font-mono font-medium text-zinc-200">
                          {tool.name} <span className="text-[10px] text-cyan-400">({tool.kind})</span>
                        </p>
                        <p className="truncate text-[11px] text-zinc-500">{tool.description}</p>
                      </div>
                      <input
                        type="checkbox"
                        checked={selectedToolIds.includes(tool._id)}
                        onChange={() => toggleTool(tool._id)}
                        className="h-4 w-4 accent-emerald-500"
                      />
                    </label>
                  ))
                )}
              </div>
            </div>

            <div className="border-t border-zinc-800 pt-5">
              <div className="flex items-center gap-2 text-xs font-semibold text-zinc-200">
                <KeyRound className="h-4 w-4 text-cyan-400" />
                External Agent / MCP API Keys
              </div>
              <p className="mt-1 text-[11px] text-zinc-500">
                Authenticate external coding agents or webhooks against <code className="text-cyan-300">POST /api/mcp</code>.
              </p>

              <div className="mt-3 flex gap-2">
                <input
                  value={newKeyLabel}
                  onChange={(e) => setNewKeyLabel(e.target.value)}
                  placeholder="Key label"
                  className="flex-1 rounded-md border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-200"
                />
                <button
                  type="button"
                  onClick={() => void generateApiKey()}
                  className="inline-flex items-center gap-1 rounded-md bg-cyan-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-cyan-600"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Generate Key
                </button>
              </div>

              {revealedToken && (
                <div className="mt-3 rounded-lg border border-emerald-500/40 bg-emerald-950/30 p-3 text-xs">
                  <p className="font-medium text-emerald-300">Copy token now (shown once):</p>
                  <div className="mt-1.5 flex items-center justify-between gap-2">
                    <code className="break-all font-mono text-[11px] text-emerald-200">{revealedToken}</code>
                    <button
                      type="button"
                      onClick={() => {
                        if (navigator.clipboard?.writeText) {
                          navigator.clipboard.writeText(revealedToken).catch(() => {});
                        }
                      }}
                      className="shrink-0 rounded border border-emerald-700 p-1 text-emerald-300 hover:bg-emerald-900/50"
                      title="Copy token"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              )}

              <div className="mt-3 space-y-2">
                {apiKeys.map((k) => (
                  <div
                    key={k._id}
                    className="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs"
                  >
                    <div>
                      <p className="font-medium text-zinc-200">{k.label}</p>
                      <p className="font-mono text-[11px] text-zinc-500">
                        {k.maskedPreview} {k.revokedAt ? '• Revoked' : ''}
                      </p>
                    </div>
                    {!k.revokedAt && (
                      <button
                        type="button"
                        onClick={() => void revokeApiKey(k._id)}
                        className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-red-300"
                        title="Revoke key"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
        {errorMessage && (
          <p role="alert" className="mt-4 rounded-md border border-red-500/30 bg-red-500/5 px-3 py-2 text-xs text-red-300">
            {errorMessage}
          </p>
        )}
      </div>

      <footer className="flex h-16 items-center justify-between border-t border-zinc-800 px-5">
        {onRequestDelete ? (
          <button
            type="button"
            onClick={() => onRequestDelete(agent)}
            className="flex items-center gap-1.5 rounded-md border border-red-500/30 px-3 py-2 text-xs font-medium text-red-300 hover:bg-red-500/10"
          >
            <Trash2 className="h-3.5 w-3.5" />Remove Agent
          </button>
        ) : <span />}
        <button type="button" onClick={save} disabled={saving} className="flex items-center gap-2 rounded-md bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50">
          <Save className="h-3.5 w-3.5" />{saving ? 'Saving...' : 'Save changes'}
        </button>
      </footer>
    </div>
  );
}
