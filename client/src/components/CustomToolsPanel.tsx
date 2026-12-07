import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Globe, Loader2, Play, Plus, Plug, Sparkles, Trash2 } from 'lucide-react';
import { apiDelete, apiGet, apiPatch, apiPost } from '../lib/api';
import type { CustomTool } from '../types/models';
import AnimatedDialog from './AnimatedDialog';
import { useToast } from './ToastProvider';

const TOOL_TEMPLATES = [
  {
    name: 'wiki_topic_lookup',
    displayName: 'Wikipedia Live Search (Free)',
    kind: 'http_json' as const,
    httpMethod: 'GET' as const,
    endpointUrl: 'https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&utf8=1&srlimit=3',
    description: 'Searches live Wikipedia articles with zero API key required.',
    mcpToolName: '',
    secretKeyName: '',
    authHeaderName: 'Authorization',
    authPrefix: 'Bearer ',
    parametersSchema: JSON.stringify(
      {
        type: 'object',
        properties: {
          srsearch: { type: 'string', description: 'Wikipedia search keywords' },
        },
        required: ['srsearch'],
      },
      null,
      2,
    ),
  },
  {
    name: 'github_repo_info',
    displayName: 'GitHub Repository Info',
    kind: 'http_json' as const,
    httpMethod: 'GET' as const,
    endpointUrl: 'https://api.github.com/repos/dvsh03/ForgeAI',
    description: 'Fetches public metadata, stars, and open issue count for a GitHub repository.',
    mcpToolName: '',
    secretKeyName: '',
    authHeaderName: 'Authorization',
    authPrefix: 'Bearer ',
    parametersSchema: JSON.stringify({ type: 'object', properties: {} }, null, 2),
  },
  {
    name: 'external_mcp_search',
    displayName: 'External MCP Search Tool',
    kind: 'mcp_server' as const,
    httpMethod: 'POST' as const,
    endpointUrl: 'https://mcp.example.com/rpc',
    description: 'Invokes an external MCP JSON-RPC tool to query live external knowledge.',
    mcpToolName: 'search_docs',
    secretKeyName: 'MCP_API_KEY',
    authHeaderName: 'Authorization',
    authPrefix: 'Bearer ',
    parametersSchema: JSON.stringify(
      {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search query string' },
        },
        required: ['query'],
      },
      null,
      2,
    ),
  },
];

interface DiscoveredMcpTool {
  name: string;
  mcpToolName: string;
  description: string;
  parametersSchema: Record<string, unknown>;
}

interface VaultSecretOption {
  _id: string;
  key: string;
  maskedPreview: string;
}

export default function CustomToolsPanel({ companyId }: { companyId: string }) {
  const toast = useToast();
  const [tools, setTools] = useState<CustomTool[]>([]);
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);
  const [discoverOpen, setDiscoverOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const [form, setForm] = useState({
    name: '',
    displayName: '',
    kind: 'http_json' as 'http_json' | 'mcp_server',
    httpMethod: 'POST' as 'GET' | 'POST' | 'PUT' | 'PATCH',
    endpointUrl: '',
    mcpToolName: '',
    description: '',
    secretKeyName: '',
    authHeaderName: 'Authorization',
    authPrefix: 'Bearer ',
    parametersSchema: JSON.stringify(
      {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Input parameter' },
        },
      },
      null,
      2,
    ),
  });

  const [discoverUrl, setDiscoverUrl] = useState('');
  const [discoverSecretKey, setDiscoverSecretKey] = useState('');
  const [discovering, setDiscovering] = useState(false);
  const [discovered, setDiscovered] = useState<DiscoveredMcpTool[]>([]);

  const [testingId, setTestingId] = useState('');
  const [testOutput, setTestOutput] = useState<{ toolName: string; result: unknown } | null>(null);
  const [vaultSecrets, setVaultSecrets] = useState<VaultSecretOption[]>([]);
  const [useCustomSecretKey, setUseCustomSecretKey] = useState(false);
  const [useCustomDiscoverSecretKey, setUseCustomDiscoverSecretKey] = useState(false);

  const loadTools = useCallback(async () => {
    try {
      const [toolsRes, secretsRes] = await Promise.all([
        apiGet<{ tools: CustomTool[] }>(`/api/companies/${companyId}/tools`),
        apiGet<{ secrets: VaultSecretOption[] }>(`/api/companies/${companyId}/secrets`).catch(() => ({ secrets: [] })),
      ]);
      setTools(toolsRes.tools || []);
      setVaultSecrets(secretsRes.secrets || []);
    } catch (err) {
      toast.error('Failed to load external tools', err instanceof Error ? err.message : undefined);
    } finally {
      setLoading(false);
    }
  }, [companyId, toast]);

  useEffect(() => {
    setLoading(true);
    void loadTools();
  }, [companyId]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    let parsedSchema: Record<string, unknown> = { type: 'object', properties: {} };
    try {
      const candidate = JSON.parse(form.parametersSchema || '{}');
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
        toast.error('Parameters Schema must be a JSON object');
        return;
      }
      parsedSchema = candidate as Record<string, unknown>;
    } catch {
      toast.error('Parameters Schema must be valid JSON');
      return;
    }

    setSaving(true);
    try {
      const res = await apiPost<{ tool: CustomTool }>(`/api/companies/${companyId}/tools`, {
        ...form,
        parametersSchema: parsedSchema,
      });
      setTools((prev) => [res.tool, ...prev]);
      setCreateOpen(false);
      setUseCustomSecretKey(false);
      setForm({
        name: '',
        displayName: '',
        description: '',
        kind: 'http_json',
        endpointUrl: '',
        httpMethod: 'POST',
        mcpToolName: '',
        authHeaderName: 'Authorization',
        authPrefix: 'Bearer ',
        secretKeyName: '',
        parametersSchema: '{\n  "type": "object",\n  "properties": {}\n}',
      });
      toast.success('External tool added', `${res.tool.name} is ready to attach to agents.`);
    } catch (err) {
      toast.error('Failed to create tool', err instanceof Error ? err.message : undefined);
    } finally {
      setSaving(false);
    }
  };

  const handleDiscoverMcp = async (e: FormEvent) => {
    e.preventDefault();
    if (!discoverUrl.trim()) return;
    setDiscovering(true);
    setDiscovered([]);
    try {
      const res = await apiPost<{ tools: DiscoveredMcpTool[] }>(
        `/api/companies/${companyId}/tools/discover-mcp`,
        {
          endpointUrl: discoverUrl.trim(),
          secretKeyName: discoverSecretKey.trim().toUpperCase(),
        },
      );
      setDiscovered(res.tools || []);
      if (!res.tools?.length) {
        toast.info('Connected to MCP server, no tools returned');
      }
    } catch (err) {
      toast.error('MCP discovery failed', err instanceof Error ? err.message : undefined);
    } finally {
      setDiscovering(false);
    }
  };

  const importDiscoveredTool = async (item: DiscoveredMcpTool) => {
    try {
      const res = await apiPost<{ tool: CustomTool }>(`/api/companies/${companyId}/tools`, {
        name: item.name,
        displayName: item.mcpToolName || item.name,
        description: item.description,
        kind: 'mcp_server',
        endpointUrl: discoverUrl.trim(),
        mcpToolName: item.mcpToolName || item.name,
        parametersSchema: item.parametersSchema,
        secretKeyName: discoverSecretKey.trim().toUpperCase(),
      });
      setTools((prev) => [res.tool, ...prev]);
      toast.success(`Imported MCP tool "${res.tool.name}"`);
    } catch (err) {
      toast.error('Import failed', err instanceof Error ? err.message : undefined);
    }
  };

  const toggleEnabled = async (tool: CustomTool) => {
    try {
      const res = await apiPatch<{ tool: CustomTool }>(`/api/tools/${tool._id}`, {
        isEnabled: !tool.isEnabled,
      });
      setTools((prev) => prev.map((t) => (t._id === tool._id ? res.tool : t)));
    } catch (err) {
      toast.error('Unable to toggle tool', err instanceof Error ? err.message : undefined);
    }
  };

  const removeTool = async (tool: CustomTool) => {
    try {
      await apiDelete(`/api/tools/${tool._id}`);
      setTools((prev) => prev.filter((t) => t._id !== tool._id));
      toast.success(`Deleted ${tool.name}`);
    } catch (err) {
      toast.error('Unable to delete tool', err instanceof Error ? err.message : undefined);
    }
  };

  const testTool = async (tool: CustomTool) => {
    setTestingId(tool._id);
    try {
      const sampleArgs =
        tool.name === 'wiki_topic_lookup' || tool.endpointUrl.includes('wikipedia.org')
          ? { srsearch: 'Artificial Intelligence' }
          : {};
      const res = await apiPost<{ result: unknown }>(`/api/tools/${tool._id}/test`, { args: sampleArgs });
      setTestOutput({ toolName: tool.name, result: res.result });
    } catch (err) {
      toast.error('Tool test failed', err instanceof Error ? err.message : undefined);
    } finally {
      setTestingId('');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-zinc-400">
          Connect any external REST API or MCP JSON-RPC server. Attach tools to agents in Org Chart &rarr; Edit &rarr; Skills &amp; MCP.
        </p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setDiscoverOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-600/40 bg-cyan-950/30 px-3 py-2 text-xs font-medium text-cyan-200 hover:bg-cyan-900/40"
          >
            <Plug className="h-3.5 w-3.5 text-cyan-400" />
            Discover MCP Server
          </button>
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-violet-500"
          >
            <Plus className="h-3.5 w-3.5" />
            Add External Tool
          </button>
        </div>
      </div>

      {testOutput && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-4">
          <div className="mb-2 flex items-center justify-between text-xs">
            <span className="font-semibold text-emerald-300">
              Test Response: <code>{testOutput.toolName}</code>
            </span>
            <button
              type="button"
              onClick={() => setTestOutput(null)}
              className="text-zinc-400 hover:text-zinc-200"
            >
              Dismiss
            </button>
          </div>
          <pre className="max-h-44 overflow-auto rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-[11px] text-zinc-300">
            {JSON.stringify(testOutput.result, null, 2)}
          </pre>
        </div>
      )}

      {loading ? (
        <div className="h-48 animate-pulse rounded-xl bg-zinc-900" />
      ) : tools.length === 0 ? (
        <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-900/40 p-10 text-center">
          <Globe className="mx-auto h-8 w-8 text-zinc-600" />
          <p className="mt-3 text-sm font-medium text-zinc-300">No external tools or MCP integrations yet</p>
          <p className="mt-1 text-xs text-zinc-500">
            Add an HTTP JSON endpoint or discover an external MCP server so agents can call external services directly.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {tools.map((tool) => (
            <div key={tool._id} className="rounded-xl border border-zinc-800 bg-zinc-900 p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-zinc-100">{tool.name}</span>
                    <span className="rounded border border-zinc-700 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
                      {tool.kind === 'mcp_server' ? 'MCP' : tool.httpMethod || 'POST'}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-zinc-400">{tool.description}</p>
                  <p className="mt-1.5 truncate font-mono text-[10px] text-zinc-500">{tool.endpointUrl}</p>
                  {tool.secretKeyName && (
                    <p className="mt-1 font-mono text-[10px] text-violet-400">
                      Auth Vault Key: {tool.secretKeyName}
                    </p>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void toggleEnabled(tool)}
                    className={`rounded-md border px-2 py-1 text-[10px] font-medium ${
                      tool.isEnabled
                        ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-300'
                        : 'border-zinc-700 text-zinc-500'
                    }`}
                  >
                    {tool.isEnabled ? 'Enabled' : 'Disabled'}
                  </button>
                  <button
                    type="button"
                    disabled={testingId === tool._id}
                    onClick={() => void testTool(tool)}
                    title="Test execute tool"
                    className="rounded-md border border-zinc-700 p-1.5 text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
                  >
                    {testingId === tool._id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => void removeTool(tool)}
                    title="Delete tool"
                    className="rounded-md border border-zinc-700 p-1.5 text-zinc-500 hover:border-red-500/40 hover:text-red-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {createOpen && (
        <AnimatedDialog
          title="Add External Tool or MCP Endpoint"
          description="Agents attached to this tool can invoke it directly during heartbeats. SSRF protections block private/localhost IPs."
          onClose={() => !saving && setCreateOpen(false)}
        >
          <form onSubmit={handleCreate} className="space-y-3.5 p-5">
            <div className="flex flex-wrap gap-2">
              {TOOL_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.name}
                  type="button"
                  onClick={() => {
                    setUseCustomSecretKey(false);
                    setForm(tpl);
                  }}
                  className="inline-flex items-center gap-1 rounded-full border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-300 hover:border-violet-500"
                >
                  <Sparkles className="h-3 w-3 text-violet-400" />
                  Template: {tpl.displayName}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="text-xs text-zinc-400">
                Function Name *
                <input
                  required
                  pattern="[A-Za-z][A-Za-z0-9_]{1,63}"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="fetch_weather"
                  className="dialog-input font-mono"
                />
              </label>
              <label className="text-xs text-zinc-400">
                Tool Type
                <select
                  value={form.kind}
                  onChange={(e) => setForm({ ...form, kind: e.target.value as 'http_json' | 'mcp_server' })}
                  className="dialog-input"
                >
                  <option value="http_json">HTTP JSON API</option>
                  <option value="mcp_server">External MCP Server (JSON-RPC)</option>
                </select>
              </label>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <label className="col-span-2 text-xs text-zinc-400">
                Endpoint URL *
                <input
                  required
                  type="url"
                  value={form.endpointUrl}
                  onChange={(e) => setForm({ ...form, endpointUrl: e.target.value })}
                  placeholder="https://api.example.com/v1/action"
                  className="dialog-input font-mono"
                />
              </label>
              {form.kind === 'http_json' ? (
                <label className="text-xs text-zinc-400">
                  HTTP Method
                  <select
                    value={form.httpMethod}
                    onChange={(e) => setForm({ ...form, httpMethod: e.target.value as 'GET' | 'POST' | 'PUT' | 'PATCH' })}
                    className="dialog-input"
                  >
                    <option value="POST">POST</option>
                    <option value="GET">GET</option>
                    <option value="PUT">PUT</option>
                    <option value="PATCH">PATCH</option>
                  </select>
                </label>
              ) : (
                <label className="text-xs text-zinc-400">
                  MCP Tool Name
                  <input
                    value={form.mcpToolName}
                    onChange={(e) => setForm({ ...form, mcpToolName: e.target.value })}
                    placeholder="same as function name"
                    className="dialog-input font-mono"
                  />
                </label>
              )}
            </div>

            <label className="block text-xs text-zinc-400">
              Description (shown to LLM) *
              <input
                required
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                placeholder="Explain when and how the AI agent should call this tool..."
                className="dialog-input"
              />
            </label>

            <div className="grid grid-cols-3 gap-3">
              <div className="text-xs text-zinc-400">
                <label className="block">
                  Vault Secret Key (Auto-Pick)
                  <select
                    value={
                      useCustomSecretKey
                        ? '__CUSTOM__'
                        : vaultSecrets.some((s) => s.key === form.secretKeyName) || !form.secretKeyName
                          ? form.secretKeyName
                          : '__CUSTOM__'
                    }
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === '__CUSTOM__') {
                        setUseCustomSecretKey(true);
                      } else {
                        setUseCustomSecretKey(false);
                        setForm({ ...form, secretKeyName: val });
                      }
                    }}
                    className="dialog-input font-mono"
                  >
                    <option value="">None (Public / Zero-Key)</option>
                    {vaultSecrets.map((s) => (
                      <option key={s._id} value={s.key}>
                        {s.key} ({s.maskedPreview})
                      </option>
                    ))}
                    <option value="__CUSTOM__">Custom key name...</option>
                  </select>
                </label>
                {(useCustomSecretKey ||
                  (form.secretKeyName && !vaultSecrets.some((s) => s.key === form.secretKeyName))) && (
                  <input
                    aria-label="Custom Vault secret key name"
                    value={form.secretKeyName}
                    onChange={(e) => setForm({ ...form, secretKeyName: e.target.value.toUpperCase() })}
                    placeholder="GITHUB_TOKEN"
                    className="dialog-input mt-1.5 font-mono"
                  />
                )}
              </div>
              <label className="text-xs text-zinc-400">
                Auth Header
                <input
                  value={form.authHeaderName}
                  onChange={(e) => setForm({ ...form, authHeaderName: e.target.value })}
                  placeholder="Authorization"
                  className="dialog-input font-mono"
                />
              </label>
              <label className="text-xs text-zinc-400">
                Auth Prefix
                <input
                  value={form.authPrefix}
                  onChange={(e) => setForm({ ...form, authPrefix: e.target.value })}
                  placeholder="Bearer "
                  className="dialog-input font-mono"
                />
              </label>
            </div>

            <label className="block text-xs text-zinc-400">
              Parameters JSON Schema
              <textarea
                rows={4}
                value={form.parametersSchema}
                onChange={(e) => setForm({ ...form, parametersSchema: e.target.value })}
                className="dialog-input font-mono text-[11px]"
              />
            </label>

            <div className="flex justify-end gap-2 border-t border-zinc-800 pt-4">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="rounded-md border border-zinc-700 px-3 py-2 text-xs text-zinc-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-md bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
              >
                {saving ? 'Saving…' : 'Create Tool'}
              </button>
            </div>
          </form>
        </AnimatedDialog>
      )}

      {discoverOpen && (
        <AnimatedDialog
          title="Discover External MCP Server Tools"
          description="Connect to any JSON-RPC 2.0 MCP endpoint, list its tools, and import them in one click."
          onClose={() => !discovering && setDiscoverOpen(false)}
        >
          <div className="space-y-4 p-5">
            <form onSubmit={handleDiscoverMcp} className="space-y-3">
              <label className="block text-xs text-zinc-400">
                MCP Server URL *
                <input
                  required
                  type="url"
                  value={discoverUrl}
                  onChange={(e) => setDiscoverUrl(e.target.value)}
                  placeholder="https://mcp.example.com/rpc"
                  className="dialog-input font-mono"
                />
              </label>
              <div className="block text-xs text-zinc-400">
                <label className="block">
                  Vault Secret Key (Auto-Pick)
                  <select
                    value={
                      useCustomDiscoverSecretKey
                        ? '__CUSTOM__'
                        : vaultSecrets.some((s) => s.key === discoverSecretKey) || !discoverSecretKey
                          ? discoverSecretKey
                          : '__CUSTOM__'
                    }
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === '__CUSTOM__') {
                        setUseCustomDiscoverSecretKey(true);
                      } else {
                        setUseCustomDiscoverSecretKey(false);
                        setDiscoverSecretKey(val);
                      }
                    }}
                    className="dialog-input font-mono"
                  >
                    <option value="">None (Public MCP Server)</option>
                    {vaultSecrets.map((s) => (
                      <option key={s._id} value={s.key}>
                        {s.key} ({s.maskedPreview})
                      </option>
                    ))}
                    <option value="__CUSTOM__">Custom key name...</option>
                  </select>
                </label>
                {(useCustomDiscoverSecretKey ||
                  (discoverSecretKey && !vaultSecrets.some((s) => s.key === discoverSecretKey))) && (
                  <input
                    aria-label="Custom MCP Vault secret key name"
                    value={discoverSecretKey}
                    onChange={(e) => setDiscoverSecretKey(e.target.value.toUpperCase())}
                    placeholder="MCP_API_KEY"
                    className="dialog-input mt-1.5 font-mono"
                  />
                )}
              </div>
              <button
                type="submit"
                disabled={discovering}
                className="inline-flex items-center gap-1.5 rounded-md bg-cyan-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-cyan-600 disabled:opacity-50"
              >
                {discovering ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plug className="h-3.5 w-3.5" />}
                {discovering ? 'Discovering…' : 'Fetch tools/list'}
              </button>
            </form>

            {discovered.length > 0 && (
              <div className="max-h-60 space-y-2 overflow-y-auto border-t border-zinc-800 pt-3">
                {discovered.map((item) => (
                  <div
                    key={item.name}
                    className="flex items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-900 p-3 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-mono font-semibold text-zinc-100">{item.name}</p>
                      <p className="truncate text-[11px] text-zinc-400">{item.description}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void importDiscoveredTool(item)}
                      className="shrink-0 rounded-md bg-violet-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-violet-500"
                    >
                      Import
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </AnimatedDialog>
      )}
    </div>
  );
}
