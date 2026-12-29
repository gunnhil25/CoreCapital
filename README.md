# 🌌 CoreCapital — Personal Budget & Financial Analytics Engine

> Self-hosted personal finance and analytics web application (**CoreCapital**) featuring **Net Worth tracking (Assets vs. Liabilities)**, **Account-to-Account Transfers**, an **Immutable Ledger**, Australian bank CSV statement import with **drag-and-drop, dry-run preview, and one-click batch undo**, **period-scoped budgets & nested sub-caps**, **full recurring subscriptions & cash flow forecasting**, **ATO Tax Return Tracking** (FY 2024-25+), **Property & Deposit Goal Modeling** (Stamp Duty, FHSS, DHOAS), and a **DHA Rent Allowance** calculator.

Built with **Next.js 15 (Node.js 22 standalone)**, **PostgreSQL 16**, and **Drizzle ORM**, fully containerized with **Docker** and automatically built & published to GitHub Container Registry (`ghcr.io/gunnhil25/corecapital:latest`) via GitHub Actions.

---

## 🚀 Quick Start (Prebuilt Image via GHCR)

The fastest way to deploy **CoreCapital** on a server or Proxmox LXC is by pulling the prebuilt image from GitHub Container Registry:

- 1. Clone this repository
```bash
git clone https://github.com/gunnhil25/CoreCapital.git && cd CoreCapital
```

- 2. (Optional) Customize database passwords, auth secrets, or port in .env
```bash
cp .env.example .env
```

- 3. Pull the latest images and start the stack
```bash
docker compose pull && docker compose up -d
```

> **Note for private repositories:** If the GitHub repository or GHCR package is private, authenticate Docker once with a GitHub Personal Access Token (`read:packages` scope):
> ```bash
> echo "<YOUR_GITHUB_PAT>" | docker login ghcr.io -u <YOUR_GITHUB_USERNAME> --password-stdin
> ```

Once running:
* **Web Application:** `http://<YOUR_SERVER_IP>:3000/` — On first launch, PostgreSQL migrations run automatically (`src/db/migrations`) and you are redirected to **`/setup`** (First-Run Wizard) to create your primary Admin account and choose either **Start Clean** or **Load Demo Data**.
* **Health Check:** `http://<YOUR_SERVER_IP>:3000/api/health`

> **HTTPS / Reverse Proxy Note:** CoreCapital inspects `X-Forwarded-Proto` automatically for session cookies, so plain HTTP deployments (such as testing directly on a local Proxmox LXC) work out of the box, while serving behind an HTTPS reverse proxy or Cloudflare Tunnel automatically enables `Secure` cookies. You can also set `COOKIE_SECURE=true` or `COOKIE_SECURE=false` in `.env` to override auto-detection. For production deployments, make sure to replace the default `POSTGRES_PASSWORD`, `AUTH_SECRET`, and `OPEN_BANKING_WEBHOOK_SECRET` values in `.env`.

### Building Locally from Source (Optional)
If you prefer to build the image locally instead of pulling from GHCR (do not pass `--build` when using the prebuilt GHCR image):
```bash
docker compose up -d --build
```

### Updating to the Latest Release
Whenever new changes are pushed to `main`, GitHub Actions runs checks and publishes an updated `:latest` image. To update your running instance:
```bash
docker compose pull
docker compose up -d
```

---

## 📦 Proxmox LXC Deployment Guide

### Step-by-Step Setup (Docker inside an LXC Container)
If you are running Docker inside a Proxmox LXC container (e.g., Debian 12 or Ubuntu 24.04 template):

1. **Enable LXC features for Docker:**
   - In the Proxmox VE Web UI, select your LXC container → **Options** → **Features**.
   - Enable **`nesting=1`** and **`keyctl=1`** (required for Docker inside an unprivileged LXC), then reboot the LXC if prompted.

2. **Install Docker & Docker Compose plugin inside the LXC:**
   ```bash
   apt-get update && apt-get install -y curl git
   curl -fsSL https://get.docker.com | sh
   ```
   Verify installation:
   ```bash
   docker --version
   docker compose version
   ```

3. **Clone the repository and configure environment:**
   ```bash
   git clone https://github.com/gunnhil25/CoreCapital.git /opt/corecapital
   cd /opt/corecapital
   cp .env.example .env
   # Optional (recommended for production): edit POSTGRES_PASSWORD, AUTH_SECRET, OPEN_BANKING_WEBHOOK_SECRET, or PORT
   nano .env
   ```

4. **Pull the image and launch the stack:**
   ```bash
   # (Only needed if the GHCR package is private)
   # docker login ghcr.io -u gunnhil25

   docker compose pull
   docker compose up -d
   ```

5. **Verify the deployment:**
   ```bash
   docker compose ps
   curl -s http://localhost:3000/api/health
   ```
   You should see `"status":"ok"` and `"database":"connected"`.

6. **Auto-start on LXC boot:**
   Both `corecapital-db` and `corecapital-app` use `restart: unless-stopped`, so they start automatically whenever your Proxmox LXC boots.

### Optional: Exposing via Cloudflare Tunnel (`cloudflared`)
If you want to expose your LXC instance over HTTPS via Cloudflare Tunnel:
```bash
# Install cloudflared
curl -L --output cloudflared.deb https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64.deb
dpkg -i cloudflared.deb

# Authenticate and route traffic to the Docker app port (3000)
cloudflared tunnel login
cloudflared tunnel create corecapital
cloudflared tunnel route dns corecapital budget.yourdomain.com
cloudflared tunnel run corecapital --url http://localhost:3000
```

---

## ⚙️ CI/CD Pipeline (GitHub Actions)

Every push to `main`, `master`, `dev`, or a `v*.*.*` tag (as well as pull requests to those branches and manual `workflow_dispatch`) triggers [`.github/workflows/docker-publish.yml`](.github/workflows/docker-publish.yml):
1. **`test`**: Installs dependencies (`npm ci` on Node.js 22) and runs TypeScript type checking (`npm run typecheck`) and automated unit/integration tests (`npm test`).
2. **`ui-e2e`**: Builds the production Next.js standalone bundle (`npm run build`) and runs the Playwright headless Chromium UI E2E suite (`npm run test:e2e`) against the standalone server in in-memory mode.
3. **`build-and-push`** (skipped on pull requests): Builds the multi-stage standalone image from `Dockerfile` with GitHub Actions layer caching and pushes it to GHCR (`ghcr.io/gunnhil25/corecapital`) with branch, `sha-`, and semver tags, plus `:latest` on the default branch (`main`).

---

## 💻 Local Development & Testing

```bash
# 1. Install dependencies
npm ci

# 2. Run in local in-memory mode (no PostgreSQL required)
CORECAPITAL_USE_IN_MEMORY=true npm run dev

# 3. Type check & run unit/integration tests
npm run typecheck
npm test

# 4. Build standalone bundle & run Playwright E2E suite
npm run build
npm run test:e2e
```

---

## 🏗️ Architecture & Technology Stack

* **Framework**: Next.js 15 (App Router, Node.js 22 runtime, `output: "standalone"`)
* **Language**: TypeScript 5 (Strict Mode enabled)
* **Database**: PostgreSQL 16 (Alpine in Docker Compose)
* **Persistent Volumes**: `corecapital_pgdata` (`/var/lib/postgresql/data`) and `corecapital_backups` (`/app/data/backups`)
* **ORM**: Drizzle ORM (automatic startup migration from `src/db/migrations`)
* **Styling**: Tailwind CSS + shadcn/ui design tokens
* **Icons**: Lucide React
* **Charts**: Recharts (SSR-safe dynamic hydration)
* **Hosting Target**: Unprivileged Proxmox LXC (Docker) + optional Cloudflare Tunnel

---

## 🏛️ Architectural Principles

### 1. Immutable Ledger System
Financial data is audit-grade. Hard SQL `DELETE` operations on transactions and ledger entries are strictly prohibited.
* **Offsetting Reversals**: To correct a mistaken or duplicate entry, the system generates an atomic reversing transaction (`amount = -original.amount`, `isReversal: true`) linked to `reversesTransactionId` with an audit reason, and marks the original transaction as `reversed`.
* **Split Transactions**: A single transaction can be split across multiple categories (e.g. $150 supermarket receipt into $100 Groceries and $50 Household Supplies), verified to the exact cent (`numeric(12, 2)`).
* **SHA-256 Deduplication**: Every imported bank record computes a hash over `accountId + date + amount + rawDescription` to block duplicate imports.

### 2. Secure Server Actions, Brute-Force Protection & Fail-Closed Production DB
All database mutations occur exclusively via Next.js Server Actions (`"use server"`). No database connection strings or raw SQL queries leak to the client.
* **Fail-Closed Production Persistence**: In strict production mode (`NODE_ENV=production` without `CORECAPITAL_USE_IN_MEMORY=true`), database outages throw explicit errors instead of silently falling back to volatile memory.
* **Login Rate Limiting**: `src/lib/rate-limit.ts` applies per-`(IP, email)`, global per-`email`, and per-`IP` sliding-window throttling to `loginAction` (configurable via `LOGIN_RATE_LIMIT_*` env vars) with dummy-hash timing protection.
* **Shared-Browser Safe Offline Sync**: Signing out clears local IndexedDB snapshots/outbox and PWA caches automatically.

### 3. Modular Repository Layer & Scalability
* **Domain Store Modules (`src/lib/store/`)**: Data access is split into focused, acyclic repositories (`types`, `db-lifecycle`, `memory`, `users-repo`, `accounts-categories-repo`, `ledger-repo`, `rules-repo`, `budgets-planning-repo`, `tax-repo`, `backups-sync-repo`) re-exported from the thin `src/lib/store.ts` barrel.
* **Keyset Cursor Pagination & SQL Budget Aggregation**: `/transactions` supports composite `(date, created_at, id)` cursor pagination with SQL `WHERE` pushdown (`0005_scalability_indexes`, idempotent `CREATE INDEX IF NOT EXISTS`), while budgets aggregate net category spend (`debit - credit`, excluding transfers and reversals) directly in PostgreSQL via `SUM ... GROUP BY` and default to `current_period` windowing.

### 4. Lightweight, Zero-Idle-CPU Modern UI
* **Zero Idle Timers or Loops**: Eliminated continuous background polling/ticking intervals and infinite idle animations.
* **GPU-Composited Motion**: Page entrances, tab switches, modal pops, and progress bar fills animate strictly on `transform` and `opacity` with full `prefers-reduced-motion: reduce` support.
* **No Compositing Bloat**: Removed `background-attachment: fixed` body gradients and per-card `backdrop-blur` layers for smooth scrolling across desktop and mobile devices.
* **Accessible Navigation & Dialogs**: Responsive desktop sidebar + mobile drawer + safe-area-aware bottom bar (`z-40`), with Escape-closable `z-[60]` modals and reusable empty states.

---

## 📦 Core Feature Modules

### 1. Statement Import, Net Worth, Transfers & Classification
* **Net Worth & Account Management (`/accounts`)**: Defaults to your Accounts overview showing **Net Worth**, Liquid Cash, Investments & Super, and Credit & Loans (debt), with auditable balance-change logging, archiving, and a 2-level Category & Sub-Category hierarchy with drag-and-drop sorting and same-type category merge/retirement.
* **Account-to-Account Transfers & Date-Range Filters (`/transactions`)**: Record paired transfers between any two accounts (excluded from income/expense/savings-rate distortion), filter by period presets (`All Time`, `This Month`, `Last Month`, `This FY`, `Custom` date range), view queued offline entries, and inspect exact-cent split transactions and immutable audit history.
* **CSV Parsing Engine (`/ingest`)**: Supports Commonwealth Bank (CBA), Macquarie Bank, ANZ, NAB, and generic CSV exports with `+`/parentheses/`CR`/`DR` amount parsing, same-day identical purchase disambiguation, real **drag-and-drop**, **dry-run preview**, atomic PostgreSQL batch commits, and **one-click batch undo**.
* **Auto-Classification Rules & Smart Suggestions (`/rules`)**: Priority-ordered matching engine (`contains`, `exact`, `ilike`, `starts_with`, `regex`) with **Smart Rule Suggestions** (100+ Australian merchant signatures, user history inference, and recurring cadence detection) plus **Learn-on-Edit** one-click rule creation.
* **Open Banking Webhook**: `/api/webhooks/open-banking` (HMAC-verified CDR webhook hook; requires an explicit non-default `OPEN_BANKING_WEBHOOK_SECRET` in production).

### 2. Subscriptions & Cash Flow
* **Subscriptions & Recurring (`/subscriptions`)**: Full create/edit/pause/delete lifecycle with merchant, category, start/next billing date, notes, **one-click Log Payment** (posts to the ledger and advances the next billing date), true annualized cost calculation, and dynamic top-expense insight.
* **Cash Flow Forecasting (`/cash-flow`)**: 30-day and 90-day balance trajectories simulating scheduled income, editable recurring/one-off expenses, and active subscriptions (respecting start dates and leap years).

### 3. Long-Term Property, DHA Rent Allowance & Scheme Modeling
* **Property Goal Modeling**: Real-time deposit runway, Australian state & territory stamp duty calculators (plus custom locations), and monthly savings requirements.
* **ADF / DHA Rent Allowance (RA) Calculator** (`/ra-calculator`): Instant stateless calculator for weekly/fortnightly rent, customisable DHA bedroom ceilings (1–4 BR), Aircraftman or custom member contributions, DHA allowance payable, out-of-pocket weekly/annual cost, and split-tenancy per-person cost.
* **FHSS Scheme Tracker**: Tracks voluntary BPAY super contributions up to the **$15,000/FY** and **$50,000 lifetime cap**, calculates marginal tax savings (32.5% vs 15% super tax), and compounds ATO SIC deemed earnings (~7.15%).
* **DHOAS Subsidy Tier Accrual**: Models Defence qualifying service years, displaying current accrued tier vs projected tier unlocked (Tier 1: $386k, Tier 2: $579k, Tier 3: $772k subsidized loan cap).

### 4. Offline-First PWA, Cloud Sync & Expanded Backups / Exports
* **Installable Offline PWA**: Install CoreCapital on desktop (macOS/Windows), Android, or iPhone/iPad (Safari Share → Add to Home Screen). Log transactions offline into IndexedDB (`/api/sync` + `/api/sync/bootstrap` + `/sw.js`), with automatic server synchronization on reconnect.
* **Cloud Sync Connectors**: Direct server-to-cloud backup push to **Dropbox**, **Google Drive**, and **WebDAV / Nextcloud / Other Cloud**, plus native **Share Sheet / Save to iCloud Drive** export from iOS/macOS/Android devices.
* **Server Snapshots & Multi-Format Exports**: On-server JSON snapshots stored in `/app/data/backups` (with Restore/Download/Delete), full `corecapital-v1` JSON workspace backup & restore (Replace or Merge), CSV exports (`transactions`, `ledger`, `accounts`, `budgets`, `subscriptions`, `cashflow`), and printable HTML/PDF or Markdown financial reports.

### 5. Australian ATO Tax Return Tracker (`/tax`)
* **Stage 3 Resident Tax Engine (FY 2024-25+)**: Live tax estimator using income-only ledger totals (excluding transfers and expense refunds) or gross income override, PAYG withheld, franking credits, non-refundable **FITO offset cap** (ATO Div 770), and full or partial-year (0–365 days) Medicare Levy exemptions.
* **Deductions (`D1`–`D12`) & Calculators**: Searchable quick-tag expense selector with work-use % apportionment, **Home Office calculator** (`$0.70/hr` FY24-25+ fixed rate & actual cost), **Uniform/Protective Laundry calculator** (`$1.00` / `$0.50` per load with `$150` ATO written-records alert), and **FHSS `D12` personal super linkage**.
* **Editable Asset Depreciation & Tax-Pack Exports**: Multi-year capital equipment schedules supporting Diminishing Value, Prime Cost, and immediate 100% write-off for low-cost assets ($\le \$300$), plus grouped ATO CSV exports and printable myTax HTML summary packs.

### 6. Overview Dashboard & Budget Investigation
* **Financial Overview (`/`)**: Displays **Net Worth** (assets vs. debt), **Liquid Cash**, **Net Cash Flow** (excluding internal transfers), **Savings Rate**, live ledger-only monthly inflow vs. outflow bars, interactive category-to-subcategory spending drilldown, property goal progress, and period-scoped budget pacing gauges.
* **Budgets & Spending Alerts (`/budgets`)**: Defaults to `current_period` scoping with live `All Ledger` toggle, nested soft sub-caps without double-counting, synced anomaly alerts, and filterable investigation table.

---

## 🗄️ Database Management & Backups

### Creating a Database Backup
```bash
docker exec -t corecapital-db pg_dump -U corecapital_user corecapital > backup_$(date +%F).sql
```

### Restoring from Backup
```bash
cat backup_YYYY-MM-DD.sql | docker exec -i corecapital-db psql -U corecapital_user corecapital
```
