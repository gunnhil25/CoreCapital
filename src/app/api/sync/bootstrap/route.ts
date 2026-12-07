import { NextResponse } from "next/server";
import { store } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function GET() {
  const userId = await store.getVerifiedSessionUserId();
  if (!userId) {
    return NextResponse.json(
      {
        authenticated: false,
        syncedAt: null,
        baseCurrency: "AUD",
        accounts: [],
        categories: [],
      },
      { status: 200 }
    );
  }

  const [user, accounts, categories] = await Promise.all([
    store.getUserById(userId),
    store.getAccounts(userId),
    store.getCategories(userId),
  ]);

  return NextResponse.json({
    authenticated: true,
    syncedAt: new Date().toISOString(),
    baseCurrency: user?.baseCurrency || "AUD",
    accounts,
    categories,
  });
}
