import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { BookOpen, Plus, Save, Trash2 } from 'lucide-react';
import { apiDelete, apiGet, apiPatch, apiPost } from '../lib/api';
import type { Skill } from '../types/models';
import AnimatedDialog from '../components/AnimatedDialog';
import CustomToolsPanel from '../components/CustomToolsPanel';
import { useToast } from '../components/ToastProvider';

const STARTER_SKILL_TEMPLATES = [
  {
    name: 'PR Review & QA Gate SOP',
    category: 'engineering',
    description: 'Verification steps before calling submit_for_review.',
    contentMarkdown: `## Standard Operating Procedure: QA Sign-off\n1. Verify every acceptance criterion with concrete evidence.\n2. Attach deliverable links or markdown summaries via attach_deliverable.\n3. Never skip QA review; always summarize verification scope in submit_for_review.`,
  },
  {
    name: 'Executive Brief Formatting',
    category: 'reporting',
    description: 'Consistent concise summary structure for leadership updates.',
    contentMarkdown: `## Brief Format\n- **Outcome:** One sentence summary of impact\n- **Evidence:** Links or ticket IDs\n- **Risks / Blockers:** Any dependency or budget alerts`,
  },
];

export default function SkillsPage({ companyId }: { companyId: string }) {
  const toast = useToast();
  const [activeTab, setActiveTab] = useState<'skills' | 'tools'>('skills');
  const [skills, setSkills] = useState<Skill[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [draftMarkdown, setDraftMarkdown] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState({
    name: '',
    category: 'general',
    description: '',
    contentMarkdown: '',
  });

  const loadSkills = useCallback(async () => {
    try {
      const res = await apiGet<{ skills: Skill[] }>(
        `/api/companies/${companyId}/skills`,
      );
      const list = res.skills || [];
      setSkills(list);
      if (list.length > 0 && (!selectedId || !list.some((s) => s._id === selectedId))) {
        setSelectedId(list[0]._id);
        setDraftMarkdown(list[0].contentMarkdown);
      } else if (list.length === 0) {
        setSelectedId('');
        setDraftMarkdown('');
      }
    } catch (err) {
      toast.error(
        'Failed to load skills',
        err instanceof Error ? err.message : undefined,
      );
    } finally {
      setLoading(false);
    }
  }, [companyId, selectedId, toast]);

  useEffect(() => {
    setLoading(true);
    void loadSkills();
  }, [companyId]); // eslint-disable-line react-hooks/exhaustive-deps

  const selectedSkill = skills.find((s) => s._id === selectedId) || null;

  const handleSelect = (skill: Skill) => {
    setSelectedId(skill._id);
    setDraftMarkdown(skill.contentMarkdown);
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!form.name.trim() || !form.contentMarkdown.trim()) return;
    setSaving(true);
    try {
      const res = await apiPost<{ skill: Skill }>(
        `/api/companies/${companyId}/skills`,
        form,
      );
      setSkills((prev) => [res.skill, ...prev]);
      setSelectedId(res.skill._id);
      setDraftMarkdown(res.skill.contentMarkdown);
      setCreateOpen(false);
      setForm({ name: '', category: 'general', description: '', contentMarkdown: '' });
      toast.success('Skill created', `${res.skill.name} (v${res.skill.version})`);
    } catch (err) {
      toast.error(
        'Failed to create skill',
        err instanceof Error ? err.message : undefined,
      );
    } finally {
      setSaving(false);
    }
  };

  const handleSaveSelected = async () => {
    if (!selectedSkill) return;
    setSaving(true);
    try {
      const res = await apiPatch<{ skill: Skill }>(
        `/api/skills/${selectedSkill._id}`,
        { contentMarkdown: draftMarkdown },
      );
      setSkills((prev) =>
        prev.map((s) => (s._id === res.skill._id ? res.skill : s)),
      );
      toast.success('Skill updated', `Published v${res.skill.version}`);
    } catch (err) {
      toast.error(
        'Failed to save skill',
        err instanceof Error ? err.message : undefined,
      );
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async (skill: Skill) => {
    try {
      const res = await apiPatch<{ skill: Skill }>(`/api/skills/${skill._id}`, {
        isEnabled: !skill.isEnabled,
      });
      setSkills((prev) =>
        prev.map((s) => (s._id === skill._id ? res.skill : s)),
      );
      toast.info(res.skill.isEnabled ? 'Skill enabled' : 'Skill disabled');
    } catch (err) {
      toast.error(
        'Unable to toggle skill',
        err instanceof Error ? err.message : undefined,
      );
    }
  };

  const handleDelete = async (skillId: string) => {
    try {
      await apiDelete(`/api/skills/${skillId}`);
      const remaining = skills.filter((s) => s._id !== skillId);
      setSkills(remaining);
      if (selectedId === skillId) {
        setSelectedId(remaining[0]?._id || '');
        setDraftMarkdown(remaining[0]?.contentMarkdown || '');
      }
      toast.success('Skill deleted');
    } catch (err) {
      toast.error(
        'Failed to delete skill',
        err instanceof Error ? err.message : undefined,
      );
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-zinc-950 p-6">
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-zinc-100">
            Skills &amp; External Tools
          </h1>
          <p className="mt-1 text-xs text-zinc-500">
            Reusable Markdown SOPs and dynamic external REST / MCP tools attached to AI agents.
          </p>
        </div>
        {activeTab === 'skills' && (
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-violet-500"
          >
            <Plus className="h-3.5 w-3.5" />
            New Skill
          </button>
        )}
      </div>

      <div className="mb-6 flex gap-2 border-b border-zinc-800">
        <button
          type="button"
          onClick={() => setActiveTab('skills')}
          className={`border-b-2 px-3 py-2 text-xs font-medium ${
            activeTab === 'skills'
              ? 'border-violet-500 text-violet-300'
              : 'border-transparent text-zinc-500 hover:text-zinc-300'
          }`}
        >
          Prompt Skills ({skills.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('tools')}
          className={`border-b-2 px-3 py-2 text-xs font-medium ${
            activeTab === 'tools'
              ? 'border-cyan-500 text-cyan-300'
              : 'border-transparent text-zinc-500 hover:text-zinc-300'
          }`}
        >
          External Tools &amp; MCP
        </button>
      </div>

      {activeTab === 'tools' ? (
        <CustomToolsPanel companyId={companyId} />
      ) : loading ? (
        <div className="h-64 animate-pulse rounded-xl bg-zinc-900" />
      ) : skills.length === 0 ? (
        <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-900/40 p-10 text-center">
          <BookOpen className="mx-auto h-8 w-8 text-zinc-600" />
          <p className="mt-3 text-sm font-medium text-zinc-300">
            No workspace skills yet
          </p>
          <p className="mt-1 text-xs text-zinc-500">
            Create reusable SKILL.md playbooks that multiple agents can share across heartbeats.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
          <div className="space-y-2">
            {skills.map((skill) => (
              <button
                key={skill._id}
                type="button"
                onClick={() => handleSelect(skill)}
                className={`w-full rounded-xl border p-3.5 text-left transition-colors ${
                  skill._id === selectedId
                    ? 'border-violet-500 bg-violet-950/20'
                    : 'border-zinc-800 bg-zinc-900 hover:border-zinc-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-sm font-semibold text-zinc-100">
                    {skill.name}
                  </span>
                  <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                    v{skill.version}
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between text-[11px] text-zinc-500">
                  <span>{skill.category}</span>
                  <span className={skill.isEnabled ? 'text-emerald-400' : 'text-zinc-500'}>
                    {skill.isEnabled ? 'Enabled' : 'Disabled'}
                  </span>
                </div>
              </button>
            ))}
          </div>

          {selectedSkill && (
            <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-5 lg:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-base font-semibold text-zinc-100">
                      {selectedSkill.name}
                    </h2>
                    <span className="rounded bg-zinc-800 px-2 py-0.5 font-mono text-[11px] text-violet-300">
                      {selectedSkill.slug} • v{selectedSkill.version}
                    </span>
                  </div>
                  {selectedSkill.description && (
                    <p className="mt-1 text-xs text-zinc-400">
                      {selectedSkill.description}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleToggleEnabled(selectedSkill)}
                    className="rounded-md border border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
                  >
                    {selectedSkill.isEnabled ? 'Disable' : 'Enable'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(selectedSkill._id)}
                    className="rounded-md border border-zinc-700 p-1.5 text-zinc-400 hover:border-red-500/40 hover:text-red-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSaveSelected()}
                    className="inline-flex items-center gap-1.5 rounded-md bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {saving ? 'Publishing…' : 'Publish Update'}
                  </button>
                </div>
              </div>

              <label className="mt-4 block text-xs text-zinc-400">
                SKILL.md Instructions (edits auto-bump version)
                <textarea
                  rows={14}
                  value={draftMarkdown}
                  onChange={(e) => setDraftMarkdown(e.target.value)}
                  className="mt-2 w-full rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-xs leading-6 text-zinc-200 focus:border-violet-500 focus:outline-none"
                />
              </label>
            </div>
          )}
        </div>
      )}

      {createOpen && (
        <AnimatedDialog
          title="Create Reusable Skill"
          description="Define a Markdown SOP once and attach it to any number of AI agents."
          onClose={() => setCreateOpen(false)}
        >
          <form onSubmit={handleCreate} className="space-y-4 p-5">
            <div className="flex flex-wrap gap-2">
              {STARTER_SKILL_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.name}
                  type="button"
                  onClick={() => setForm(tpl)}
                  className="rounded-full border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-300 hover:border-violet-500"
                >
                  Use template: {tpl.name}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-3 gap-3">
              <label className="col-span-2 text-xs text-zinc-400">
                Skill Name *
                <input
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="e.g. Security Review Playbook"
                  className="dialog-input"
                  autoFocus
                />
              </label>
              <label className="text-xs text-zinc-400">
                Category
                <input
                  value={form.category}
                  onChange={(e) => setForm({ ...form, category: e.target.value })}
                  className="dialog-input"
                />
              </label>
            </div>
            <label className="block text-xs text-zinc-400">
              Short Description
              <input
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                className="dialog-input"
              />
            </label>
            <label className="block text-xs text-zinc-400">
              SKILL.md Content *
              <textarea
                required
                rows={7}
                value={form.contentMarkdown}
                onChange={(e) =>
                  setForm({ ...form, contentMarkdown: e.target.value })
                }
                placeholder="## Steps..."
                className="dialog-input font-mono"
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
                disabled={saving || !form.name.trim() || !form.contentMarkdown.trim()}
                className="rounded-md bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
              >
                {saving ? 'Creating…' : 'Create Skill'}
              </button>
            </div>
          </form>
        </AnimatedDialog>
      )}
    </div>
  );
}
