# ForgeAI MERN — Backend API & Autonomous Control Plane (`server/`)

This directory contains the production backend API for **ForgeAI MERN — Autonomous AI Workforce Control Plane**, built with Express.js, Mongoose, AES-256-GCM encryption, SSRF-guarded external adapters, real-time SSE streams, and scoped MCP endpoints.

---

## 1. System Overview & Technology Stack

- **Runtime**: Node.js 20+ / Express.js 4
- **Database**: MongoDB (Mongoose 8 ODM) with TTL auto-cleanup indexes
- **Security**: AES-256-GCM encrypted Secrets Vault, bcryptjs password hashing, JWT authentication with `tokenVersion` revocation, RBAC (`owner` / `admin` / `member` / `viewer`), normalized sliding-window rate limiting, SSRF guard, CSV formula sanitization
- **AI Execution**: Groq, Google Gemini, Anthropic Claude, OpenAI-Compatible (OpenRouter/OpenAI/DeepSeek/Ollama), and HTTP Webhooks with numbered Vault key-pool `429/401` failover
- **Storage Strategy**: Hybrid architecture — text/metadata in MongoDB Atlas, media uploads signed for Cloudinary Free
- **Tenant Isolation**: Multi-tenant workspace security guaranteeing Company A data is completely invisible to Company B (`403`/`404`)
- **Accounting**: Strict integer microcent tracking (`1 cent = 10,000 microcents`) to eliminate floating-point rounding errors

---

## 2. Mongoose Models (`server/src/models/`)

All 19 schemas are defined and exported via `server/src/models/index.js`:

| Model | Key Fields & Responsibilities | Indexes / TTL |
| :--- | :--- | :--- |
| `User` | `name`, `email` (unique), `password` (bcrypt), `tokenVersion`, OTP/reset lockouts | `email: 1` |
| `Company` | `name`, `issuePrefix`, `issueCounter`, `budgetMonthlyCents`, `spentMonthlyMicrocents`, `ownerUserId`, `members` | `ownerUserId: 1`, `issuePrefix: 1` |
| `Agent` | `companyId`, `name`, `role`, `reportsTo`, `adapter`, `model`, `baseUrl`, `secretKeyName`, `webhookUrl`, `skillIds`, `customToolIds`, `enableBuiltinWebTools`, `heartbeatCron`, `budgetMonthlyCents` | `{ companyId: 1, status: 1 }`, `{ companyId: 1, reportsTo: 1 }` |
| `AgentApiKey` | `companyId`, `agentId`, `label`, `tokenHash` (SHA-256), `maskedPreview`, `scopes`, `revokedAt` | `tokenHash: 1` |
| `AgentConfigRevision` | `agentId`, `companyId`, `revisionNumber`, `snapshot`, `reason` | `{ agentId: 1, revisionNumber: -1 }` |
| `Goal` | `companyId`, `parentGoalId`, `title`, `description`, `status`, `targetDate` | `{ companyId: 1, status: 1 }` |
| `Project` | `companyId`, `goalId`, `leadAgentId`, `name`, `repoUrl`, `defaultBranch`, `status` | `{ companyId: 1, status: 1 }` |
| `Issue` | `companyId`, `goalId`, `projectId`, `blockedBy`, `issueNumber`, `issueKey`, `status`, `priority`, `assigneeAgentId`, `acceptanceCriteria`, `deliverables`, `lockedByRunId`, `lockExpiresAt`, `lastHydratedCommentCount` | `{ companyId: 1, issueKey: 1 }` (unique), `{ companyId: 1, status: 1 }`, `{ lockedByRunId: 1, lockExpiresAt: 1 }` |
| `IssueComment` | `issueId`, `companyId`, `authorType`, `content`, `body`, `mentions` | `{ issueId: 1, createdAt: 1 }` (delta hydration) |
| `Skill` | `companyId`, `name`, `slug`, `version`, `contentMarkdown`, `isEnabled` | `{ companyId: 1, slug: 1 }` (unique) |
| `Routine` | `companyId`, `agentId`, `projectId`, `goalId`, `cronExpression`, `promptTemplate`, `enabled`, `lastRunAt` | `{ companyId: 1, enabled: 1 }` |
| `CustomTool` | `companyId`, `name`, `kind` (`http_json`/`mcp_server`), `endpointUrl`, `secretKeyName`, `parametersSchema` | `{ companyId: 1, name: 1 }` (unique) |
| `WakeupQueue` | `companyId`, `agentId`, `triggerType`, `targetIssueId`, `status`, `coalescedCount`, `payload` | **TTL Index**: `createdAt: 1` (7 days), `{ companyId: 1, agentId: 1, status: 1 }` |
| `HeartbeatRun` | `companyId`, `agentId`, `targetIssueId`, `status`, `logs` (max 50), `inputTokens`, `outputTokens`, `costMicrocents` | `{ companyId: 1, status: 1 }` |
| `Approval` | `companyId`, `agentId`, `type`, `payload`, `status`, `decisionNote` | `{ companyId: 1, status: 1 }` |
| `BudgetIncident` | `companyId`, `agentId`, `threshold`, `spentMonthlyMicrocents`, `budgetMonthlyCents`, `status` | `{ companyId: 1, status: 1 }`, `{ agentId: 1, status: 1 }` |
| `CostEvent` | `companyId`, `agentId`, `runId`, `adapter`, `model`, `inputTokens`, `outputTokens`, `costMicrocents` | `{ companyId: 1, createdAt: -1 }` |
| `CompanySecret` | `companyId`, `key`, `encryptedValue`, `iv`, `authTag`, `maskedPreview` | `{ companyId: 1, key: 1 }` (unique) |
| `ActivityLog` | `companyId`, `actorType`, `actorName`, `action`, `entityType`, `details`, `ip` | **TTL Index**: `createdAt: 1` (14 days), `{ companyId: 1, createdAt: -1 }` |

---

## 3. Main API Route Groups (`server/src/routes/`)

- **Auth (`/api/auth`):** `register`, `login`, `otp/request`, `otp/verify`, `forgot-password`, `reset-password`, `email-status`, `me` (includes non-blocking Welcome & Sign-In emails + disposable/MX domain checks)
- **Companies & Governance (`/api/companies`, `/api/approvals`, `/api/budget-incidents`):** Workspace CRUD, Demo Seeder (`seed-demo`), Export/Import, Audit Log + CSV export, Team RBAC (`members/invite`, `members/:userId`), Real-time SSE (`/events/stream`), Approvals (`decide`), Budget Incident resolution (`resolve`)
- **AES-256-GCM Vault (`/api/companies/:cid/secrets`):** List masked secrets, save with optional live verification & `_2`/`_3` auto-numbering, `POST /:key/verify`, `GET /models` live model discovery, delete secrets
- **Agents, Issues & Telemetry (`/api/agents`, `/api/issues`, `/api/runs`, `/api/goals`):** Agent config updates/revisions/rollback, Agent API keys, Kanban issues, DAG dependencies, checkout locks, QA review, comments/mentions, AI task plan generation, SSE telemetry streams (`/api/runs/:id/stream`)
- **Workstreams & Extensions (`/api/projects`, `/api/skills`, `/api/routines`, `/api/inbox`, `/api/tools`, `/api/mcp`, `/api/uploads`):** Projects, versioned Skills, Cron Routines, Exception Inbox, Custom HTTP/MCP discovery & execution, scoped JSON-RPC 2.0 MCP server, and Cloudinary signed upload URLs

---

## 4. Running Tests Locally

```powershell
cd server
npm test
# Run coverage:
npm run test:coverage
```

All **17 test suites and 114 unit/integration tests** run against an isolated in-memory MongoDB server (`mongodb-memory-server`).
