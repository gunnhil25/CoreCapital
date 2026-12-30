import { describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

import {
  buildHouseholdAnalytics,
  calculateHouseholdSettlement,
  findMatchingUnlinkedHouseholdEntries,
  parseCoreNestBackupJson,
} from "@/lib/household-finance";
import {
  createTransactionAction,
  editTransactionAction,
  getAccountsAction,
  getCategoriesAction,
  getTransactionsAction,
  reverseTransactionAction,
} from "@/actions/transactions";
import {
  createHouseholdEntryAction,
  getHouseholdWorkspaceDataAction,
  toggleTransactionHouseholdShareAction,
} from "@/actions/household";
import { store } from "@/lib/store";

describe("Household Finance (CoreNest Integration)", () => {
  const members = [
    { id: "m-you", name: "You", color: "#6366f1", isSelf: true, isActive: true },
    { id: "m-partner", name: "Partner", color: "#10b981", isSelf: false, isActive: true },
  ];

  it("calculates settlement balances with CoreCapital signs (income +, expense -)", () => {
    // You pay $1,000 rent (-1000) and receive $400 DHA Rent Assistance (+400).
    // Net household cost = -600; target share = -300 each.
    // Your net cash flow = -600 -> gets back +300.
    // Partner net cash flow = 0 -> owes -300.
    const result = calculateHouseholdSettlement(members, [
      {
        id: "e1",
        memberId: "m-you",
        entryType: "expense",
        amount: -1000,
        date: "2026-10-01",
        status: "active",
      },
      {
        id: "e2",
        memberId: "m-you",
        entryType: "income",
        amount: 400,
        date: "2026-10-02",
        status: "active",
      },
    ]);

    expect(result.totalExpenses).toBe(-1000);
    expect(result.totalIncome).toBe(400);
    expect(result.householdNetCashFlow).toBe(-600);
    expect(result.targetSharePerMember).toBe(-300);

    const you = result.memberSummaries.find((m) => m.memberId === "m-you")!;
    const partner = result.memberSummaries.find((m) => m.memberId === "m-partner")!;
    expect(you.settlementDelta).toBe(300);
    expect(partner.settlementDelta).toBe(-300);
    expect(result.suggestedTransfers).toEqual([
      {
        fromMemberId: "m-partner",
        fromMemberName: "Partner",
        toMemberId: "m-you",
        toMemberName: "You",
        amount: 300,
      },
    ]);
  });

  it("handles settlement transfers without altering household spending or income totals", () => {
    const result = calculateHouseholdSettlement(members, [
      {
        id: "e1",
        memberId: "m-you",
        entryType: "expense",
        amount: -1000,
        date: "2026-10-01",
        status: "active",
      },
      {
        id: "e2",
        memberId: "m-you",
        entryType: "income",
        amount: 400,
        date: "2026-10-02",
        status: "active",
      },
      {
        id: "s1",
        memberId: "m-partner",
        recipientMemberId: "m-you",
        entryType: "settlement",
        amount: -300,
        date: "2026-10-05",
        status: "active",
      },
    ]);

    expect(result.householdNetCashFlow).toBe(-600);
    expect(result.targetSharePerMember).toBe(-300);
    expect(result.memberSummaries.every((m) => m.settlementDelta === 0)).toBe(true);
    expect(result.suggestedTransfers).toEqual([]);
  });

  it("builds analytics excluding settlement transfers", () => {
    const analytics = buildHouseholdAnalytics([
      {
        id: "e1",
        memberId: "m-you",
        entryType: "expense",
        amount: -800,
        date: "2026-10-01",
        status: "active",
        categoryName: "Rent",
        categoryColor: "#6366f1",
      },
      {
        id: "e2",
        memberId: "m-you",
        entryType: "income",
        amount: 350,
        date: "2026-10-02",
        status: "active",
        categoryName: "DHA RA",
        categoryColor: "#10b981",
      },
      {
        id: "s1",
        memberId: "m-partner",
        recipientMemberId: "m-you",
        entryType: "settlement",
        amount: -225,
        date: "2026-10-05",
        status: "active",
        categoryName: "Settlement",
      },
    ]);

    expect(analytics.totalExpenseMagnitude).toBe(800);
    expect(analytics.totalIncomeMagnitude).toBe(350);
    expect(analytics.expenseCategories).toHaveLength(1);
    expect(analytics.expenseCategories[0].name).toBe("Rent");
  });

  it("inverts legacy CoreNest JSON backup signs into CoreCapital convention", () => {
    const legacyJson = JSON.stringify({
      schema_version: "corenest-v1",
      members: ["Nick", "Partner"],
      categories: [{ name: "Rent", color: "#6366f1" }],
      expenses: [
        {
          id: 1,
          desc: "Weekly Rent",
          amount: 1000, // legacy positive expense
          payer: "Nick",
          category: "Rent",
          date: "2026-10-10T12:00:00.000Z",
        },
        {
          id: 2,
          desc: "DHA Rent Assistance",
          amount: -400, // legacy negative income
          payer: "Nick",
          category: "Rent Assistance",
          date: "2026-10-12T12:00:00.000Z",
        },
      ],
    });

    const parsed = parseCoreNestBackupJson(legacyJson);
    expect(parsed.members).toEqual(["Nick", "Partner"]);
    expect(parsed.entries).toHaveLength(2);
    expect(parsed.entries[0]).toMatchObject({
      date: "2026-10-10",
      amount: -1000,
      entryType: "expense",
      payer: "Nick",
    });
    expect(parsed.entries[1]).toMatchObject({
      date: "2026-10-12",
      amount: 400,
      entryType: "income",
      payer: "Nick",
    });
  });

  it("detects unlinked household entries within ±3 days to prevent duplicate linking", () => {
    const matches = findMatchingUnlinkedHouseholdEntries(
      { date: "2026-10-12", amount: -200 },
      [
        {
          id: "hh-1",
          memberId: "m-you",
          entryType: "expense",
          amount: -200,
          date: "2026-10-10",
          description: "Electricity Bill",
          linkedTransactionId: null,
          status: "active",
        },
        {
          id: "hh-far",
          memberId: "m-you",
          entryType: "expense",
          amount: -200,
          date: "2026-09-20",
          description: "Old Electricity Bill",
          linkedTransactionId: null,
          status: "active",
        },
      ],
      { memberId: "m-you", dayWindow: 3 }
    );

    expect(matches).toHaveLength(1);
    expect(matches[0].id).toBe("hh-1");
  });

  it("links transactions without duplication and syncs edits & reversals automatically", async () => {
    const [accounts, categories, hhMembers] = await Promise.all([
      getAccountsAction(),
      getCategoriesAction(),
      store.getHouseholdMembers(),
    ]);
    const selfMember = hhMembers.find((m) => m.isSelf)!;

    const beforeTxs = await getTransactionsAction();
    const createRes = await createTransactionAction({
      accountId: accounts[0].id,
      date: "2026-10-20",
      amount: -250,
      cleanDescription: "Origin Energy Household Test",
      categoryId: categories[0].id,
      shareInHousehold: true,
      householdMemberId: selfMember.id,
    });
    expect(createRes.success).toBe(true);
    const txId = createRes.transaction!.id;

    // Personal ledger should have EXACTLY 1 new row (no duplicate)
    const afterTxs = await getTransactionsAction();
    expect(afterTxs.length).toBe(beforeTxs.length + 1);

    // Sharing again must be idempotent (update in place, not duplicate)
    const reShare = await toggleTransactionHouseholdShareAction({
      transactionId: txId,
      share: true,
      memberId: selfMember.id,
    });
    expect(reShare.success).toBe(true);

    let ws = await getHouseholdWorkspaceDataAction();
    const linkedMatches = ws.entries.filter((e) => e.linkedTransactionId === txId);
    expect(linkedMatches).toHaveLength(1);
    expect(parseFloat(linkedMatches[0].amount)).toBe(-250);

    // Editing the linked bank transaction updates the linked household entry seamlessly
    const editRes = await editTransactionAction({
      transactionId: txId,
      accountId: accounts[0].id,
      date: "2026-10-21",
      amount: -275,
      cleanDescription: "Origin Energy Adjusted",
      categoryId: categories[0].id,
      shareInHousehold: true,
      householdMemberId: selfMember.id,
      editReason: "Corrected bill amount",
    });
    expect(editRes.success).toBe(true);
    const newTxId = editRes.transaction!.id;

    ws = await getHouseholdWorkspaceDataAction();
    const updatedLink = ws.entries.find((e) => e.linkedTransactionId === newTxId);
    expect(updatedLink).toBeDefined();
    expect(parseFloat(updatedLink!.amount)).toBe(-275);
    expect(updatedLink!.description).toBe("Origin Energy Adjusted");

    // Reversing the bank transaction automatically marks the linked household entry reversed
    const revRes = await reverseTransactionAction(newTxId, "Refunded bill");
    expect(revRes.success).toBe(true);

    ws = await getHouseholdWorkspaceDataAction();
    expect(ws.entries.find((e) => e.linkedTransactionId === newTxId)).toBeUndefined();
    const allWithReversed = await store.getHouseholdEntries(undefined, {
      includeReversed: true,
    });
    const revEntry = allWithReversed.find((e) => e.id === updatedLink!.id);
    expect(revEntry?.status).toBe("reversed");
    expect(revEntry?.linkedTransactionId).toBeNull();
  });

  it("can log a standalone partner expense without touching personal transactions", async () => {
    const beforeTxs = await getTransactionsAction();
    const hhMembers = await store.getHouseholdMembers();
    const partner = hhMembers.find((m) => !m.isSelf)!;

    const addRes = await createHouseholdEntryAction({
      memberId: partner.id,
      entryType: "expense",
      amount: -180,
      date: "2026-10-22",
      description: "Coles Weekly Shop (Partner)",
    });
    expect(addRes.success).toBe(true);
    expect(parseFloat(addRes.entry!.amount)).toBe(-180);
    expect(addRes.entry!.linkedTransactionId).toBeNull();

    const afterTxs = await getTransactionsAction();
    expect(afterTxs.length).toBe(beforeTxs.length);
  });
});
