# ForgeAI — Paperclip MERN Autonomous AI Workforce Control Plane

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
  Vercel -->|"SSE /api/runs/:id/stream"| Render
  Vercel -->|"Direct Signed Media Upload"| Cloudinary["Cloudinary Free"]
  Cron["Cron-job.org (10m ping)"] -->|"GET /api/health"| Render

  subgraph Backend["server/ (Node.js + Express)"]
    Auth["JWT + Company Tenant Isolation"]
    Vault["AES-256-GCM Secrets Vault"]
    Queue["WakeupQueue + Coalescing Worker"]
    Engine["7-Stage Heartbeat Engine"]
    Locks["Atomic 5-Min Checkout Lock (409 Guard)"]
    Watchdog["30s Zombie Lock Watchdog"]
  end

  Render --> Backend
  Backend --> Atlas["MongoDB Atlas M0"]
  Engine -->|"Primary / Tool Calls"| Groq["Groq (llama-3.3-70b-versatile)"]
  Engine -->|"429 Failover / Direct"| Gemini["Google Gemini"]
  Engine -->|"External Adapter"| Webhook["HTTP Webhook"]
```

---

## Core Capabilities

- **Multi-Tenant Workspaces & AES-256-GCM Vault:** Strict `companyId` isolation (`403`/`404` across tenants) with encrypted per-workspace API keys (`GROQ_API_KEY`, `GEMINI_API_KEY`, `WEBHOOK_SECRET`) that return only masked previews.
- **Visual Org Chart & Config Rollback:** Hierarchical `reportsTo` tree (`OrgChart.tsx`) with pause/resume/invoke controls, live spend bars, markdown directives, and revision history rollback.
- **5-Column Kanban Board & Atomic Checkout Locks:** `Backlog -> Todo -> In Progress -> In Review -> Done` workflow with acceptance criteria checklists, Cloudinary signed deliverable uploads, `@mention` wakeups, QA review approve/reject loops, and atomic `findOneAndUpdate` 5-minute leases (`409 Conflict` guard).
- **7-Stage Heartbeat Loop & Delta Hydration:** Hydrates only unread comments (`lastHydratedCommentCount`), dispatches up to 5 structured tool calls (`create_subtask`, `post_comment`, `attach_deliverable`, `submit_for_review`, `request_hire`), enforces max-2 concurrent heartbeats per company + 30s auto-wakeup cooldown, and fails over from Groq `429` to Gemini.
- **Live SSE `RunConsole`:** Real-time log levels (`SYSTEM`, `THOUGHT`, `TOOL_CALL`, `BUDGET`, `ERROR`, `SUCCESS`), token counts, and microcent cost telemetry.
- **Microcent Accounting, Circuit Breaker & Governance:** Tracks integer microcents (`1 cent = 10,000 microcents`), warns at `80%`, trips `budget_stopped` + opens a `BudgetIncident` at `100%`, and supports **Raise Budget & Resume** alongside the **Approvals Inbox**, **Audit Trail CSV export**, **Secret-scrubbed JSON Export/Import**, and **1-Click Demo Seeder**.

---

## Repository Layout

```text
ForgeAi-Fork/
├── client/                  # React 18, TypeScript, Vite, Tailwind CSS, React Query
│   ├── vercel.json          # Vercel SPA rewrite rules
│   └── src/
│       ├── components/      # Layout, IssueDrawer, RunConsole, TaskPlannerModal, AgentDrawer, ToastProvider
│       ├── pages/           # Dashboard, IssuesBoard, OrgChart, ApprovalsPage, AuditLogPage, SettingsPage, AuthPage
│       └── lib/api.ts       # Auth wrapper, cold-start detection, offline demo store
├── server/                  # Node.js 20+, Express, Mongoose
│   ├── src/
│   │   ├── adapters/        # groqAdapter, geminiAdapter, webhookAdapter, adapterExecutor, toolsSchema
│   │   ├── middleware/      # auth (JWT + tenant isolation), auditLog
│   │   ├── models/          # 14 Mongoose schemas (TTL indexes on WakeupQueue & ActivityLog)
│   │   ├── routes/          # auth, companies, agents, issues, approvals, budgetIncidents, runs, secrets, uploads
│   │   └── services/        # heartbeatEngine, wakeupQueue, watchdog, issueLockService, vault
│   └── tests/               # Unit + integration tests using mongodb-memory-server
└── render.yaml              # Render Web Service blueprint
```

---

## Team Ownership

- **Developer 1:** Backend Core, MongoDB Schemas, AES-256-GCM Vault, JWT Auth, Tenant Isolation, Export/Import, Cloudinary Signed Uploads.
- **Developer 2:** Heartbeat Engine, `WakeupQueue` Worker, Groq/Gemini/Webhook Adapters, Atomic Checkout Lock (`409`), 30s Watchdog, SSE Streaming.
- **Developer 3:** Frontend Shell (`Layout`, `AuthPage`, `Dashboard`), 5-Column Kanban Board, `IssueDrawer`, Live `RunConsole`, `TaskPlannerModal`, `ToastProvider`.
- **Developer 4:** Visual Org Chart, `AgentDrawer` & Revision Rollback, `ApprovalsPage`, `SettingsPage`, `AuditLogPage`, Demo Seeder, Render/Vercel/Cron-job DevOps.

---

## Local Development & Verification

### 1. Start the Backend (`server/`)

```powershell
cd server
npm install
npm run dev
```

Copy `server/.env.example` to `server/.env` and configure `MONGODB_URI`, `JWT_SECRET`, 64-hex `ENCRYPTION_KEY`, `CLIENT_URL`, and optional `CLOUDINARY_*` / LLM keys.

### 2. Start the Frontend (`client/`)

```powershell
cd client
npm install
npm run dev
```

### 3. Run Automated Tests & Production Build

```powershell
# Backend Jest integration & unit test suite
cd server
npm test

# Frontend TypeScript check & production bundle
cd client
npx tsc --noEmit
npm run build
```

---

## Production Deployment

- **Backend (Render):** Deploy [render.yaml](render.yaml) (`rootDir: server`). Configure `MONGODB_URI`, 64-hex `ENCRYPTION_KEY`, `CLIENT_URL=https://forge-ai-five-lac.vercel.app` (without trailing slash), and `CLOUDINARY_CLOUD_NAME` / `CLOUDINARY_API_KEY` / `CLOUDINARY_API_SECRET`.
- **Frontend (Vercel):** Deploy `client/` with [client/vercel.json](client/vercel.json) and `VITE_API_URL=https://forgeai-cc7o.onrender.com` (without trailing slash).
- **Keep-Alive (Cron-job.org):** Configure a `GET` ping every 10 minutes to `https://forgeai-cc7o.onrender.com/api/health` expecting HTTP `200` (`"status":"ok"`).

---

## Live Demo Walkthrough Script

1. **Workspace & Seeding:** Sign in on `https://forge-ai-five-lac.vercel.app/`, open **Dashboard** or **Settings**, store `GROQ_API_KEY` / `GEMINI_API_KEY` in the **Encrypted Secrets Vault**, and click **Load Demo Company** (`POST /api/companies/:cid/seed-demo`).
2. **Org Chart & Live Heartbeat SSE:** Open **Org Chart**, click **Run** on the CEO/CTO agent, and inspect live streaming logs, token counts, and microcent cost inside **RunConsole**.
3. **Kanban Atomic Lock & QA Loop:** Open an assigned ticket on the **Kanban Board**, click **Checkout** (verify 5-minute lock & `409` contention guard), upload a Cloudinary deliverable or post an `@CTO` comment, and test **QA Review** (`In Review -> Done` or bounce back to `Todo`).
4. **Governance & Budget Circuit Breaker:** Review pending hires/plans in **Approvals**, verify `100%` `budget_stopped` triggers a **Budget Incident** banner and restores via **Raise Budget & Resume**, then export scrubbed **Company JSON** and **Audit CSV**.
