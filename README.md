# ForgeAI — Autonomous AI Workforce Control Plane

A multi-tenant control plane for organizing, running, auditing, and governing autonomous AI agent teams on the MERN stack at zero operational cost using free-tier cloud infrastructure.

## Live Deployments

- **Frontend (Vercel):** https://forge-ai-five-lac.vercel.app/
- **Backend API (Render):** https://forgeai-cc7o.onrender.com
- **Health Endpoint:** https://forgeai-cc7o.onrender.com/api/health

---

## System Architecture

```mermaid
flowchart LR
  User["Human Operator (Browser)"] --> Vercel["React + TypeScript + Vite Client (Vercel)"]
  Vercel -->|"REST + Bearer JWT"| Render["Express.js API (Render)"]
  Vercel -->|"SSE /api/runs/:id/stream & /events/stream"| Render
  Vercel -->|"Direct Signed Media Upload"| Cloudinary["Cloudinary Free"]
  Cron["Cron-job.org (10m ping)"] -->|"GET /api/health"| Render

  subgraph Backend["server/ (Node.js + Express)"]
    Auth["JWT + RBAC + Email Service"]
    Vault["AES-256-GCM Vault + Key Verifier"]
    Queue["WakeupQueue + CronScheduler"]
    Engine["Multi-Turn Heartbeat Engine + Tool Executor"]
    Locks["Atomic 5-Min Checkout Lock (409 Guard)"]
    Watchdog["30s Zombie Lock Watchdog"]
    MCP["Scoped Agent MCP Server (/api/mcp)"]
  end

  Render --> Backend
  Backend --> Atlas["MongoDB Atlas M0"]
  Engine -->|"Primary / Tool Calls"| Groq["Groq (llama-3.3-70b-versatile)"]
  Engine -->|"Direct / 429 Failover"| Gemini["Google Gemini"]
  Engine -->|"Claude Messages API"| Anthropic["Anthropic Claude"]
  Engine -->|"Universal OpenAI-Compatible"| Universal["OpenRouter / OpenAI / DeepSeek / Ollama"]
  Engine -->|"SSRF-Guarded Tools & Webhooks"| External["Webhooks, External MCP, Built-In Web"]
```

---

## Core Capabilities

- **Strict Multi-Tenant Workspaces & RBAC:** Strict `companyId` isolation (`403`/`404` across tenants), `Owner / Admin / Member / Viewer` role permissions with teammate invites, clean blank workspace onboarding, and real-time workspace SSE updates (`/api/companies/:cid/events/stream`).
- **AES-256-GCM Secrets Vault, Live Verification & Auto-Failover:** Stores encrypted per-workspace API keys returning only masked previews (`AIza••••12ab`). Supports live zero-token provider verification, sequential backup slots (`_2`, `_3`), automatic multi-key pool rotation on `429/401`, Groq `429` -> Gemini failover, live `/models` dropdown discovery, and a unified Vault-backed **`AI adapter`** selector in agent Hire/Edit dialogs.
- **Universal LLM Adapters, External MCP & Built-In Web Tools:** Runs agents on Groq, Google Gemini, Anthropic Claude, OpenAI-compatible providers (OpenRouter `:free`, OpenAI, DeepSeek, Mistral, Together, xAI, Ollama Local), and HTTP Webhooks. Supports dynamic JSON-RPC 2.0 custom/MCP tool discovery plus toggleable zero-key built-in `wikipedia_search` and `fetch_public_url` tools.
- **Visual Org Chart & Config Rollback:** Hierarchical `reportsTo` tree (`OrgChart.tsx`) with pause/resume/invoke controls, live spend bars, markdown directives, deletion cascades, and config revision rollback.
- **Goals, Projects, DAG Dependencies, Skills & Cron Routines:** Strategic `GoalsPage` hierarchy, `ProjectsPage` workstreams, circular-cycle-checked `blockedBy` issue dependencies, versioned agent `SkillsPage`, 5-field `CronScheduler` automated `RoutinesPage` with 1-click templates, `InboxPage` exception aggregator, and `CostsPage` itemized spend telemetry.
- **5-Column Kanban Board & Atomic Checkout Locks:** `Backlog -> Todo -> In Progress -> In Review -> Done` workflow with acceptance criteria checklists, Cloudinary signed uploads (`fl_attachment` safe downloads, PDF page-1 thumbnails, Google Docs viewer), rich Markdown/HTML deliverable preview & export, `@mention` wakeups, QA review approve/reject loops, AI `TaskPlannerModal`, and atomic `findOneAndUpdate` 5-minute leases (`409 Conflict` guard).
- **Live SSE `RunConsole` & Scoped MCP Endpoint:** Real-time log levels (`SYSTEM`, `THOUGHT`, `TOOL_CALL`, `BUDGET`, `ERROR`, `SUCCESS`), token counts, and microcent cost telemetry, plus `/api/mcp` JSON-RPC 2.0 server authenticated via scoped `fgk_` Agent API keys.
- **Microcent Accounting, Circuit Breaker & Email Auth:** Tracks integer microcents (`1 cent = 10,000 microcents`), warns at `80%`, trips `budget_stopped` + opens a `BudgetIncident` at `100%`, and sends automated Gmail/SMTP/Resend/Webhook **Welcome (Signup)**, **Welcome Back (Sign-In)**, **6-Digit Login OTP**, and **Password Reset** emails.
- **Security Hardening:** Comprehensive SSRF protection (IPv4/CIDR, link-local `fe80::/10`, hex IPv4-mapped IPv6, redirect credential stripping, bounded reads), XSS-safe URL sanitization, Vercel security headers, Vault secret redaction in audit logs, CSV formula neutralization, normalized sliding-window rate limiting, and JWT `tokenVersion` revocation on password reset.

---

## Repository Layout

```text
ForgeAI/
├── client/                  # React 18, TypeScript, Vite, Tailwind CSS, TanStack React Query
│   ├── vercel.json          # Vercel SPA rewrites + security headers
│   └── src/
│       ├── components/      # Layout, IssueDrawer, AgentDrawer, VaultKeySelector, ModelSelectorField,
│       │                    # RunConsole, TaskPlannerModal, CustomToolsPanel, MarkdownReportView,
│       │                    # WorkspaceOnboarding, DemoGuideModal, ToastProvider, AnimatedDialog
│       ├── hooks/           # useWorkspaceStream (workspace SSE subscriber)
│       ├── pages/           # Dashboard, InboxPage, OrgChart, GoalsPage, ProjectsPage, RoutinesPage,
│       │                    # SkillsPage, CostsPage, ApprovalsPage, AuditLogPage, SettingsPage,
│       │                    # IssuesBoard, AuthPage
│       └── lib/api.ts       # Auth wrapper, cold-start detection, offline demo store
├── server/                  # Node.js 20+, Express, Mongoose
│   ├── src/
│   │   ├── adapters/        # adapterExecutor, groqAdapter, geminiAdapter, anthropicAdapter,
│   │   │                    # openaiCompatibleAdapter, webhookAdapter, toolsSchema
│   │   ├── middleware/      # auth (JWT + RBAC + tenant isolation), auditLog, rateLimit
│   │   ├── models/          # 19 Mongoose schemas (TTL indexes on WakeupQueue & ActivityLog)
│   │   ├── routes/          # auth, companies, agents, issues, approvals, budgetIncidents,
│   │   │                    # runs, secrets, uploads, projects, skills, routines, inbox,
│   │   │                    # customTools, mcp
│   │   ├── services/        # heartbeatEngine, wakeupQueue, cronScheduler, watchdog,
│   │   │                    # issueLockService, issueDependencyService, vault, secretVerifier,
│   │   │                    # customToolExecutor, builtinWebTools, emailService, tenantCleanup
│   │   └── utils/           # ssrfGuard, csvExport, emailValidator, issueKey, jwtConfig
│   └── tests/               # 17 unit & integration suites (114 tests via mongodb-memory-server)
└── render.yaml              # Render Web Service blueprint
```

---

## Team Ownership

- **Developer 1:** Backend Core, MongoDB Schemas, AES-256-GCM Vault, JWT Auth, Tenant Isolation, Export/Import, Cloudinary Signed Uploads.
- **Developer 2 (`dvsh03` / Devesh Kumar Dilliwar):** Heartbeat Execution Engine, `WakeupQueue` Worker, Groq/Gemini/Claude/Universal/Webhook Adapters, Multi-Key Pool Failover, Live Model Discovery & `VaultKeySelector`, Atomic Checkout Lock (`409`), 30s Watchdog, SSE Streaming, Built-In Web & Custom MCP Tools, Strict Workspace Isolation, Auth Emails, and Full-Stack Security Hardening.
- **Developer 3:** Frontend Shell (`Layout`, `AuthPage`, `Dashboard`), 5-Column Kanban Board, `IssueDrawer`, Live `RunConsole`, `TaskPlannerModal`, `ToastProvider`.
- **Developer 4:** Visual Org Chart, `AgentDrawer` & Revision Rollback, `ApprovalsPage`, `SettingsPage`, `AuditLogPage`, Demo Seeder, Control-Plane Parity Modules, Render/Vercel/Cron-job DevOps.

---

## Local Development & Verification

### 1. Start the Backend (`server/`)

```powershell
cd server
npm install
npm run dev
```

Copy `server/.env.example` to `server/.env` and configure `MONGODB_URI`, `JWT_SECRET`, 64-hex `ENCRYPTION_KEY`, `CLIENT_URL`, optional `CLOUDINARY_*`, optional `GMAIL_USER` / `GMAIL_APP_PASSWORD` (or `RESEND_API_KEY`), and optional LLM keys.

### 2. Start the Frontend (`client/`)

```powershell
cd client
npm install
npm run dev
```

### 3. Run Automated Tests & Production Build

```powershell
# Backend Jest integration & unit test suite (17 suites, 114 tests)
cd server
npm test

# Frontend TypeScript check & production bundle
cd client
npx tsc --noEmit
npm run build
```

---

## Production Deployment

- **Backend (Render):** Deploy [render.yaml](render.yaml) (`rootDir: server`). Configure `MONGODB_URI`, 64-hex `ENCRYPTION_KEY`, `CLIENT_URL=https://forge-ai-five-lac.vercel.app` (without trailing slash), `CLOUDINARY_CLOUD_NAME` / `CLOUDINARY_API_KEY` / `CLOUDINARY_API_SECRET`, and `GMAIL_USER` / `GMAIL_APP_PASSWORD` (or `RESEND_API_KEY`).
- **Frontend (Vercel):** Deploy `client/` with [client/vercel.json](client/vercel.json) and `VITE_API_URL=https://forgeai-cc7o.onrender.com` (without trailing slash).
- **Keep-Alive (Cron-job.org):** Configure a `GET` ping every 10 minutes to `https://forgeai-cc7o.onrender.com/api/health` expecting HTTP `200` (`"status":"ok"`).

---

## Live Demo Walkthrough Script

1. **Workspace, Onboarding & Vault Setup:** Sign up / sign in on `https://forge-ai-five-lac.vercel.app/`, create a blank or demo workspace, open **Settings -> Encrypted Secrets Vault**, save and verify your `GEMINI_API_KEY` / `GROQ_API_KEY` / `ANTHROPIC_API_KEY`, and optionally invite teammates with `Admin / Member / Viewer` roles.
2. **Org Chart, Live Adapter & SSE `RunConsole`:** Open **Org Chart**, hire or edit an agent using the Vault-backed **`AI adapter`** & live **`Model`** dropdown, click **Run**, and inspect live streaming logs, token counts, and microcent cost inside **RunConsole**.
3. **Kanban Atomic Lock, Deliverables & QA Loop:** Open an assigned ticket on the **Kanban Board**, click **Checkout** (verify 5-minute lock & `409` contention guard), preview/download Markdown/HTML or Cloudinary PDF deliverables, post an `@CTO` comment, and test **QA Review** (`In Review -> Done` or bounce back to `Todo`).
4. **Governance, Routines & Portability:** Manage `Goals`, `Projects`, `Routines`, `Skills`, custom HTTP/MCP tools, `Approvals`, and `Budget Incidents`, then export scrubbed **Company JSON** and **Audit CSV**.
