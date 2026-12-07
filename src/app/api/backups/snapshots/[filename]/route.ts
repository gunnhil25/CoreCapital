import { NextResponse } from "next/server";
import { readServerSnapshot } from "@/lib/backup-engine";
import { store } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ filename: string }> }
) {
  const userId = await store.getVerifiedSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { filename } = await context.params;
  const payload = await readServerSnapshot(userId, filename);
  if (!payload) {
    return NextResponse.json({ error: "Snapshot not found" }, { status: 404 });
  }

  return new NextResponse(JSON.stringify(payload, null, 2), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}
