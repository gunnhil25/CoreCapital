import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import type { OfflineSyncMutation } from "@/lib/backup-engine";
import { store } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const userId = await store.getVerifiedSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = (await request.json()) as { mutations?: OfflineSyncMutation[] };
    if (!body || !Array.isArray(body.mutations)) {
      return NextResponse.json({ error: "Invalid sync payload." }, { status: 400 });
    }

    const result = await store.applySyncMutations(body.mutations, userId);
    if (result.syncedIds.length > 0) {
      revalidatePath("/");
      revalidatePath("/transactions");
      revalidatePath("/budgets");
      revalidatePath("/accounts");
      revalidatePath("/property-goals");
      revalidatePath("/tax");
    }
    return NextResponse.json({ ok: true, ...result }, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Sync failed." },
      { status: 500 }
    );
  }
}
