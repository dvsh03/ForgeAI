import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ExternalLink,
  FolderGit2,
  GitBranch,
  Plus,
  Target,
  Trash2,
  User,
} from 'lucide-react';
import { apiDelete, apiGet, apiPatch, apiPost } from '../lib/api';
import type { Agent, Goal, Project } from '../types/models';
import AnimatedDialog from '../components/AnimatedDialog';
import { useToast } from '../components/ToastProvider';

export default function ProjectsPage({ companyId }: { companyId: string }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [projects, setProjects] = useState<Project[]>([]);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    name: '',
    description: '',
    repoUrl: '',
    defaultBranch: 'main',
    goalId: '',
    leadAgentId: '',
  });

  const loadProjects = useCallback(async () => {
    try {
      const [projRes, goalsRes, agentsRes] = await Promise.all([
        apiGet<{ projects: Project[] }>(`/api/companies/${companyId}/projects`),
        apiGet<Goal[]>(`/api/companies/${companyId}/goals`).catch(() => []),
        apiGet<{ agents: Agent[] }>(`/api/companies/${companyId}/agents`).catch(
          () => ({ agents: [] }),
        ),
      ]);
      setProjects(projRes.projects || []);
      setGoals(Array.isArray(goalsRes) ? goalsRes : []);
      setAgents(agentsRes.agents || []);
    } catch (err) {
      toast.error(
        'Failed to load projects',
        err instanceof Error ? err.message : undefined,
      );
    } finally {
      setLoading(false);
    }
  }, [companyId, toast]);

  useEffect(() => {
    setLoading(true);
    void loadProjects();
  }, [loadProjects]);

  const isSafeHttpUrl = (raw?: string): boolean => {
    if (!raw) return false;
    try {
      const parsed = new URL(raw.trim());
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) return;
    if (form.repoUrl.trim() && !isSafeHttpUrl(form.repoUrl)) {
      toast.error('Invalid repository URL', 'Only http:// and https:// URLs are permitted.');
      return;
    }
    setSaving(true);
    try {
      await apiPost(`/api/companies/${companyId}/projects`, {
        name: form.name.trim(),
        description: form.description.trim(),
        repoUrl: form.repoUrl.trim(),
        defaultBranch: form.defaultBranch.trim() || 'main',
        goalId: form.goalId || null,
        leadAgentId: form.leadAgentId || null,
      });
      setCreateOpen(false);
      setForm({
        name: '',
        description: '',
        repoUrl: '',
        defaultBranch: 'main',
        goalId: '',
        leadAgentId: '',
      });
      toast.success('Project created');
      void queryClient.invalidateQueries({ queryKey: ['projects', companyId] });
      await loadProjects();
    } catch (err) {
      toast.error(
        'Failed to create project',
        err instanceof Error ? err.message : undefined,
      );
    } finally {
      setSaving(false);
    }
  };

  const updateStatus = async (projectId: string, status: Project['status']) => {
    try {
      await apiPatch(`/api/projects/${projectId}`, { status });
      setProjects((prev) =>
        prev.map((p) => (p._id === projectId ? { ...p, status } : p)),
      );
      toast.success('Project status updated');
      void queryClient.invalidateQueries({ queryKey: ['projects', companyId] });
    } catch (err) {
      toast.error(
        'Unable to update project',
        err instanceof Error ? err.message : undefined,
      );
    }
  };

  const deleteProject = async (projectId: string) => {
    try {
      await apiDelete(`/api/projects/${projectId}`);
      setProjects((prev) => prev.filter((p) => p._id !== projectId));
      toast.success('Project deleted');
      void queryClient.invalidateQueries({ queryKey: ['projects', companyId] });
    } catch (err) {
      toast.error(
        'Unable to delete project',
        err instanceof Error ? err.message : undefined,
      );
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-zinc-950 p-6">
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-zinc-100">Projects</h1>
          <p className="mt-1 text-xs text-zinc-500">
            Group deliverables and tickets under repositories and initiatives linked to company goals.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-violet-500"
        >
          <Plus className="h-3.5 w-3.5" />
          New Project
        </button>
      </div>

      {loading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {[0, 1].map((idx) => (
            <div key={idx} className="h-36 animate-pulse rounded-xl bg-zinc-900" />
          ))}
        </div>
      ) : projects.length === 0 ? (
        <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-900/40 p-10 text-center">
          <FolderGit2 className="mx-auto h-8 w-8 text-zinc-600" />
          <p className="mt-3 text-sm font-medium text-zinc-300">No projects yet</p>
          <p className="mt-1 text-xs text-zinc-500">
            Create a project to connect code repositories and track issue completion.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {projects.map((project) => {
            const goal = goals.find((g) => g._id === project.goalId);
            const lead = agents.find((a) => a._id === project.leadAgentId);
            const total = project.totalIssues ?? 0;
            const done = project.doneIssues ?? 0;
            const pct = total > 0 ? Math.round((done / total) * 100) : 0;

            return (
              <div
                key={project._id}
                className="flex flex-col justify-between rounded-xl border border-zinc-800 bg-zinc-900 p-5"
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <FolderGit2 className="h-4 w-4 text-blue-400" />
                        <h3 className="text-sm font-semibold text-zinc-100">
                          {project.name}
                        </h3>
                      </div>
                      {project.description && (
                        <p className="mt-1.5 text-xs text-zinc-400">
                          {project.description}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      <select
                        value={project.status}
                        onChange={(e) =>
                          void updateStatus(
                            project._id,
                            e.target.value as Project['status'],
                          )
                        }
                        className="rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 text-xs text-zinc-200"
                      >
                        <option value="planned">Planned</option>
                        <option value="in_progress">In Progress</option>
                        <option value="paused">Paused</option>
                        <option value="completed">Completed</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => void deleteProject(project._id)}
                        className="rounded p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-red-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap gap-2 text-[11px]">
                    {goal && (
                      <span className="inline-flex items-center gap-1 rounded bg-zinc-800 px-2 py-0.5 text-zinc-300">
                        <Target className="h-3 w-3 text-violet-400" />
                        {goal.title}
                      </span>
                    )}
                    {lead && (
                      <span className="inline-flex items-center gap-1 rounded bg-zinc-800 px-2 py-0.5 text-zinc-300">
                        <User className="h-3 w-3 text-emerald-400" />
                        Lead: {lead.name}
                      </span>
                    )}
                    {project.repoUrl && isSafeHttpUrl(project.repoUrl) ? (
                      <a
                        href={project.repoUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded bg-zinc-800 px-2 py-0.5 text-blue-300 hover:bg-zinc-700"
                      >
                        <GitBranch className="h-3 w-3" />
                        {project.defaultBranch || 'main'}
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    ) : project.repoUrl ? (
                      <span className="inline-flex items-center gap-1 rounded bg-zinc-800 px-2 py-0.5 text-zinc-400">
                        <GitBranch className="h-3 w-3" />
                        {project.defaultBranch || 'main'}
                      </span>
                    ) : null}
                  </div>
                </div>

                <div className="mt-4">
                  <div className="flex justify-between text-[11px] text-zinc-400">
                    <span>Ticket Completion</span>
                    <span>
                      {done}/{total} done ({pct}%)
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                    <div
                      className="h-full bg-blue-500 transition-all"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {createOpen && (
        <AnimatedDialog
          title="Create Project"
          description="Organize issues under a codebase or workstream linked to a strategic goal."
          onClose={() => setCreateOpen(false)}
        >
          <form onSubmit={handleCreate} className="space-y-4 p-5">
            <label className="block text-xs text-zinc-400">
              Project Name *
              <input
                required
                maxLength={140}
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="e.g. Core Billing API"
                className="dialog-input"
                autoFocus
              />
            </label>
            <label className="block text-xs text-zinc-400">
              Description
              <textarea
                rows={2}
                maxLength={2000}
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                className="dialog-input"
              />
            </label>
            <div className="grid grid-cols-3 gap-3">
              <label className="col-span-2 text-xs text-zinc-400">
                Git Repository URL
                <input
                  type="url"
                  value={form.repoUrl}
                  onChange={(e) => setForm({ ...form, repoUrl: e.target.value })}
                  placeholder="https://github.com/org/repo"
                  className="dialog-input"
                />
              </label>
              <label className="text-xs text-zinc-400">
                Default Branch
                <input
                  value={form.defaultBranch}
                  onChange={(e) => setForm({ ...form, defaultBranch: e.target.value })}
                  className="dialog-input"
                />
              </label>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-xs text-zinc-400">
                Aligned Goal
                <select
                  value={form.goalId}
                  onChange={(e) => setForm({ ...form, goalId: e.target.value })}
                  className="dialog-input"
                >
                  <option value="">None</option>
                  {goals.map((g) => (
                    <option key={g._id} value={g._id}>
                      {g.title}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs text-zinc-400">
                Lead Agent
                <select
                  value={form.leadAgentId}
                  onChange={(e) => setForm({ ...form, leadAgentId: e.target.value })}
                  className="dialog-input"
                >
                  <option value="">Unassigned</option>
                  {agents.map((a) => (
                    <option key={a._id} value={a._id}>
                      {a.name} ({a.role})
                    </option>
                  ))}
                </select>
              </label>
            </div>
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
                disabled={saving || !form.name.trim()}
                className="rounded-md bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
              >
                {saving ? 'Creating…' : 'Create Project'}
              </button>
            </div>
          </form>
        </AnimatedDialog>
      )}
    </div>
  );
}
