import fs from "node:fs";
import path from "node:path";
import { expect, Locator, Page, test, BrowserContext } from "@playwright/test";

const CAPTURE_DIR = process.env.E2E_CAPTURE_DIR || "";

async function maybeCapture(page: Page, filename: string) {
  if (!CAPTURE_DIR) return;
  fs.mkdirSync(CAPTURE_DIR, { recursive: true });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(CAPTURE_DIR, filename), fullPage: true });
}

async function selectOptionContaining(select: Locator, substring: string) {
  const options = await select.locator("option").evaluateAll((els) =>
    els.map((el) => ({
      value: (el as HTMLOptionElement).value,
      text: (el.textContent || "").trim(),
    }))
  );
  const needle = substring.toLowerCase();
  const exact = options.find((o) => o.text.toLowerCase() === needle);
  const partial = options.find((o) => o.text.toLowerCase().includes(needle));
  const match = exact || partial;
  if (!match) {
    throw new Error(
      `Option matching "${substring}" not found. Available: ${options.map((o) => o.text).join(", ")}`
    );
  }
  await select.selectOption(match.value);
}

async function assertNoHorizontalOverflow(page: Page, routeLabel: string) {
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    overflow.scrollWidth,
    `Horizontal overflow detected on ${routeLabel}: scrollWidth=${overflow.scrollWidth}, innerWidth=${overflow.innerWidth}`
  ).toBeLessThanOrEqual(overflow.innerWidth + 1);
}

test.describe.serial("CoreCapital End-to-End UI Flows", () => {
  let context: BrowserContext | undefined;
  let page: Page;
  let pageErrors: string[] = [];
  let consoleErrors: string[] = [];
  let failedResponses: string[] = [];
  let allowOfflineNetworkErrors = false;

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    page = await context.newPage();

    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const text = msg.text();
        if (
          allowOfflineNetworkErrors &&
          (text.includes("ERR_INTERNET_DISCONNECTED") ||
            text.includes("Failed to fetch RSC payload"))
        ) {
          return;
        }
        consoleErrors.push(text);
      }
    });
    page.on("response", (res) => {
      if (res.status() >= 400 && !res.url().includes("favicon")) {
        failedResponses.push(`${res.status()} ${res.url()}`);
      }
    });
  });

  test.beforeEach(() => {
    pageErrors = [];
    consoleErrors = [];
    failedResponses = [];
    allowOfflineNetworkErrors = false;
  });

  test.afterEach(async () => {
    expect(pageErrors, `Uncaught page errors: ${pageErrors.join("; ")}`).toEqual([]);
    expect(consoleErrors, `Console errors: ${consoleErrors.join("; ")}`).toEqual([]);
    expect(failedResponses, `Failed HTTP responses: ${failedResponses.join("; ")}`).toEqual([]);
  });

  test.afterAll(async () => {
    await context?.close();
  });

  test("1. Completes first-run setup, verifies live clock header & theme toggle persistence", async () => {
    await page.goto("/");
    await expect(page).toHaveURL(/\/setup$/);
    await expect(page.getByText("CoreCapital Setup")).toBeVisible();

    await page.locator("#setup-name").fill("Alex Mercer");
    await page.locator("#setup-email").fill("alex@corecapital.local");
    await page.locator("#setup-password").fill("TestPass123!");
    await page.locator("#setup-confirm").fill("TestPass123!");
    await page.getByRole("button", { name: /Load Demo Data/i }).click();
    await page.getByRole("button", { name: /Complete Setup & Get Started/i }).click();

    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("heading", { name: "Financial Overview" })).toBeVisible();
    await expect(page.getByText("Net Worth", { exact: true })).toBeVisible();
    await assertNoHorizontalOverflow(page, "/ (dark)");

    // Header static local date check (zero idle 1Hz timer)
    const header = page.locator("header");
    await expect(header).toContainText(/202\d/);
    await maybeCapture(page, "01-dashboard-dark.png");

    // Sidebar Light / Dark toggle persistence check
    const isDarkInitially = await page.evaluate(() =>
      document.documentElement.classList.contains("dark")
    );
    expect(isDarkInitially).toBe(true);

    const themeGroup = page.getByRole("group", { name: "Theme mode" });
    await themeGroup.getByRole("button", { name: "Light" }).click();
    await expect(
      page.evaluate(() => document.documentElement.classList.contains("dark"))
    ).resolves.toBe(false);
    await maybeCapture(page, "02-dashboard-light.png");

    await page.reload();
    await expect(page.getByRole("heading", { name: "Financial Overview" })).toBeVisible();
    await expect(
      page.evaluate(() => document.documentElement.classList.contains("dark"))
    ).resolves.toBe(false);

    // Switch back to Dark mode for consistent dark/light mix across subsequent tests
    await page
      .getByRole("group", { name: "Theme mode" })
      .getByRole("button", { name: "Dark" })
      .click();
    await expect(
      page.evaluate(() => document.documentElement.classList.contains("dark"))
    ).resolves.toBe(true);
  });

  test("2. Manages categories, sub-categories, ordering, drag-and-drop & merge on /accounts", async () => {
    await page.goto("/accounts");
    await expect(
      page.getByRole("heading", { name: "Accounts & Categories" })
    ).toBeVisible();
    // /accounts now defaults to Accounts tab showing Net Worth
    await expect(page.getByText("Net Worth", { exact: true })).toBeVisible();
    await assertNoHorizontalOverflow(page, "/accounts (accounts)");

    // Switch to Categories tab for taxonomy CRUD
    await page.getByRole("tab", { name: /Categories/i }).click();

    // Create top-level Expense category "Lifestyle E2E"
    await page.getByRole("button", { name: /Add Category/i }).click();
    await page.locator("#cat-name").fill("Lifestyle E2E");
    await page.locator("#cat-type").selectOption("expense");
    await page.getByRole("button", { name: /Create Category/i }).click();
    await expect(page.getByText(`Created category "Lifestyle E2E"`)).toBeVisible();

    // Create sub-categories "Specialty Coffee" and "Quick Takeaway" under "Lifestyle E2E"
    const lifestyleRow = page
      .locator("div.px-4.py-3", { hasText: "Lifestyle E2E" })
      .first();
    await lifestyleRow.getByRole("button", { name: "Sub", exact: true }).click();
    await page.locator("#cat-name").fill("Specialty Coffee");
    await page.getByRole("button", { name: /Create Category/i }).click();
    await expect(page.getByText(`Created category "Specialty Coffee"`)).toBeVisible();

    await lifestyleRow.getByRole("button", { name: "Sub", exact: true }).click();
    await page.locator("#cat-name").fill("Quick Takeaway");
    await page.getByRole("button", { name: /Create Category/i }).click();
    await expect(page.getByText(`Created category "Quick Takeaway"`)).toBeVisible();
    await expect(lifestyleRow).toContainText("2 sub-categories");

    // Arrow reordering: move "Quick Takeaway" up ahead of "Specialty Coffee"
    await page.getByRole("button", { name: "Move Quick Takeaway up" }).click();
    await page.waitForTimeout(300);

    const checkOrder = async () =>
      page.locator("div.px-4.py-3 span.font-semibold").evaluateAll((els) =>
        els.map((e) => (e.textContent || "").trim())
      );
    const namesAfterArrow = await checkOrder();
    expect(namesAfterArrow.indexOf("Quick Takeaway")).toBeLessThan(
      namesAfterArrow.indexOf("Specialty Coffee")
    );

    // Drag-and-drop test: drag "Specialty Coffee" row above "Quick Takeaway"
    const coffeeRow = page
      .locator("div.px-4.py-3", { hasText: "Specialty Coffee" })
      .first();
    const takeawayRow = page
      .locator("div.px-4.py-3", { hasText: "Quick Takeaway" })
      .first();
    await coffeeRow.dragTo(takeawayRow, { targetPosition: { x: 40, y: 6 } });
    await page.waitForTimeout(400);

    // Create "Temp Cafe" and merge it into "Specialty Coffee"
    await lifestyleRow.getByRole("button", { name: "Sub", exact: true }).click();
    await page.locator("#cat-name").fill("Temp Cafe");
    await page.getByRole("button", { name: /Create Category/i }).click();
    await expect(page.getByText(`Created category "Temp Cafe"`)).toBeVisible();

    await page.getByRole("button", { name: "Merge Temp Cafe" }).click();
    const replacementSelect = page.getByLabel("Replacement category", { exact: true });
    await selectOptionContaining(replacementSelect, "Specialty Coffee");
    await page.getByRole("button", { name: "Confirm Merge" }).click();

    await expect(page.getByText(/Merged "Temp Cafe" into "Specialty Coffee"/)).toBeVisible();
    await expect(
      page.locator("div.px-4.py-3 span.font-semibold", { hasText: "Temp Cafe" })
    ).toHaveCount(0);
    await maybeCapture(page, "03-accounts-categories.png");
    await assertNoHorizontalOverflow(page, "/accounts (categories)");

    // Check Accounts tab
    await page.getByRole("tab", { name: /Accounts/i }).click();
    await expect(page.getByText("Active Liquid Assets")).toBeVisible();
    await assertNoHorizontalOverflow(page, "/accounts (accounts)");
  });

  test("3. Logs sub-category transactions, verifies Immutable Ledger, edits immutably, and tests dashboard drilldown", async () => {
    await page.goto("/transactions");
    await expect(page.getByText("Transactions & Immutable Ledger")).toBeVisible();

    const logTx = async (desc: string, amount: string, categorySubstring: string) => {
      await page.getByRole("button", { name: "Log Transaction" }).click();
      const modal = page.locator("div.cc-animate-modal");
      await modal.locator('input[placeholder="150.00"]').fill(amount);
      await modal.locator('input[placeholder*="Woolworths Adelaide"]').fill(desc);
      const categorySelect = modal.locator("select").last();
      await selectOptionContaining(categorySelect, categorySubstring);
      await modal.getByRole("button", { name: "Commit to Ledger" }).click();
      await expect(modal).toBeHidden();
    };

    await logTx("Campos Morning Brew", "45", "Lifestyle E2E › Specialty Coffee");
    await logTx("Thai Dinner Delivery", "210", "Lifestyle E2E › Quick Takeaway");
    await logTx("General Weekend Fun", "50", "Lifestyle E2E");

    // Verify Escape dismisses an open transaction modal
    await page.getByRole("button", { name: "Log Transaction" }).click();
    const escModal = page.locator("div.cc-animate-modal");
    await expect(escModal).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(escModal).toBeHidden();

    // Verify Account-to-Account Transfer flow
    await page.getByRole("button", { name: "Log Transaction" }).click();
    const xferModal = page.locator("div.cc-animate-modal");
    await xferModal.getByRole("button", { name: "Transfer", exact: true }).click();
    await xferModal.locator('input[placeholder="150.00"]').fill("50");
    await xferModal.getByRole("button", { name: "Commit to Ledger" }).click();
    await expect(xferModal).toBeHidden();
    await expect(page.getByText(/Account transfer recorded/i)).toBeVisible();

    const txTable = page.locator("table");
    await expect(txTable.getByText("Campos Morning Brew").first()).toBeVisible();
    await expect(txTable.getByText("Lifestyle E2E › Specialty Coffee")).toBeVisible();
    await maybeCapture(page, "04-transactions.png");

    // Edit "General Weekend Fun" immutably -> "Weekend Cinema & Fun"
    const weekendRow = txTable.locator("tr", { hasText: "General Weekend Fun" });
    await weekendRow.getByRole("button", { name: "Edit" }).click();
    const editModal = page.locator("div.cc-animate-modal");
    await editModal
      .locator('input[placeholder*="Woolworths Adelaide"]')
      .fill("Weekend Cinema & Fun");
    await editModal.getByRole("button", { name: "Save Changes to Ledger" }).click();
    await expect(editModal).toBeHidden();
    await expect(txTable.getByText("Weekend Cinema & Fun").first()).toBeVisible();

    // Immutable Ledger tab check
    await page.getByRole("tab", { name: /Immutable Ledger/i }).click();
    await expect(page.getByText("Total Ledger Records")).toBeVisible();
    await expect(page.getByText("Immutable Double-Entry Timeline")).toBeVisible();
    await expect(page.getByText("REVERSAL ENTRY").first()).toBeVisible();
    await assertNoHorizontalOverflow(page, "/transactions");

    // Return to Dashboard and test Spending Distribution drilldown
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Financial Overview" })).toBeVisible();

    const drilldownBtn = page.getByRole("button", {
      name: /Lifestyle E2E/i,
    });
    await expect(drilldownBtn).toBeVisible();
    await drilldownBtn.click();

    await expect(page.getByText(/Sub-category breakdown \(3 segments\)/)).toBeVisible();
    await expect(page.getByText("Quick Takeaway", { exact: true })).toBeVisible();
    await expect(page.getByText("General Lifestyle E2E", { exact: true })).toBeVisible();
    await expect(page.getByText("Specialty Coffee", { exact: true })).toBeVisible();
    await maybeCapture(page, "05-dashboard-drilldown.png");

    await page.getByRole("button", { name: "All", exact: true }).click();
    await expect(page.getByText("Spending Distribution")).toBeVisible();
    await assertNoHorizontalOverflow(page, "/ (after drilldown)");
  });

  test("4. Configures nested budget sub-caps (no double-counting) and sub-category rules preview/refinement", async () => {
    await page.goto("/budgets");
    await expect(
      page.getByRole("heading", { name: /Budgets & Anomaly Investigation/i })
    ).toBeVisible();

    const parseAllocationTotal = async () => {
      const text = await page
        .locator("div.text-2xl.font-bold.font-mono")
        .first()
        .innerText();
      // Format: "$1,911.38 / $1,930.00" -> capture total cap after "/"
      const parts = text.split("/");
      return parseFloat(parts[1].replace(/[^0-9.-]/g, ""));
    };

    const initialTotalCap = await parseAllocationTotal();

    // Set $500 Monthly cap on parent "Lifestyle E2E"
    await page.getByRole("button", { name: /Set Budget Cap/i }).click();
    const modal = page.locator("div.cc-animate-modal");
    await selectOptionContaining(modal.locator("select").first(), "Lifestyle E2E");
    await modal.locator('input[placeholder="500.00"]').fill("500");
    await modal.getByRole("button", { name: "Save Budget Cap" }).click();
    await expect(modal).toBeHidden();

    const capAfterParent = await parseAllocationTotal();
    expect(capAfterParent).toBeCloseTo(initialTotalCap + 500, 2);

    // Click "+ Sub-Cap" on Lifestyle E2E card to add $120 sub-cap on Quick Takeaway (75% alert)
    const lifestyleCard = page
      .locator("div.rounded-xl.border", { hasText: "Lifestyle E2E" })
      .filter({ has: page.getByRole("button", { name: "Sub-Cap" }) })
      .first();
    await lifestyleCard.getByRole("button", { name: "Sub-Cap" }).click();

    const subModal = page.locator("div.cc-animate-modal");
    await selectOptionContaining(subModal.locator("select").first(), "Quick Takeaway");
    await subModal.locator('input[placeholder="500.00"]').fill("120");
    await subModal.locator('input[type="number"]').nth(1).fill("75");
    await subModal.getByRole("button", { name: "Save Budget Cap" }).click();
    await expect(subModal).toBeHidden();

    await expect(lifestyleCard).toContainText("Nested Sub-Caps (1)");
    await expect(lifestyleCard).toContainText("Sub-Cap Alert");
    await maybeCapture(page, "06-budgets-subcaps.png");

    // Overall cap must stay identical (zero double-counting!)
    const capAfterSub = await parseAllocationTotal();
    expect(capAfterSub).toBeCloseTo(capAfterParent, 2);

    // Investigation & Anomalies tab check
    await page.getByRole("tab", { name: /Investigation & Anomalies/i }).click();
    await expect(page.locator("table").getByText("Lifestyle E2E › Quick Takeaway")).toBeVisible();
    await assertNoHorizontalOverflow(page, "/budgets");

    // Rules Engine: Add sub-category rule, check priority suggestion (25) & Live Pattern Preview
    await page.goto("/rules");
    await expect(
      page.getByRole("heading", { name: "Classification Rules Engine" })
    ).toBeVisible();

    await page.getByRole("button", { name: "Add Rule" }).click();
    const ruleModal = page.locator("div.cc-animate-modal");
    await selectOptionContaining(
      ruleModal.locator("select").nth(2),
      "Lifestyle E2E › Specialty Coffee"
    );
    await expect(ruleModal.locator('input[type="number"]')).toHaveValue("25");
    await ruleModal
      .locator('input[placeholder*="Specialty Coffee Roasters"]')
      .fill("Campos Coffee Rule");
    await ruleModal
      .locator('input[placeholder*="campos"]')
      .fill("campos");

    await expect(ruleModal).toContainText("Campos Morning Brew");
    await ruleModal.getByRole("button", { name: "Save Rule" }).click();
    await expect(ruleModal).toBeHidden();
    await maybeCapture(page, "07-rules.png");

    // Pause/Resume and Refine into Sub-Categories
    await page.getByRole("button", { name: "Pause Campos Coffee Rule" }).click();
    await expect(page.getByText(`Paused rule "Campos Coffee Rule".`)).toBeVisible();
    await page.getByRole("button", { name: "Resume Campos Coffee Rule" }).click();
    await expect(page.getByText(`Resumed rule "Campos Coffee Rule".`)).toBeVisible();

    await page.getByRole("button", { name: /Refine into Sub-Categories/i }).click();
    await expect(page.getByText(/Sub-category refinement complete/)).toBeVisible();
    await assertNoHorizontalOverflow(page, "/rules");
  });

  test("5. Smoke-checks /cash-flow, /property-goals, /subscriptions, and /settings cleanly", async () => {
    // Smoke-checks /cash-flow, /property-goals, /subscriptions, and /settings cleanly
    const routes: Array<{ path: string; heading: RegExp; shot?: string }> = [
      { path: "/cash-flow", heading: /Cash Flow Forecasting/i },
      { path: "/property-goals", heading: /Deposit Goal/i },
      { path: "/subscriptions", heading: /Subscriptions & Recurring/i },
      { path: "/settings", heading: /Settings & User Management/i, shot: "08-settings.png" },
    ];

    for (const r of routes) {
      await page.goto(r.path);
      await expect(page.getByRole("heading", { name: r.heading })).toBeVisible();
      await assertNoHorizontalOverflow(page, r.path);
      if (r.shot) {
        await maybeCapture(page, r.shot);
      }
    }

    // Verify Subscriptions CRUD (add -> edit -> delete)
    await page.goto("/subscriptions");
    await page.getByRole("button", { name: /Add Subscription/i }).click();
    const subModal = page.locator("div.cc-animate-modal");
    await subModal.locator("#sub-name").fill("E2E Cloud Plan");
    await subModal.locator("#sub-amount").fill("12.99");
    await subModal.getByRole("button", { name: "Add Subscription" }).click();
    await expect(subModal).toBeHidden();
    await expect(page.getByText("E2E Cloud Plan").first()).toBeVisible();

    await page.getByRole("button", { name: "Edit E2E Cloud Plan" }).click();
    const editSubModal = page.locator("div.cc-animate-modal");
    await editSubModal.locator("#sub-name").fill("E2E Cloud Pro");
    await editSubModal.getByRole("button", { name: "Save Changes" }).click();
    await expect(editSubModal).toBeHidden();
    await expect(page.getByText("E2E Cloud Pro").first()).toBeVisible();

    await page.getByRole("button", { name: "Delete E2E Cloud Pro" }).click();
    await expect(page.getByText(/Removed subscription "E2E Cloud Pro"/)).toBeVisible();
  });

  test("6. Automated rule suggestions after CSV ingestion and learn-on-edit shortcut", async () => {
    await page.goto("/ingest");
    await expect(
      page.getByRole("heading", { name: /Import Bank Statements/i })
    ).toBeVisible();

    // Load repeated sample CommBank statement containing Spotify & Amaysim
    await page.getByRole("button", { name: /Load Sample CommBank Statement/i }).click();
    await page.getByRole("button", { name: /Import Statement/i }).click();

    await expect(page.getByText(/Statement Ingestion Complete!/i)).toBeVisible();
    await expect(
      page.getByText(/Suggested Rules from Ingested Transactions \(/i)
    ).toBeVisible();
    await expect(page.getByText("Spotify", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Amaysim", { exact: true }).first()).toBeVisible();

    // Bulk approve all high/medium ready suggestions
    await page.getByRole("button", { name: /Approve All Ready \(/i }).click();
    await expect(
      page.getByText(/Approved \d+ rules? and tagged \d+ transactions? automatically!/i)
    ).toBeVisible();
    await assertNoHorizontalOverflow(page, "/ingest (suggestions)");

    // Verify new rules are persisted in /rules
    await page.goto("/rules");
    await expect(page.getByRole("heading", { name: /Classification Rules Engine/i })).toBeVisible();
    await expect(page.locator("table").getByText(/Spotify Auto-Tag/i)).toBeVisible();
    await expect(page.locator("table").getByText(/Amaysim Auto-Tag/i)).toBeVisible();
    await assertNoHorizontalOverflow(page, "/rules (after bulk approve)");

    // Trigger Learn-on-Edit banner on /transactions when logging an unruled merchant
    await page.goto("/transactions");
    await page.getByRole("button", { name: /Log Transaction/i }).click();
    const modal = page.locator("div.cc-animate-modal");
    await expect(modal).toBeVisible();

    await modal.locator('input[placeholder="150.00"]').fill("85");
    await modal.locator('input[placeholder*="Woolworths Adelaide"]').fill("Bunnings Mile End");
    await selectOptionContaining(modal.locator("select").last(), "Household & Supplies");
    await modal.getByRole("button", { name: /Commit to Ledger/i }).click();
    await expect(modal).toBeHidden();

    // Learn-on-Edit prompt should appear with one-click Create Rule & Apply
    await expect(page.getByText(/Automate future entries:/i)).toBeVisible();
    await expect(page.getByText(/Bunnings Warehouse/i).first()).toBeVisible();
    await page.getByRole("button", { name: /Create Rule & Apply/i }).click();
    await expect(page.getByText(/Automated rule "Bunnings Warehouse Auto-Tag" saved/i)).toBeVisible();
    await assertNoHorizontalOverflow(page, "/transactions (learn-on-edit)");

    // Confirm Bunnings rule appears on /rules
    await page.goto("/rules");
    await expect(page.locator("table").getByText(/Bunnings Warehouse Auto-Tag/i)).toBeVisible();
  });

  test("7. Calculates ADF/DHA Rent Allowance (RA) live in /ra-calculator", async () => {
    await page.getByRole("link", { name: "DHA Rent Allowance" }).click();
    await expect(page).toHaveURL(/\/ra-calculator$/);
    await expect(
      page.getByRole("heading", { name: /ADF \/ DHA Rent Allowance Calculator/i })
    ).toBeVisible();

    // Default $1,200/fn 3BR Aircraftman ARF (effective 30/07/2026)
    await expect(page.getByTestId("ra-val-fortnightly-rent")).toHaveText("$1,200.00");
    await expect(page.getByTestId("ra-val-ceiling")).toHaveText("$1,328.00");
    await expect(page.getByTestId("ra-val-lesser")).toHaveText("$1,200.00");
    await expect(page.getByTestId("ra-val-contribution")).toHaveText("$683.93");
    await expect(page.getByTestId("ra-val-allowance")).toHaveText("$516.07");
    await expect(page.getByTestId("ra-ceiling-badge")).toContainText("Within Ceiling");

    // Optimizer recommends 2BR election (+$63.39/fn)
    await expect(page.getByText(/\+\$63\.39\/fn/i)).toBeVisible();
    await page.getByRole("button", { name: /Apply 2BR Ceiling/i }).click();
    await expect(page.getByTestId("ra-val-ceiling")).toHaveText("$1,195.00");
    await expect(page.getByTestId("ra-val-lesser")).toHaveText("$1,195.00");
    await expect(page.getByTestId("ra-val-contribution")).toHaveText("$615.54");
    await expect(page.getByTestId("ra-val-allowance")).toHaveText("$579.46");
    await expect(page.getByTestId("ra-ceiling-badge")).toContainText("Above Ceiling");
    await assertNoHorizontalOverflow(page, "/ra-calculator");
  });

  test("8. Verifies offline PWA queue & auto-sync, server snapshots, install guide, and JSON/CSV/Report exports", async () => {
    await page.goto("/transactions", { waitUntil: "networkidle" });
    await expect(page.getByText("Transactions & Immutable Ledger")).toBeVisible();

    // Queue a transaction while offline
    allowOfflineNetworkErrors = true;
    await context?.setOffline(true);
    await expect(page.getByTestId("sync-status-pill")).toContainText(/Offline/i);

    await page.getByRole("button", { name: "Log Transaction" }).click();
    const modal = page.locator("div.cc-animate-modal");
    await expect(modal).toBeVisible();
    await modal.locator('input[placeholder="150.00"]').fill("18.50");
    await modal.locator('input[placeholder*="Woolworths Adelaide"]').fill("Offline Café Test");
    await modal.getByRole("button", { name: "Commit to Ledger" }).click();
    await expect(modal).toBeHidden();

    await expect(page.getByText(/Saved offline to IndexedDB queue/i)).toBeVisible();
    await expect(page.getByTestId("sync-status-pill")).toContainText("1 queued");

    // Reconnect and sync to server
    await context?.setOffline(false);
    allowOfflineNetworkErrors = false;
    await page.waitForTimeout(800);
    const syncPill = page.getByTestId("sync-status-pill");
    if ((await syncPill.isVisible()) && (await syncPill.isEnabled())) {
      await syncPill.click();
    }
    await expect(syncPill).toBeHidden({ timeout: 10_000 });
    await expect(page.locator("table").getByText("Offline Café Test").first()).toBeVisible({
      timeout: 10_000,
    });

    // Settings: Backups, Cloud & PWA tab
    await page.goto("/settings");
    await page.getByRole("tab", { name: /Backups, Cloud & PWA/i }).click();
    await expect(page.getByText(/Offline PWA & Local Client Sync/i)).toBeVisible();
    await expect(
      page.getByText(/Dropbox, Google Drive & WebDAV \/ Other Cloud Sync/i)
    ).toBeVisible();

    // PWA Install Guide modal check
    await page.getByRole("button", { name: /Install PWA App/i }).click();
    await expect(page.getByRole("dialog", { name: /Install CoreCapital App/i })).toBeVisible();
    await page.getByRole("button", { name: "Got it" }).click();
    await expect(page.getByRole("dialog", { name: /Install CoreCapital App/i })).toBeHidden();

    // Server Snapshot creation
    await page.getByRole("button", { name: /Create Snapshot/i }).click();
    await expect(page.getByText(/Created server snapshot corecapital-snapshot-/i)).toBeVisible();
    await assertNoHorizontalOverflow(page, "/settings (backups)");

    // Verify Export API endpoints return HTTP 200 and expected formats
    const jsonRes = await page.request.get("/api/export/json");
    expect(jsonRes.status()).toBe(200);
    const jsonBody = await jsonRes.json();
    expect(jsonBody.schemaVersion).toBe("corecapital-v1");

    const txCsvRes = await page.request.get("/api/export/csv?type=transactions");
    expect(txCsvRes.status()).toBe(200);
    expect(await txCsvRes.text()).toContain("Offline Café Test");

    const ledgerCsvRes = await page.request.get("/api/export/csv?type=ledger");
    expect(ledgerCsvRes.status()).toBe(200);
    expect(await ledgerCsvRes.text()).toContain("Transaction_ID");

    const mdReportRes = await page.request.get("/api/export/report?format=md");
    expect(mdReportRes.status()).toBe(200);
    expect(await mdReportRes.text()).toContain("# CoreCapital Financial Report");
  });

  test("9. Tracks Australian ATO Tax Return settings, calculators & asset depreciation on /tax", async () => {
    await page.goto("/tax");
    await expect(
      page.getByRole("heading", { name: /Australian Tax Return \(ATO\)/i })
    ).toBeVisible();
    await assertNoHorizontalOverflow(page, "/tax (estimator)");

    // Enter gross income override, PAYG withheld, and enable full Medicare Levy exemption
    await page.locator("#tax-gross").fill("95000");
    await page.locator("#tax-payg").fill("22000");
    await page.getByLabel("Full Exempt").check();
    await page.getByRole("button", { name: /Save FY .* Settings/i }).click();
    await expect(page.getByText(/tax settings and recalculated estimate/i)).toBeVisible();

    // Switch to Deductions & Calculators tab, set WFH hours and save
    await page.getByRole("tab", { name: /Deductions & Calculators/i }).click();
    const wfhHoursInput = page
      .locator("label", { hasText: /Total WFH Hours in FY/i })
      .locator("..")
      .locator('input[type="number"]');
    await wfhHoursInput.fill("120");
    await page.getByRole("button", { name: /Save Home Office Claim/i }).click();
    await expect(page.getByText(/tax settings and recalculated estimate/i)).toBeVisible();
    await assertNoHorizontalOverflow(page, "/tax (deductions)");

    // Switch to Asset Depreciation tab, add an asset and verify schedule row
    await page.getByRole("tab", { name: /Asset Depreciation/i }).click();
    await page.getByPlaceholder("e.g. MacBook Pro 14-inch").fill("Ergonomic Desk Setup");
    await page.getByPlaceholder("2499.00").fill("1600");
    await page.getByRole("button", { name: /Add Asset/i }).click();
    await expect(page.getByText("Ergonomic Desk Setup")).toBeVisible();
    await assertNoHorizontalOverflow(page, "/tax (assets)");
  });

  test("10. Manages Household shared expenses, DHA shared income & settlement on /household", async () => {
    await page.getByRole("link", { name: "Household", exact: true }).click();
    await expect(page).toHaveURL(/\/household$/);
    await expect(
      page.getByRole("heading", { name: /Household Finance/i })
    ).toBeVisible();
    await expect(page.getByText("Settlement Overview")).toBeVisible();
    await assertNoHorizontalOverflow(page, "/household (entries)");

    // Log a standalone Partner expense (negative outflow) and verify modal is centered in viewport even after scrolling
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.getByRole("button", { name: /Log Household Entry/i }).click();
    const hhModalCard = page.locator(".cc-animate-modal").first();
    await expect(hhModalCard).toBeVisible();
    await page.waitForTimeout(260);
    const modalBox = await hhModalCard.boundingBox();
    const vp = page.viewportSize()!;
    expect(modalBox, "Household modal bounding box should exist").not.toBeNull();
    expect(
      Math.abs(modalBox!.x + modalBox!.width / 2 - vp.width / 2),
      "Modal should be horizontally centered in viewport"
    ).toBeLessThanOrEqual(24);
    expect(
      Math.abs(modalBox!.y + modalBox!.height / 2 - vp.height / 2),
      "Modal should be vertically centered in viewport"
    ).toBeLessThanOrEqual(24);

    await selectOptionContaining(page.locator("#hh-member"), "Partner");
    await page.locator("#hh-amount").fill("220.00");
    await page.locator("#hh-desc").fill("Internet & Water Bill E2E");
    await page.getByRole("button", { name: "Save Entry" }).click();
    await expect(page.getByText("Internet & Water Bill E2E")).toBeVisible();

    // Log shared income (DHA Rent Assistance, positive inflow)
    await page.getByRole("button", { name: /Log Household Entry/i }).click();
    await page.getByRole("button", { name: /Shared Income/i }).click();
    await page.locator("#hh-amount").fill("300.00");
    await page.locator("#hh-desc").fill("DHA RA Top-Up E2E");
    await page.getByRole("button", { name: "Save Entry" }).click();
    await expect(page.getByText("DHA RA Top-Up E2E")).toBeVisible();

    // Switch to Analytics tab and confirm charts mount cleanly
    await page.getByRole("tab", { name: "Analytics" }).click();
    await expect(
      page.getByText("6-Month Spending vs. Shared Income")
    ).toBeVisible();
    await assertNoHorizontalOverflow(page, "/household (analytics)");

    // Switch to Members & Import tab
    await page.getByRole("tab", { name: /Members & Import/i }).click();
    await expect(page.getByText("Import CoreNest Backup (JSON)")).toBeVisible();
    await assertNoHorizontalOverflow(page, "/household (members)");

    // Verify Household CSV export endpoint
    const csvRes = await page.request.get("/api/export/csv?type=household");
    expect(csvRes.status()).toBe(200);
    const csvText = await csvRes.text();
    expect(csvText).toContain("Internet & Water Bill E2E");
    expect(csvText).toContain("-220.00");
    expect(csvText).toContain("DHA RA Top-Up E2E");
    expect(csvText).toContain("300.00");
  });

  test("11. Maps and imports a custom Google Sheets / Excel TSV on /ingest", async () => {
    await page.goto("/ingest");
    await page.getByRole("tab", { name: /Custom Spreadsheet Mapper/i }).click();
    await expect(
      page.getByText(/Custom Spreadsheet Importer/i)
    ).toBeVisible();

    await page.getByRole("button", { name: /Paste Rows/i }).click();
    const customTsv = [
      "Purchase Date\tItem Details\tCost\tBudget Group\tMemo\tShared?",
      "19/10/2026\tPetbarn Supplies E2E\t74.90\tPet Supplies E2E\tDog food bag\tYes",
      "20/10/2026\tHardware Bolts E2E\t18.50\tHousehold & Supplies\tShelf fix\tNo",
    ].join("\n");
    await page.locator("#spreadsheet-paste-input").fill(customTsv);

    // Wait for auto-detected mapping & dry-run preview
    await expect(page.getByText("Map Spreadsheet Columns")).toBeVisible();
    await expect(page.getByText("Pet Supplies E2E").first()).toBeVisible();
    await expect(page.getByText("-$74.90").first()).toBeVisible();

    // Mark as historical import so live account balances stay untouched
    await page.getByLabel(/Historical import/i).check();
    await assertNoHorizontalOverflow(page, "/ingest (custom mapper)");

    await page
      .getByRole("button", { name: /Import Mapped Spreadsheet \(2\)/i })
      .click();
    await expect(page.getByText(/Statement Ingestion Complete!/i)).toBeVisible();
    await expect(page.getByText(/Created 1 new category/i)).toBeVisible();
    await expect(page.getByText(/Linked 1 row\(s\) to Household/i)).toBeVisible();

    // Confirm imported transaction appears on /transactions with Household badge
    await page.goto("/transactions");
    await expect(page.getByText("Petbarn Supplies E2E").first()).toBeVisible();
  });
});
