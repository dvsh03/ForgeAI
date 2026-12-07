import { useState, type FormEvent } from 'react';
import { Building2, Loader2, Plus, ShieldCheck, Sparkles } from 'lucide-react';
import { apiPost } from '../lib/api';
import type { Company } from '../types/models';
import { useToast } from './ToastProvider';

interface WorkspaceOnboardingProps {
  userName: string;
  onWorkspaceCreated: (company: Company, seededDemo: boolean) => void;
}

function suggestPrefix(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9\s]/g, '').trim();
  if (!cleaned) return 'PAP';
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return words
      .map((w) => w.charAt(0))
      .join('')
      .slice(0, 5)
      .toUpperCase()
      .padEnd(2, 'X');
  }
  return cleaned.slice(0, 4).toUpperCase().padEnd(2, 'X');
}

export default function WorkspaceOnboarding({
  userName,
  onWorkspaceCreated,
}: WorkspaceOnboardingProps) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [prefix, setPrefix] = useState('PAP');
  const [prefixEdited, setPrefixEdited] = useState(false);
  const [description, setDescription] = useState('');
  const [budgetMonthlyCents, setBudgetMonthlyCents] = useState(500);
  const [requireHireApproval, setRequireHireApproval] = useState(true);
  const [submittingMode, setSubmittingMode] = useState<'blank' | 'demo' | null>(null);
  const [error, setError] = useState('');

  const handleNameChange = (value: string) => {
    setName(value);
    if (!prefixEdited) {
      setPrefix(suggestPrefix(value));
    }
  };

  const createWorkspace = async (seedDemo: boolean) => {
    const trimmedName = name.trim();
    const normalizedPrefix = prefix.trim().toUpperCase();
    if (!trimmedName) {
      setError('Please enter a workspace name.');
      return;
    }
    if (!/^[A-Z0-9]{2,6}$/.test(normalizedPrefix)) {
      setError('Ticket prefix must be 2-6 uppercase letters or numbers (e.g. ACME).');
      return;
    }

    setError('');
    setSubmittingMode(seedDemo ? 'demo' : 'blank');

    try {
      const parsedBudget = Number(budgetMonthlyCents);
      const res = await apiPost<Company | { company: Company }>('/api/companies', {
        name: trimmedName,
        description: description.trim(),
        issuePrefix: normalizedPrefix,
        budgetMonthlyCents: Number.isFinite(parsedBudget) && parsedBudget >= 0 ? parsedBudget : 500,
        requireHireApproval,
      });
      const created = 'company' in res ? res.company : res;

      let seededOk = false;
      if (seedDemo) {
        try {
          await apiPost(`/api/companies/${created._id}/seed-demo`);
          seededOk = true;
          toast.success(
            `Workspace "${created.name}" created with Demo AI Team`,
            'Loaded 4 isolated AI agents, 2 goals, and 3 starter tickets.',
          );
        } catch (seedErr) {
          toast.warning(
            `Workspace "${created.name}" created, but demo seeding failed`,
            seedErr instanceof Error ? seedErr.message : 'You can load demo data later from Settings.',
          );
        }
      } else {
        toast.success(
          `Blank workspace "${created.name}" created`,
          `Prefix ${created.issuePrefix} — strictly isolated to your account.`,
        );
      }

      onWorkspaceCreated(created, seededOk);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create workspace.');
    } finally {
      setSubmittingMode(null);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void createWorkspace(false);
  };

  return (
    <div className="flex h-full w-full items-center justify-center overflow-y-auto bg-zinc-950 p-6">
      <div className="w-full max-w-lg rounded-2xl border border-zinc-800 bg-zinc-900/80 p-7 shadow-2xl">
        <div className="mb-6 flex items-start gap-3.5">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-violet-500/30 bg-violet-600/20 text-violet-400">
            <Building2 className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-zinc-100">
              Welcome to ForgeAI, {userName}
            </h1>
            <p className="mt-1 text-xs leading-relaxed text-zinc-400">
              Create your own private company workspace to get started. Every workspace has strictly isolated agents, tickets, secrets vault, and audit logs.
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-3 gap-3">
            <label className="col-span-2 text-xs text-zinc-400">
              Company / Workspace name
              <input
                required
                maxLength={100}
                value={name}
                onChange={(e) => handleNameChange(e.target.value)}
                placeholder="e.g. Acme AI Labs"
                className="dialog-input"
                autoFocus
              />
            </label>
            <label className="text-xs text-zinc-400">
              Ticket prefix
              <input
                required
                minLength={2}
                maxLength={6}
                pattern="[A-Za-z0-9]{2,6}"
                value={prefix}
                onChange={(e) => {
                  setPrefixEdited(true);
                  setPrefix(e.target.value.toUpperCase());
                }}
                placeholder="ACME"
                className="dialog-input font-mono uppercase"
              />
            </label>
          </div>

          <label className="block text-xs text-zinc-400">
            Mission / Description (optional)
            <input
              maxLength={500}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What is this autonomous AI team building?"
              className="dialog-input"
            />
          </label>

          <label className="block text-xs text-zinc-400">
            Monthly budget cap (USD cents)
            <input
              type="number"
              min="0"
              required
              value={budgetMonthlyCents}
              onChange={(e) => setBudgetMonthlyCents(Number(e.target.value))}
              className="dialog-input"
            />
          </label>

          <label className="flex items-center justify-between rounded-lg border border-zinc-800 px-3 py-2.5 text-xs text-zinc-300">
            Require human approval for new agent hires
            <input
              type="checkbox"
              checked={requireHireApproval}
              onChange={(e) => setRequireHireApproval(e.target.checked)}
              className="h-4 w-4 accent-violet-600"
            />
          </label>

          {error && (
            <p role="alert" className="rounded-lg border border-red-500/30 bg-red-950/30 px-3 py-2 text-xs text-red-300">
              {error}
            </p>
          )}

          <div className="flex flex-col gap-2.5 pt-2 sm:flex-row">
            <button
              type="submit"
              disabled={submittingMode !== null || !name.trim()}
              className="flex flex-1 items-center justify-center gap-2 rounded-lg bg-violet-600 px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-violet-500 disabled:opacity-50"
            >
              {submittingMode === 'blank' ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Plus className="h-4 w-4" />
              )}
              {submittingMode === 'blank' ? 'Creating…' : 'Create Blank Workspace'}
            </button>

            <button
              type="button"
              disabled={submittingMode !== null || !name.trim()}
              onClick={() => void createWorkspace(true)}
              className="flex flex-1 items-center justify-center gap-2 rounded-lg border border-violet-500/40 bg-violet-950/40 px-4 py-2.5 text-xs font-semibold text-violet-200 transition-colors hover:bg-violet-900/50 disabled:opacity-50"
            >
              {submittingMode === 'demo' ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4 text-violet-400" />
              )}
              {submittingMode === 'demo' ? 'Setting up…' : 'Create & Load Demo Team'}
            </button>
          </div>

          <div className="flex items-center justify-center gap-1.5 pt-2 text-[11px] text-zinc-500">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
            <span>Strictly isolated multi-tenant workspace — no shared external data</span>
          </div>
        </form>
      </div>
    </div>
  );
}
