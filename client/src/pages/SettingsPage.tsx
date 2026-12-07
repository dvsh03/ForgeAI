import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  Download,
  KeyRound,
  Loader2,
  Plus,
  Shield,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  UserPlus,
  Users,
  XCircle,
} from 'lucide-react';
import { apiDelete, apiDownload, apiGet, apiPatch, apiPost } from '../lib/api';
import type { Company, CompanyMember, CompanyRole } from '../types/models';
import AnimatedDialog from '../components/AnimatedDialog';
import { useToast } from '../components/ToastProvider';

interface SecretRow {
  _id: string;
  key: string;
  maskedPreview: string;
  createdAt: string;
}

interface SecretVerifyState {
  supported: boolean;
  valid: boolean | null;
  provider?: string;
  status?: number | null;
  message: string;
}

const PROVIDER_KEY_PRESETS = [
  { label: 'Groq', key: 'GROQ_API_KEY' },
  { label: 'Gemini', key: 'GEMINI_API_KEY' },
  { label: 'OpenRouter', key: 'OPENROUTER_API_KEY' },
  { label: 'OpenAI', key: 'OPENAI_API_KEY' },
  { label: 'Claude', key: 'ANTHROPIC_API_KEY' },
  { label: 'DeepSeek', key: 'DEEPSEEK_API_KEY' },
];

const COMMON_SECRET_KEYS = [
  'GROQ_API_KEY',
  'GEMINI_API_KEY',
  'OPENROUTER_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'DEEPSEEK_API_KEY',
  'MISTRAL_API_KEY',
];

interface SettingsPageProps {
  companyId: string;
  onWorkspaceCreated?: (company: Company) => void;
  onWorkspaceDeleted?: (companyId: string) => void;
}

export default function SettingsPage({ companyId, onWorkspaceCreated, onWorkspaceDeleted }: SettingsPageProps) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [company, setCompany] = useState<Company | null>(null);
  const [secrets, setSecrets] = useState<SecretRow[]>([]);
  const [secretName, setSecretName] = useState('GROQ_API_KEY');
  const [secretValue, setSecretValue] = useState('');
  const [verifyBeforeSave, setVerifyBeforeSave] = useState(true);
  const [autoNumberSlot, setAutoNumberSlot] = useState(true);
  const [secretOpen, setSecretOpen] = useState(false);
  const [verifyingKey, setVerifyingKey] = useState<string | null>(null);
  const [verifyStates, setVerifyStates] = useState<Record<string, SecretVerifyState>>({});
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [confirmDeleteName, setConfirmDeleteName] = useState('');
  const [deletingWorkspace, setDeletingWorkspace] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [saving, setSaving] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [savingSecret, setSavingSecret] = useState(false);
  const [secretError, setSecretError] = useState('');
  const [workspaceError, setWorkspaceError] = useState('');
  const [workspaceStatus, setWorkspaceStatus] = useState('');
  const [vaultStatus, setVaultStatus] = useState('');
  const importInputRef = useRef<HTMLInputElement>(null);
  const [statusMessage, setStatusMessage] = useState('');
  const [members, setMembers] = useState<CompanyMember[]>([]);
  const [currentUserRole, setCurrentUserRole] = useState<CompanyRole>('viewer');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'admin' | 'member' | 'viewer'>('viewer');
  const [inviting, setInviting] = useState(false);
  const [teamError, setTeamError] = useState('');
  const [teamStatus, setTeamStatus] = useState('');

  useEffect(() => {
    setWorkspaceError('');
    setTeamError('');
    setTeamStatus('');
    apiGet<{ company: Company }>(`/api/companies/${companyId}`)
      .then((response) => {
        setCompany(response.company);
        if (response.company.currentUserRole) {
          setCurrentUserRole(response.company.currentUserRole);
        }
      })
      .catch((error) => {
        setCompany(null);
        setWorkspaceError(error instanceof Error ? error.message : 'Unable to load workspace settings.');
      });
    apiGet<{ secrets: SecretRow[] }>(`/api/companies/${companyId}/secrets`)
      .then((response) => setSecrets(response.secrets || []))
      .catch(() => setSecrets([]));
    apiGet<{ members: CompanyMember[]; currentUserRole?: CompanyRole }>(`/api/companies/${companyId}/members`)
      .then((response) => {
        setMembers(response.members || []);
        if (response.currentUserRole) setCurrentUserRole(response.currentUserRole);
      })
      .catch(() => setMembers([]));
  }, [companyId]);

  const canManageAdmin = currentUserRole === 'owner' || currentUserRole === 'admin';

  const inviteTeammate = async () => {
    if (!inviteEmail.trim()) return;
    setInviting(true);
    setTeamError('');
    setTeamStatus('');
    try {
      const res = await apiPost<{ member: CompanyMember; message?: string }>(
        `/api/companies/${companyId}/members/invite`,
        { email: inviteEmail.trim(), role: inviteRole },
      );
      setMembers((prev) => [...prev, res.member]);
      setInviteEmail('');
      setTeamStatus(res.message || `Added ${res.member.email} as ${res.member.role}.`);
    } catch (err) {
      setTeamError(err instanceof Error ? err.message : 'Failed to invite teammate.');
    } finally {
      setInviting(false);
    }
  };

  const changeMemberRole = async (memberUserId: string, role: 'admin' | 'member' | 'viewer') => {
    setTeamError('');
    setTeamStatus('');
    try {
      await apiPatch(`/api/companies/${companyId}/members/${memberUserId}`, { role });
      setMembers((prev) =>
        prev.map((m) => (m.userId === memberUserId ? { ...m, role } : m)),
      );
      setTeamStatus('Member role updated.');
    } catch (err) {
      setTeamError(err instanceof Error ? err.message : 'Unable to update role.');
    }
  };

  const removeMember = async (memberUserId: string) => {
    setTeamError('');
    setTeamStatus('');
    try {
      await apiDelete(`/api/companies/${companyId}/members/${memberUserId}`);
      setMembers((prev) => prev.filter((m) => m.userId !== memberUserId));
      setTeamStatus('Member removed from workspace.');
    } catch (err) {
      setTeamError(err instanceof Error ? err.message : 'Unable to remove member.');
    }
  };

  const saveCompany = async () => {
    if (!company) return;
    setSaving(true);
    setWorkspaceError('');
    setWorkspaceStatus('');
    try {
      const response = await apiPatch<{ company: Company }>(`/api/companies/${companyId}`, {
        name: company.name,
        budgetMonthlyCents: company.budgetMonthlyCents,
        requireHireApproval: company.requireHireApproval,
      });
      setCompany(response.company);
      setWorkspaceStatus('Workspace settings updated.');
    } catch (error) {
      setWorkspaceError(error instanceof Error ? error.message : 'Unable to save workspace settings.');
    } finally {
      setSaving(false);
    }
  };

  const computeNextSlot = (baseKey: string) => {
    const normalized = baseKey.trim().toUpperCase();
    if (!normalized) return '';
    const existingKeys = new Set(secrets.map((s) => s.key));
    if (!existingKeys.has(normalized)) return normalized;
    let idx = 2;
    while (existingKeys.has(`${normalized}_${idx}`)) idx += 1;
    return `${normalized}_${idx}`;
  };

  const normalizedSecretInput = secretName.trim().toUpperCase();
  const keyAlreadyExists = secrets.some((s) => s.key === normalizedSecretInput);
  const previewAutoKey = computeNextSlot(normalizedSecretInput);

  const addSecret = async () => {
    if (!secretValue.trim()) {
      setSecretError('Secret value is required.');
      return;
    }
    setSavingSecret(true);
    setSecretError('');
    setVaultStatus('');
    try {
      const response = await apiPost<{ secret: SecretRow; verification?: SecretVerifyState }>(
        `/api/companies/${companyId}/secrets`,
        {
          key: secretName,
          value: secretValue,
          verifyBeforeSave,
          autoNumber: keyAlreadyExists && autoNumberSlot,
        },
      );
      const savedKey = response.secret.key;
      setSecrets((current) => [...current.filter((item) => item.key !== savedKey), response.secret]);
      if (response.verification) {
        setVerifyStates((prev) => ({
          ...prev,
          [savedKey]: response.verification!,
        }));
      }
      setSecretValue('');
      setSecretOpen(false);
      setVaultStatus(
        response.verification?.valid
          ? `${savedKey} verified & saved to the encrypted vault.`
          : `${savedKey} saved to the encrypted vault.`,
      );
    } catch (error) {
      setSecretError(error instanceof Error ? error.message : 'Unable to save secret.');
    } finally {
      setSavingSecret(false);
    }
  };

  const verifySecret = async (key: string) => {
    setVerifyingKey(key);
    setVaultStatus('');
    try {
      const result = await apiPost<SecretVerifyState & { key: string }>(
        `/api/companies/${companyId}/secrets/${encodeURIComponent(key)}/verify`,
      );
      setVerifyStates((prev) => ({ ...prev, [key]: result }));
      if (result.valid === true) {
        toast.success(`${key} is valid`, result.message);
      } else if (result.valid === false) {
        toast.error(`${key} is invalid`, result.message);
      } else {
        toast.info(`${key} saved`, result.message);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : `Unable to verify ${key}.`;
      setVerifyStates((prev) => ({
        ...prev,
        [key]: { supported: true, valid: false, message: msg },
      }));
      toast.error('Verification failed', msg);
    } finally {
      setVerifyingKey(null);
    }
  };

  const removeSecret = async (key: string) => {
    setSecretError('');
    setVaultStatus('');
    try {
      await apiDelete(`/api/companies/${companyId}/secrets/${encodeURIComponent(key)}`);
      setSecrets((current) => current.filter((item) => item.key !== key));
      setVerifyStates((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      setVaultStatus(`${key} removed from vault.`);
    } catch (error) {
      setVaultStatus(error instanceof Error ? error.message : `Unable to remove ${key}.`);
    }
  };

  const exportCompany = async () => {
    try {
      await apiDownload(`/api/companies/${companyId}/export`, `forge-${company?.issuePrefix || 'company'}-${Date.now()}.json`);
      setStatusMessage('Company JSON exported with secrets scrubbed.');
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : 'Unable to export workspace JSON.');
    }
  };

  const importCompany = async (file: File) => {
    try {
      const data = JSON.parse(await file.text());
      const res = await apiPost<{ company?: Company }>('/api/companies/import', data);
      if (res?.company && onWorkspaceCreated) {
        onWorkspaceCreated(res.company);
      }
      setStatusMessage('Company imported successfully. API secrets must be added again.');
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : 'Import failed.');
    }
  };

  const seedDemo = async () => {
    setSeeding(true);
    setStatusMessage('');
    try {
      await apiPost(`/api/companies/${companyId}/seed-demo`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['issues', companyId] }),
        queryClient.invalidateQueries({ queryKey: ['agents', companyId] }),
        queryClient.invalidateQueries({ queryKey: ['goals', companyId] }),
      ]);
      window.dispatchEvent(new CustomEvent('company:seeded'));
      setStatusMessage('Demo company seeded with CEO, CTO, Engineer, and Marketer.');
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : 'Failed to seed demo company.');
    } finally {
      setSeeding(false);
    }
  };

  const deleteWorkspace = async () => {
    if (!company || confirmDeleteName.trim() !== company.name.trim()) return;
    setDeletingWorkspace(true);
    setDeleteError('');
    try {
      await apiDelete(`/api/companies/${companyId}`);
      toast.success('Workspace deleted', `"${company.name}" has been permanently removed.`);
      setDeleteOpen(false);
      setConfirmDeleteName('');
      onWorkspaceDeleted?.(companyId);
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : 'Failed to delete workspace.');
    } finally {
      setDeletingWorkspace(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-zinc-950 p-6">
      <h1 className="text-xl font-semibold text-zinc-100">Company Settings</h1>

      <div className="mt-6 grid max-w-5xl grid-cols-1 gap-5 lg:grid-cols-2">
        <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-5">
          <h2 className="text-sm font-semibold text-zinc-200">Workspace</h2>
          {workspaceError && <p role="alert" className="mt-3 text-xs text-red-400">{workspaceError}</p>}
          {company && (
            <div className="mt-4 space-y-4">
              <label className="block text-xs text-zinc-500">Company name
                <input value={company.name} disabled={!canManageAdmin} onChange={(event) => setCompany({ ...company, name: event.target.value })} className="mt-2 w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-200 disabled:opacity-60" />
              </label>
              <label className="block text-xs text-zinc-500">Monthly budget cap (USD cents)
                <input type="number" min="0" disabled={!canManageAdmin} value={company.budgetMonthlyCents} onChange={(event) => setCompany({ ...company, budgetMonthlyCents: Number(event.target.value) })} className="mt-2 w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-200 disabled:opacity-60" />
              </label>
              <label className="flex items-center justify-between rounded-lg border border-zinc-800 px-3 py-3 text-xs text-zinc-300">
                Require approval for new agent hires
                <input type="checkbox" disabled={!canManageAdmin} checked={company.requireHireApproval} onChange={(event) => setCompany({ ...company, requireHireApproval: event.target.checked })} className="h-4 w-4 accent-violet-600 disabled:opacity-60" />
              </label>
              {canManageAdmin && (
                <button type="button" onClick={saveCompany} disabled={saving} className="rounded-md bg-violet-600 px-3 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50">{saving ? 'Saving...' : 'Save settings'}</button>
              )}
              {workspaceStatus && <p role="status" className="text-xs text-emerald-400">{workspaceStatus}</p>}
            </div>
          )}
        </section>

        <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-5">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-violet-400" />
            <h2 className="text-sm font-semibold text-zinc-200">Encrypted Secrets Vault</h2>
          </div>
          <div className="mt-4 space-y-2">
            {secrets.map((secret) => {
              const vState = verifyStates[secret.key];
              const isVerifying = verifyingKey === secret.key;
              return (
                <div key={secret._id} className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-mono text-xs text-zinc-300">{secret.key}</p>
                      {vState && vState.valid === true && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                          <CheckCircle2 className="h-3 w-3" />
                          Valid
                        </span>
                      )}
                      {vState && vState.valid === false && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-red-500/40 bg-red-500/15 px-2 py-0.5 text-[10px] font-semibold text-red-300">
                          <XCircle className="h-3 w-3" />
                          Invalid{vState.status ? ` (${vState.status})` : ''}
                        </span>
                      )}
                      {vState && vState.valid === null && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                          Custom Key
                        </span>
                      )}
                    </div>
                    <p className="mt-1 font-mono text-[10px] text-zinc-500">{secret.maskedPreview}</p>
                    {vState && (
                      <p className={`mt-1 text-[10px] ${vState.valid === false ? 'text-red-400' : vState.valid === true ? 'text-emerald-400' : 'text-zinc-400'}`}>
                        {vState.message}
                      </p>
                    )}
                  </div>
                  {canManageAdmin && (
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={isVerifying}
                        onClick={() => void verifySecret(secret.key)}
                        title={`Verify ${secret.key} against provider`}
                        className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-[11px] font-medium text-zinc-200 hover:border-violet-500/50 hover:text-violet-300 disabled:opacity-50"
                      >
                        {isVerifying ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <ShieldCheck className="h-3 w-3 text-violet-400" />
                        )}
                        {isVerifying ? 'Checking...' : 'Verify'}
                      </button>
                      <button type="button" onClick={() => removeSecret(secret.key)} className="rounded-md p-2 text-zinc-500 hover:bg-red-500/10 hover:text-red-400"><Trash2 className="h-3.5 w-3.5" /></button>
                    </div>
                  )}
                </div>
              );
            })}
            {secrets.length === 0 && (
              <p className="rounded-lg border border-dashed border-zinc-800 px-3 py-4 text-center text-xs text-zinc-500">
                No secrets stored yet. Add GROQ_API_KEY or GEMINI_API_KEY.
              </p>
            )}
          </div>
          {canManageAdmin && (
            <button type="button" onClick={() => { setSecretError(''); setSecretOpen(true); }} className="mt-3 flex items-center gap-2 rounded-md border border-violet-500/40 px-3 py-2 text-xs text-violet-300 transition-colors hover:bg-violet-500/10"><Plus className="h-3.5 w-3.5" />Add Secret</button>
          )}
          {vaultStatus && <p role="status" className="mt-3 text-xs text-emerald-400">{vaultStatus}</p>}
        </section>

        <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-5 lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 text-cyan-400" />
              <h2 className="text-sm font-semibold text-zinc-200">Team Access &amp; RBAC</h2>
            </div>
            <span className="inline-flex items-center gap-1 rounded-full border border-zinc-700 bg-zinc-950 px-2.5 py-0.5 text-[11px] font-medium text-zinc-300">
              <Shield className="h-3 w-3 text-violet-400" />
              Your role: <span className="capitalize text-violet-300">{currentUserRole}</span>
            </span>
          </div>
          <p className="mt-1 text-xs text-zinc-500">
            Invite registered teammates with Owner/Admin full control, Member edit access, or Viewer read-only access.
          </p>

          {canManageAdmin && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void inviteTeammate();
              }}
              className="mt-4 flex flex-wrap items-center gap-2"
            >
              <input
                type="email"
                required
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="teammate@company.com"
                className="min-w-[220px] flex-1 rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-200 placeholder:text-zinc-600 focus:border-violet-500 focus:outline-none"
              />
              <select
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as 'admin' | 'member' | 'viewer')}
                className="rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-200 focus:border-violet-500 focus:outline-none"
              >
                <option value="viewer">Viewer (Read-Only)</option>
                <option value="member">Member (Editor)</option>
                <option value="admin">Admin (Full Control)</option>
              </select>
              <button
                type="submit"
                disabled={inviting || !inviteEmail.trim()}
                className="inline-flex items-center gap-1.5 rounded-md bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
              >
                <UserPlus className="h-3.5 w-3.5" />
                {inviting ? 'Inviting...' : 'Invite Teammate'}
              </button>
            </form>
          )}

          {teamError && <p role="alert" className="mt-3 text-xs text-red-400">{teamError}</p>}
          {teamStatus && <p role="status" className="mt-3 text-xs text-emerald-400">{teamStatus}</p>}

          <div className="mt-4 space-y-2">
            {members.map((member) => (
              <div
                key={member.userId}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-950 px-3.5 py-2.5"
              >
                <div>
                  <p className="text-xs font-medium text-zinc-200">{member.name}</p>
                  <p className="text-[11px] text-zinc-500">{member.email}</p>
                </div>
                <div className="flex items-center gap-2">
                  {member.isOwner || !canManageAdmin ? (
                    <span className="rounded-full border border-violet-500/30 bg-violet-500/10 px-2.5 py-0.5 text-[11px] font-medium capitalize text-violet-300">
                      {member.role}
                    </span>
                  ) : (
                    <>
                      <select
                        aria-label={`Role for ${member.email}`}
                        value={member.role}
                        onChange={(e) =>
                          void changeMemberRole(
                            member.userId,
                            e.target.value as 'admin' | 'member' | 'viewer',
                          )
                        }
                        className="rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-200"
                      >
                        <option value="viewer">Viewer</option>
                        <option value="member">Member</option>
                        <option value="admin">Admin</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => void removeMember(member.userId)}
                        title="Remove teammate"
                        className="rounded p-1.5 text-zinc-500 hover:bg-red-500/10 hover:text-red-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
            {members.length === 0 && (
              <p className="rounded-lg border border-dashed border-zinc-800 px-3 py-4 text-center text-xs text-zinc-500">
                No team members listed yet.
              </p>
            )}
          </div>
        </section>

        <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-5 lg:col-span-2">
          <h2 className="text-sm font-semibold text-zinc-200">Data Portability</h2>
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" onClick={exportCompany} className="flex items-center gap-2 rounded-md border border-zinc-700 px-3 py-2 text-xs text-zinc-300 hover:bg-zinc-800"><Download className="h-3.5 w-3.5" />Export Company JSON</button>
            <button type="button" onClick={() => importInputRef.current?.click()} className="flex items-center gap-2 rounded-md border border-zinc-700 px-3 py-2 text-xs text-zinc-300 hover:bg-zinc-800"><Upload className="h-3.5 w-3.5" />Import Company JSON</button>
            <input ref={importInputRef} type="file" accept=".json,application/json" className="hidden" onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void importCompany(file);
              event.target.value = '';
            }} />
            {canManageAdmin && (
              <button type="button" disabled={seeding} onClick={seedDemo} className="flex items-center gap-2 rounded-md bg-violet-600 px-3 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"><Sparkles className="h-3.5 w-3.5" />{seeding ? 'Seeding...' : 'Load Demo Company'}</button>
            )}
          </div>
          {statusMessage && <p role="status" className="mt-3 text-xs text-emerald-400">{statusMessage}</p>}
        </section>

        {currentUserRole === 'owner' && (
          <section className="rounded-xl border border-red-900/50 bg-red-950/10 p-5 lg:col-span-2">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-sm font-semibold text-red-300">Danger Zone</h2>
                <p className="mt-1 text-xs text-zinc-400">
                  Permanently delete this workspace and its agents, goals, and issues. This action cannot be undone.
                </p>
              </div>
              <button
                type="button"
                disabled={!company}
                onClick={() => {
                  setConfirmDeleteName('');
                  setDeleteError('');
                  setDeleteOpen(true);
                }}
                className="flex shrink-0 items-center gap-2 rounded-md border border-red-500/40 bg-red-600/20 px-3 py-2 text-xs font-semibold text-red-300 transition-colors hover:bg-red-600/30 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete Workspace
              </button>
            </div>
          </section>
        )}
      </div>
      {deleteOpen && company && (
        <AnimatedDialog
          title="Delete workspace"
          description={`Permanently delete "${company.name}" and all its agents, goals, and issues.`}
          onClose={() => {
            if (!deletingWorkspace) setDeleteOpen(false);
          }}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void deleteWorkspace();
            }}
            className="space-y-4 p-5"
          >
            <label className="block text-xs text-zinc-400">
              Type <span className="font-semibold text-zinc-200">{company.name}</span> to confirm deletion
              <input
                required
                value={confirmDeleteName}
                onChange={(event) => setConfirmDeleteName(event.target.value)}
                placeholder={company.name}
                className="dialog-input"
              />
            </label>
            {deleteError && <p role="alert" className="text-xs text-red-400">{deleteError}</p>}
            <div className="flex justify-end gap-2 border-t border-zinc-800 pt-4">
              <button
                type="button"
                disabled={deletingWorkspace}
                onClick={() => setDeleteOpen(false)}
                className="rounded-md border border-zinc-700 px-3 py-2 text-xs text-zinc-300 hover:bg-zinc-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={deletingWorkspace || confirmDeleteName.trim() !== company.name.trim()}
                className="rounded-md bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
              >
                {deletingWorkspace ? 'Deleting...' : 'Delete Permanently'}
              </button>
            </div>
          </form>
        </AnimatedDialog>
      )}
      {secretOpen && (
        <AnimatedDialog
          title="Add a secret"
          description="The value is encrypted before it is stored and will only be shown as a masked preview."
          onClose={() => {
            if (!savingSecret) setSecretOpen(false);
          }}
        >
          <form onSubmit={(event) => { event.preventDefault(); void addSecret(); }} className="space-y-4 p-5">
            <div>
              <p className="mb-1.5 text-xs text-zinc-400">Quick-pick AI provider</p>
              <div className="flex flex-wrap gap-1.5">
                {PROVIDER_KEY_PRESETS.map((preset) => (
                  <button
                    key={preset.key}
                    type="button"
                    onClick={() => {
                      setSecretName(preset.key);
                      setAutoNumberSlot(true);
                    }}
                    className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      normalizedSecretInput === preset.key
                        ? 'border-violet-500 bg-violet-600/20 text-violet-200'
                        : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
            <label className="block text-xs text-zinc-400">Secret key name
              <input
                required
                minLength={2}
                maxLength={64}
                pattern="[A-Za-z0-9_]+"
                list="common-vault-keys"
                value={secretName}
                onChange={(event) => setSecretName(event.target.value.toUpperCase())}
                placeholder="GROQ_API_KEY"
                className="dialog-input font-mono"
              />
              <datalist id="common-vault-keys">
                {COMMON_SECRET_KEYS.map((k) => (
                  <option key={k} value={k} />
                ))}
              </datalist>
            </label>
            {keyAlreadyExists && (
              <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-violet-500/30 bg-violet-950/20 px-3 py-2 text-xs text-violet-200">
                <span>
                  Auto-add as backup slot (<code className="font-mono text-cyan-300">{previewAutoKey}</code>) for key pool failover
                </span>
                <input
                  type="checkbox"
                  checked={autoNumberSlot}
                  onChange={(event) => setAutoNumberSlot(event.target.checked)}
                  className="h-4 w-4 shrink-0 accent-violet-600"
                />
              </label>
            )}
            <label className="block text-xs text-zinc-400">Secret value
              <input required type="password" autoComplete="new-password" value={secretValue} onChange={(event) => setSecretValue(event.target.value)} placeholder="Paste API key or token" className="dialog-input" />
            </label>
            <label className="flex cursor-pointer items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2.5 text-xs text-zinc-300">
              <span>Verify key with provider before saving</span>
              <input
                type="checkbox"
                checked={verifyBeforeSave}
                onChange={(event) => setVerifyBeforeSave(event.target.checked)}
                className="h-4 w-4 accent-violet-600"
              />
            </label>
            {secretError && <p role="alert" className="text-xs text-red-400">{secretError}</p>}
            <div className="flex justify-end gap-2 border-t border-zinc-800 pt-4">
              <button type="button" disabled={savingSecret} onClick={() => setSecretOpen(false)} className="rounded-md border border-zinc-700 px-3 py-2 text-xs text-zinc-300 hover:bg-zinc-800">Cancel</button>
              <button type="submit" disabled={savingSecret} className="rounded-md bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50">{savingSecret ? (verifyBeforeSave ? 'Verifying & Saving...' : 'Saving...') : (verifyBeforeSave ? 'Verify & Save' : 'Save Secret')}</button>
            </div>
          </form>
        </AnimatedDialog>
      )}
    </div>
  );
}
