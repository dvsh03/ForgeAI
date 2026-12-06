// ─────────────────────────────────────────────────────────────
// ForgeAI MERN — Shared TypeScript Types
// Strictly aligned with Document 5 (Backend Database Schema),
// Document 2 (TRD), and Mongoose models in server/src/models/
// ─────────────────────────────────────────────────────────────

// ── Enums ──────────────────────────────────────────────────

export type IssueStatus =
  | 'backlog'
  | 'todo'
  | 'in_progress'
  | 'in_review'
  | 'done'
  | 'blocked'
  | 'cancelled';

export type IssuePriority = 'low' | 'medium' | 'high' | 'urgent';

export type AgentRole =
  | 'ceo'
  | 'cto'
  | 'engineer'
  | 'researcher'
  | 'marketer'
  | 'qa'
  | 'general';

export type AgentStatus =
  | 'idle'
  | 'running'
  | 'paused'
  | 'budget_stopped'
  | 'error'
  | 'terminated';

export type AgentAdapterType =
  | 'groq_llm'
  | 'gemini_llm'
  | 'openai_compatible'
  | 'anthropic_llm'
  | 'http_webhook';

export type ApprovalStatus = 'pending' | 'approved' | 'rejected';

export type ApprovalType = 'hire_agent' | 'strategy_plan' | 'budget_override';

export type HeartbeatRunStatus =
  | 'running'
  | 'completed'
  | 'succeeded'
  | 'failed'
  | 'budget_stopped'
  | 'stalled';

export type WakeupTrigger =
  | 'manual'
  | 'assignment'
  | 'mention'
  | 'cron'
  | 'schedule'
  | 'approval_resolved'
  | 'dependency_resolved';

export type DeliverableKind = 'url' | 'link' | 'markdown' | 'file';

export type AuthorType = 'user' | 'agent' | 'system';

// ── Sub-document Interfaces ────────────────────────────────

/** Single acceptance criterion on an Issue (matches server/src/models/Issue.js) */
export interface AcceptanceCriterion {
  id?: string;
  _id?: string;
  text: string;
  completed: boolean;
  /** Optional alias for convenience */
  met?: boolean;
}

/** Deliverable attachment on an Issue (supports Mongoose & legacy field aliases) */
export interface Deliverable {
  _id?: string;
  type?: 'url' | 'markdown' | 'file';
  kind?: DeliverableKind;
  title?: string;
  label?: string;
  contentOrUrl?: string;
  url?: string;
  mimeType?: string;
  byteSize?: number;
  addedAt?: string;
}

// ── Core Models ────────────────────────────────────────────

export interface User {
  _id: string;
  id?: string;
  name: string;
  email: string;
  createdAt?: string;
  updatedAt?: string;
}

export type CompanyRole = 'owner' | 'admin' | 'member' | 'viewer';

export interface CompanyMember {
  userId: string;
  name: string;
  email: string;
  role: CompanyRole;
  isOwner?: boolean;
}

export interface Company {
  _id: string;
  name: string;
  description?: string;
  issuePrefix: string;         // e.g. "FORGE", "PAP"
  issueCounter: number;        // atomic $inc counter
  budgetMonthlyCents: number;  // $5.00 default (500)
  spentMonthlyMicrocents: number;
  requireHireApproval: boolean;
  ownerUserId: string;
  currentUserRole?: CompanyRole;
  createdAt: string;
  updatedAt: string;
}

export interface Agent {
  _id: string;
  companyId: string;
  name: string;
  role: AgentRole | string;
  title?: string;
  reportsTo?: string | null;    // parent agent _id
  skillIds?: string[];
  customToolIds?: string[];
  enableBuiltinWebTools?: boolean;
  instructionsMarkdown: string;
  adapterType: AgentAdapterType;
  adapterConfig: {
    model?: string;
    baseUrl?: string;
    webhookUrl?: string;
    secretKeyName?: string;
    heartbeatCron?: string;
    autoHeartbeatEnabled?: boolean;
  };
  status: AgentStatus;
  budgetMonthlyCents: number;
  spentMonthlyMicrocents: number;
  lastHeartbeatAt?: string | null;
  avatarUrl?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Goal {
  _id: string;
  companyId: string;
  parentGoalId?: string | null;
  title: string;
  description?: string;
  status: 'active' | 'completed' | 'paused' | 'archived';
  targetDate?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Project {
  _id: string;
  companyId: string;
  goalId?: string | null;
  leadAgentId?: string | null;
  name: string;
  description?: string;
  repoUrl?: string;
  defaultBranch?: string;
  status: 'planned' | 'in_progress' | 'completed' | 'paused';
  totalIssues?: number;
  doneIssues?: number;
  createdAt: string;
  updatedAt: string;
}

export interface Skill {
  _id: string;
  companyId: string;
  name: string;
  slug: string;
  category: string;
  description?: string;
  contentMarkdown: string;
  version: number;
  isEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CustomTool {
  _id: string;
  companyId: string;
  name: string;
  displayName?: string;
  description: string;
  kind: 'http_json' | 'mcp_server';
  endpointUrl: string;
  httpMethod?: 'GET' | 'POST' | 'PUT' | 'PATCH';
  mcpToolName?: string;
  parametersSchema?: Record<string, unknown>;
  authHeaderName?: string;
  authPrefix?: string;
  secretKeyName?: string;
  isEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Routine {
  _id: string;
  companyId: string;
  agentId: string;
  agentName?: string;
  agentRole?: string;
  agentStatus?: AgentStatus;
  projectId?: string | null;
  goalId?: string | null;
  name: string;
  description?: string;
  cronExpression: string;
  promptTemplate: string;
  priority: IssuePriority;
  enabled: boolean;
  lastRunAt?: string | null;
  lastIssueId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AgentScheduleSummary {
  agentId: string;
  name: string;
  role: string;
  heartbeatCron: string;
  autoHeartbeatEnabled: boolean;
  lastScheduledAt?: string | null;
  status: AgentStatus;
}

export interface CostEventItem {
  _id: string;
  companyId: string;
  agentId: string;
  agentName?: string;
  agentRole?: string;
  runId?: string;
  adapter: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costMicrocents: number;
  createdAt: string;
}

export interface AgentCostSummary {
  agentId: string;
  name: string;
  role: string;
  budgetMonthlyCents: number;
  spentMonthlyMicrocents: number;
  status: AgentStatus;
}

export interface CostsResponse {
  companyId: string;
  budgetMonthlyCents: number;
  spentMonthlyMicrocents: number;
  events: CostEventItem[];
  byAgent: AgentCostSummary[];
}

export interface InboxItem {
  id: string;
  kind: 'budget_incident' | 'approval' | 'qa_review' | 'failed_run' | 'blocked_issue';
  severity: 'critical' | 'warning' | 'info';
  title: string;
  subtitle: string;
  entityId: string;
  createdAt: string;
  meta: Record<string, unknown>;
}

export interface InboxResponse {
  items: InboxItem[];
  summary: {
    total: number;
    approvals: number;
    budgetIncidents: number;
    qaReviews: number;
    failedRuns: number;
    blockedIssues: number;
  };
}

export interface AgentApiKeyItem {
  _id: string;
  companyId: string;
  agentId: string;
  label: string;
  maskedPreview: string;
  scopes: string[];
  lastUsedAt?: string | null;
  revokedAt?: string | null;
  createdAt: string;
}

export interface Issue {
  _id: string;
  companyId: string;
  identifier?: string;          // e.g. "FORGE-1"
  issueKey?: string;            // Mongoose field in server/src/models/Issue.js
  issueNumber?: number;
  title: string;
  description?: string;
  status: IssueStatus;
  priority: IssuePriority;
  goalId?: string | null;
  goal?: Goal | null;
  projectId?: string | null;
  parentIssueId?: string | null;
  blockedBy?: string[];
  assigneeAgentId?: string | null;
  assignee?: Agent | null;
  acceptanceCriteria: AcceptanceCriterion[];
  deliverables: Deliverable[];
  lastHydratedCommentCount: number;
  lockedByRunId?: string | null;
  lockExpiresAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface IssueComment {
  _id: string;
  companyId: string;
  issueId: string;
  authorType: AuthorType;
  authorId?: string;
  authorUserId?: string | null;
  authorAgentId?: string | null;
  authorName?: string;
  body?: string;
  content?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface RunLogEntry {
  ts: string;
  level:
    | 'INFO'
    | 'WARN'
    | 'SYSTEM'
    | 'THOUGHT'
    | 'LLM_THOUGHT'
    | 'TOOL'
    | 'TOOL_CALL'
    | 'BUDGET'
    | 'ERROR'
    | 'SUCCESS'
    | string;
  message: string;
}

export interface HeartbeatRun {
  _id: string;
  companyId: string;
  agentId: string | { _id?: string; name: string; role: string; title?: string };
  agent?: Agent | null;
  issueId?: string | Issue | null;
  targetIssueId?: string | Issue | null;
  issue?: Issue | null;
  triggerType: WakeupTrigger | string;
  status: HeartbeatRunStatus;
  logs: RunLogEntry[];
  inputTokens: number;
  outputTokens: number;
  costMicrocents: number;
  startedAt: string;
  endedAt?: string | null;
  finishedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface Approval {
  _id: string;
  companyId: string;
  type: ApprovalType;
  requestedByAgentId: string;
  payload: Record<string, unknown>;
  status: ApprovalStatus;
  decisionNote?: string;
  decidedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BudgetIncident {
  _id: string;
  companyId?: string;
  agentId: string;
  agentName?: string;
  threshold?: number;
  spentMonthlyMicrocents: number;
  budgetMonthlyCents: number;
  status?: 'open' | 'resolved';
  resolutionNote?: string;
}

// ── API Payloads & Contracts ───────────────────────────────

export interface QaReviewRequest {
  passed: boolean;
  feedback?: string;
}

export interface CloudinarySignResponse {
  mock?: boolean;
  message?: string;
  timestamp: number;
  signature: string;
  apiKey: string;
  cloudName: string;
  folder?: string;
}

export interface PlanGenerateRequest {
  goalId?: string;
  objective: string;
  context?: string;
  agentId?: string;
}

export interface PlanTask {
  title: string;
  description: string;
  priority: IssuePriority;
  assigneeAgentId?: string;
  assigneeName?: string;
  assigneeRole?: string;
  acceptanceCriteria: string[];
  estimatedMicrocents?: number;
}

export interface PlanGenerateResponse {
  plan: {
    objective: string;
    tasks: PlanTask[];
    estimatedTotalMicrocents?: number;
  };
  runId?: string;
}

export interface IssueFilters {
  status?: IssueStatus | IssueStatus[];
  assigneeAgentId?: string;
  goalId?: string;
  search?: string;
}
