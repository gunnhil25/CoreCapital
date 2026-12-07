import { NextResponse } from "next/server";
import {
  generateFinancialReportHtml,
  generateFinancialReportMarkdown,
} from "@/lib/backup-engine";
import { store } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const userId = await store.getVerifiedSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const format = url.searchParams.get("format") === "md" ? "md" : "html";

  const [user, accounts, budgets, subscriptions, transactions, propertyGoal] = await Promise.all([
    store.getUserById(userId),
    store.getAllAccounts(userId),
    store.getBudgets(userId),
    store.getSubscriptions(userId),
    store.getTransactions(undefined, userId),
    store.getPropertyGoalConfig(userId),
  ]);

  const dateTag = new Date().toISOString().slice(0, 10);
  const params = {
    userName: user?.name || "CoreCapital User",
    baseCurrency: user?.baseCurrency || "AUD",
    accounts,
    budgets,
    subscriptions,
    transactions,
    propertyGoal,
  };

  if (format === "md") {
    const md = generateFinancialReportMarkdown(params);
    return new NextResponse(md, {
      status: 200,
      headers: {
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": `attachment; filename="corecapital-report-${dateTag}.md"`,
      },
    });
  }

  const html = generateFinancialReportHtml(params);
  return new NextResponse(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Disposition": `attachment; filename="corecapital-report-${dateTag}.html"`,
    },
  });
}
