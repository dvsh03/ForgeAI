import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  DollarSign,
  GitBranch,
  KeyRound,
  LayoutDashboard,
  Loader2,
  Settings,
  Sparkles,
  CheckSquare,
} from 'lucide-react';
import AnimatedDialog from './AnimatedDialog';
import { useToast } from './ToastProvider';
import { apiGet, apiPost } from '../lib/api';
import type { Agent } from '../types/models';
import type { AppRoute } from './Layout';

interface DemoGuideModalProps {
  companyId: string;
  onClose: () => void;
  onNavigate: (route: AppRoute) => void;
}

interface GuideStep {
  number: number;
  title: string;
  subtitle: string;
  explanation: string;
  whatToDo: string[];
  route: AppRoute;
  ctaLabel: string;
  icon: typeof KeyRound;
  secondaryRoute?: AppRoute;
  secondaryLabel?: string;
}

const GUIDE_STEPS: GuideStep[] = [
  {
    number: 1,
    title: 'Add an AI API Key',
    subtitle: 'Required before agents can run tasks',
    explanation:
      'Your demo team includes 3 Groq agents (CEO, CTO, Senior Engineer) and 1 Gemini agent (Growth Marketer). Keys are encrypted with AES-256-GCM inside your workspace Vault.',
    whatToDo: [
      'Open Settings and click "Add Secret".',
      'Add GROQ_API_KEY (or GEMINI_API_KEY for Sarah Connor).',
      'Keys are never displayed in plaintext after saving.',
    ],
    route: 'settings',
    ctaLabel: 'Open Settings & Vault',
    icon: KeyRound,
  },
  {
    number: 2,
    title: 'Meet Your 4-Agent Team',
    subtitle: 'Inspect hierarchy, edit prompts, or trigger a Run',
    explanation:
      'The demo seeds Elena Vance (CEO) -> Marcus Brody (CTO) -> Kaelen Voss (Senior Engineer), plus Sarah Connor (Growth Marketer) under the CEO.',
    whatToDo: [
      'Open Org Chart to see the reporting tree and monthly budgets.',
      'Click any agent card edit icon to adjust instructions or model.',
      'Click Run on an agent card to trigger a live heartbeat.',
    ],
    route: 'org-chart',
    ctaLabel: 'Open Org Chart',
    icon: GitBranch,
  },
  {
    number: 3,
    title: 'Explore Goals & Starter Tickets',
    subtitle: '3 sample tickets linked to 2 company goals',
    explanation:
      'Starter tickets have acceptance checklists and are pre-assigned to CTO, Senior Engineer, and Growth Marketer. Re-assigning or editing tickets automatically wakes the assigned agent.',
    whatToDo: [
      'Open Issues Board to see the 5 Kanban columns (Backlog -> Done).',
      'Click any ticket to inspect checklists, comments, and deliverables.',
      'Drag a ticket or click Logs when a run is active.',
    ],
    route: 'issues',
    ctaLabel: 'Open Issues Board',
    icon: CheckSquare,
  },
  {
    number: 4,
    title: 'Watch Live Logs, Costs & QA Review',
    subtitle: 'Observe AI execution and approve finished work',
    explanation:
      'When an agent finishes a ticket, it moves to In Review and waits for your human approval. Every LLM token is tracked in microcents.',
    whatToDo: [
      'Open Dashboard -> Recent Heartbeat Runs -> click Watch Console.',
      'Review deliverables in Issues Board -> Approve & Mark Done.',
      'Track exact per-run receipts and budget caps in Costs.',
    ],
    route: 'dashboard',
    ctaLabel: 'Open Dashboard',
    icon: LayoutDashboard,
    secondaryRoute: 'costs',
    secondaryLabel: 'Open Costs',
  },
];

export default function DemoGuideModal({
  companyId,
  onClose,
  onNavigate,
}: DemoGuideModalProps) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [stepIndex, setStepIndex] = useState(0);
  const [checking, setChecking] = useState(true);
  const [alreadySeeded, setAlreadySeeded] = useState(false);
  const [hasApiKey, setHasApiKey] = useState(false);
  const [seeding, setSeeding] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setChecking(true);
    Promise.all([
      apiGet<{ agents: Agent[] }>(`/api/companies/${companyId}/agents`).catch(() => ({
        agents: [],
      })),
      apiGet<{ secrets: Array<{ key: string }> }>(
        `/api/companies/${companyId}/secrets`,
      ).catch(() => ({ secrets: [] })),
    ])
      .then(([agentRes, secretRes]) => {
        if (cancelled) return;
        const seeded = (agentRes.agents || []).some((a) =>
          a.name.includes('Elena Vance (CEO)'),
        );
        const keyConfigured = (secretRes.secrets || []).some(
          (s) => s.key === 'GROQ_API_KEY' || s.key === 'GEMINI_API_KEY',
        );
        setAlreadySeeded(seeded);
        setHasApiKey(keyConfigured);
        if (keyConfigured && seeded) {
          setStepIndex(1);
        }
      })
      .finally(() => {
        if (!cancelled) setChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, [companyId]);

  const handleSeedDemo = async () => {
    setSeeding(true);
    try {
      await apiPost(`/api/companies/${companyId}/seed-demo`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['issues'] }),
        queryClient.invalidateQueries({ queryKey: ['agents'] }),
        queryClient.invalidateQueries({ queryKey: ['goals'] }),
      ]);
      window.dispatchEvent(new CustomEvent('company:seeded'));
      setAlreadySeeded(true);
      toast.success(
        'Sample Demo Team Loaded',
        'Created 4 AI agents, 2 goals, and 3 starter tickets.',
      );
    } catch (err) {
      toast.error(
        'Failed to load demo data',
        err instanceof Error ? err.message : undefined,
      );
    } finally {
      setSeeding(false);
    }
  };

  const currentStep = GUIDE_STEPS[stepIndex];
  const StepIcon = currentStep.icon;

  return (
    <AnimatedDialog
      title="Interactive Demo & Step-by-Step Guide"
      description="Load a sample AI startup team and follow each step to see how ForgeAI works."
      onClose={onClose}
    >
      <div className="space-y-4 p-5">
        {/* Step 0: Sample Data Status & 1-Click Seed */}
        <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs font-semibold text-zinc-200">
                Sample Startup Data
              </p>
              <p className="mt-0.5 text-[11px] text-zinc-400">
                {checking
                  ? 'Checking workspace status...'
                  : alreadySeeded
                    ? '4 agents, 2 goals, and 3 starter tickets are loaded in this workspace.'
                    : 'Optional: load 4 sample agents, 2 goals, and 3 starter tickets to explore.'}
              </p>
            </div>
            {alreadySeeded ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-700/50 bg-emerald-950/50 px-2.5 py-1 text-[11px] font-medium text-emerald-300">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Demo Loaded
              </span>
            ) : (
              <button
                type="button"
                disabled={checking || seeding}
                onClick={() => void handleSeedDemo()}
                className="inline-flex items-center gap-1.5 rounded-md bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-violet-500 disabled:opacity-50"
              >
                {seeding ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                {seeding ? 'Loading...' : 'Load Sample Team'}
              </button>
            )}
          </div>
        </div>

        {/* Stepper Pills */}
        <div className="grid grid-cols-4 gap-1.5">
          {GUIDE_STEPS.map((step, idx) => {
            const active = idx === stepIndex;
            const completed = idx === 0 && hasApiKey;
            return (
              <button
                key={step.number}
                type="button"
                onClick={() => setStepIndex(idx)}
                className={`rounded-md border px-2 py-1.5 text-left text-[11px] transition-colors ${
                  active
                    ? 'border-violet-500 bg-violet-600/20 text-violet-200'
                    : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                }`}
              >
                <span className="block font-mono text-[10px] text-zinc-500">
                  Step {step.number}
                  {completed ? ' ✓' : ''}
                </span>
                <span className="block truncate font-medium">
                  {step.title.split(' ')[0]} {step.title.split(' ')[1]}
                </span>
              </button>
            );
          })}
        </div>

        {/* Active Step Card */}
        <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4">
          <div className="flex items-start gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-violet-500/30 bg-violet-600/15 text-violet-300">
              <StepIcon className="h-4 w-4" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-zinc-100">
                Step {currentStep.number}: {currentStep.title}
              </p>
              <p className="text-[11px] text-zinc-400">{currentStep.subtitle}</p>
            </div>
          </div>

          <p className="mt-3 text-xs leading-relaxed text-zinc-300">
            {currentStep.explanation}
          </p>

          <ul className="mt-3 space-y-1.5">
            {currentStep.whatToDo.map((item) => (
              <li
                key={item}
                className="flex items-start gap-2 text-xs text-zinc-400"
              >
                <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-violet-400" />
                <span>{item}</span>
              </li>
            ))}
          </ul>

          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                onNavigate(currentStep.route);
                onClose();
              }}
              className="inline-flex items-center gap-1.5 rounded-md bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-500"
            >
              {currentStep.route === 'settings' && (
                <Settings className="h-3.5 w-3.5" />
              )}
              {currentStep.ctaLabel}
              <ArrowRight className="h-3.5 w-3.5" />
            </button>

            {currentStep.secondaryRoute && currentStep.secondaryLabel && (
              <button
                type="button"
                onClick={() => {
                  onNavigate(currentStep.secondaryRoute!);
                  onClose();
                }}
                className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
              >
                <DollarSign className="h-3.5 w-3.5 text-emerald-400" />
                {currentStep.secondaryLabel}
              </button>
            )}
          </div>
        </div>

        {/* Step Navigation Footer */}
        <div className="flex items-center justify-between border-t border-zinc-800 pt-3">
          <button
            type="button"
            disabled={stepIndex === 0}
            onClick={() => setStepIndex((prev) => Math.max(0, prev - 1))}
            className="inline-flex items-center gap-1 rounded-md border border-zinc-800 px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            Previous
          </button>
          <span className="text-[11px] text-zinc-500">
            {stepIndex + 1} of {GUIDE_STEPS.length}
          </span>
          {stepIndex < GUIDE_STEPS.length - 1 ? (
            <button
              type="button"
              onClick={() =>
                setStepIndex((prev) => Math.min(GUIDE_STEPS.length - 1, prev + 1))
              }
              className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
            >
              Next Step
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
            >
              Done
            </button>
          )}
        </div>
      </div>
    </AnimatedDialog>
  );
}
