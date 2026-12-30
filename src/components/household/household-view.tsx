"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  PieChart,
  Pie,
  Cell,
} from "recharts";
import {
  AlertCircle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  CheckCircle2,
  Download,
  Handshake,
  Link2,
  Pencil,
  Plus,
  Search,
  Trash2,
  Unlink,
  Upload,
  Users,
  X,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { ModalPortal } from "@/components/ui/modal-portal";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatCurrency, formatDate } from "@/lib/utils";
import { sortAndFlattenCategories } from "@/lib/category-utils";
import { findMatchingUnlinkedTransactions } from "@/lib/household-finance";
import {
  addHouseholdMemberAction,
  createHouseholdEntryAction,
  deleteHouseholdEntryAction,
  deleteHouseholdMemberAction,
  getHouseholdWorkspaceDataAction,
  importCoreNestJsonAction,
  reorderHouseholdMembersAction,
  toggleTransactionHouseholdShareAction,
  updateHouseholdEntryAction,
  updateHouseholdMemberAction,
  type HouseholdWorkspaceData,
} from "@/actions/household";
import type {
  HouseholdEntryRecord,
  HouseholdEntryType,
  HouseholdMemberRecord,
} from "@/lib/store/types";

const SELECT_CLS =
  "w-full h-9 rounded-lg border border-input bg-background text-foreground px-3 text-xs shadow-sm focus:outline-none focus:ring-1 focus:ring-ring";

const MEMBER_COLOR_SWATCHES = [
  "#6366f1",
  "#10b981",
  "#0ea5e9",
  "#f59e0b",
  "#ec4899",
  "#8b5cf6",
  "#14b8a6",
  "#f97316",
];

type SortKey = "date_desc" | "date_asc" | "amount_desc" | "amount_asc" | "member_asc";

function getTodayLocalIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

export function HouseholdView({ initialData }: { initialData: HouseholdWorkspaceData }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [mounted, setMounted] = useState(false);

  const [data, setData] = useState<HouseholdWorkspaceData>(initialData);
  const [activeTab, setActiveTab] = useState<"entries" | "analytics" | "members">("entries");
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(
    null
  );

  // Filters
  const [search, setSearch] = useState("");
  const [filterMember, setFilterMember] = useState("all");
  const [filterCategory, setFilterCategory] = useState("all");
  const [filterType, setFilterType] = useState<
    "all" | "expense" | "income" | "settlement" | "linked" | "standalone"
  >("all");
  const [periodPreset, setPeriodPreset] = useState<
    "all" | "this_month" | "last_month" | "this_fy"
  >("all");
  const [sortBy, setSortBy] = useState<SortKey>("date_desc");

  // Entry Modal
  const [entryModalMode, setEntryModalMode] = useState<"create" | "edit" | null>(null);
  const [editingEntry, setEditingEntry] = useState<HouseholdEntryRecord | null>(null);
  const [entryType, setEntryType] = useState<HouseholdEntryType>("expense");
  const [entryMemberId, setEntryMemberId] = useState(
    initialData.members.find((m) => m.isSelf)?.id || initialData.members[0]?.id || ""
  );
  const [entryRecipientId, setEntryRecipientId] = useState(
    initialData.members.find((m) => !m.isSelf)?.id || initialData.members[0]?.id || ""
  );
  const [entryAmount, setEntryAmount] = useState("");
  const [entryDate, setEntryDate] = useState(getTodayLocalIso);
  const [entryCategoryId, setEntryCategoryId] = useState("");
  const [entryDesc, setEntryDesc] = useState("");
  const [entryNotes, setEntryNotes] = useState("");
  const [entryModalError, setEntryModalError] = useState<string | null>(null);

  // Link Existing Bank Transaction Modal
  const [linkModalOpen, setLinkModalOpen] = useState(false);
  const [linkSearch, setLinkSearch] = useState("");
  const [linkMemberId, setLinkMemberId] = useState(
    initialData.members.find((m) => m.isSelf)?.id || initialData.members[0]?.id || ""
  );
  const [linkAsSettlement, setLinkAsSettlement] = useState(false);

  // Member Form
  const [newMemberName, setNewMemberName] = useState("");
  const [newMemberColor, setNewMemberColor] = useState("#0ea5e9");
  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [editingMemberName, setEditingMemberName] = useState("");

  // CoreNest JSON Import
  const [importJsonText, setImportJsonText] = useState("");
  const [importMode, setImportMode] = useState<"merge" | "replace">("merge");

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!entryModalMode && !linkModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setEntryModalMode(null);
        setEditingEntry(null);
        setLinkModalOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [entryModalMode, linkModalOpen]);

  const fmt = (val: number) => formatCurrency(val, data.baseCurrency);
  const fmtSigned = (val: number) => {
    if (Math.abs(val) < 0.005) return fmt(0);
    return val > 0 ? `+${fmt(val)}` : fmt(val);
  };

  const orderedCategories = useMemo(
    () => sortAndFlattenCategories(data.categories),
    [data.categories]
  );

  const selfMember = useMemo(
    () => data.members.find((m) => m.isSelf) || data.members[0],
    [data.members]
  );

  const refreshData = async () => {
    const fresh = await getHouseholdWorkspaceDataAction();
    setData(fresh);
    router.refresh();
  };

  const periodRange = useMemo(() => {
    if (periodPreset === "all") return { from: "", to: "" };
    const now = new Date();
    const iso = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
        d.getDate()
      ).padStart(2, "0")}`;
    if (periodPreset === "this_month") {
      return {
        from: iso(new Date(now.getFullYear(), now.getMonth(), 1)),
        to: iso(new Date(now.getFullYear(), now.getMonth() + 1, 0)),
      };
    }
    if (periodPreset === "last_month") {
      return {
        from: iso(new Date(now.getFullYear(), now.getMonth() - 1, 1)),
        to: iso(new Date(now.getFullYear(), now.getMonth(), 0)),
      };
    }
    const fyStartYear = now.getMonth() >= 6 ? now.getFullYear() : now.getFullYear() - 1;
    return { from: `${fyStartYear}-07-01`, to: `${fyStartYear + 1}-06-30` };
  }, [periodPreset]);

  const filteredEntries = useMemo(() => {
    const list = data.entries.filter((e) => {
      if (filterMember !== "all" && e.memberId !== filterMember && e.recipientMemberId !== filterMember) {
        return false;
      }
      if (filterCategory !== "all" && e.categoryId !== filterCategory && e.categoryName !== filterCategory) {
        return false;
      }
      if (filterType === "expense" && e.entryType !== "expense") return false;
      if (filterType === "income" && e.entryType !== "income") return false;
      if (filterType === "settlement" && e.entryType !== "settlement") return false;
      if (filterType === "linked" && !e.linkedTransactionId) return false;
      if (filterType === "standalone" && Boolean(e.linkedTransactionId)) return false;
      if (periodRange.from && e.date < periodRange.from) return false;
      if (periodRange.to && e.date > periodRange.to) return false;

      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const fields = [
          e.description,
          e.notes || "",
          e.memberName || "",
          e.recipientMemberName || "",
          e.categoryName || "",
          e.amount,
        ];
        if (!fields.some((f) => f.toLowerCase().includes(q))) return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      switch (sortBy) {
        case "date_asc":
          return a.date !== b.date
            ? a.date.localeCompare(b.date)
            : a.createdAt.localeCompare(b.createdAt);
        case "amount_desc":
          return (parseFloat(b.amount) || 0) - (parseFloat(a.amount) || 0);
        case "amount_asc":
          return (parseFloat(a.amount) || 0) - (parseFloat(b.amount) || 0);
        case "member_asc":
          return (a.memberName || "").localeCompare(b.memberName || "");
        case "date_desc":
        default:
          return a.date !== b.date
            ? b.date.localeCompare(a.date)
            : b.createdAt.localeCompare(a.createdAt);
      }
    });
  }, [data.entries, filterMember, filterCategory, filterType, periodRange, search, sortBy]);

  const distinctCategories = useMemo(() => {
    const seen = new Map<string, string>();
    for (const e of data.entries) {
      const key = e.categoryId || e.categoryName || "Uncategorized";
      if (!seen.has(key)) seen.set(key, e.categoryName || "Uncategorized");
    }
    return Array.from(seen.entries()).map(([value, label]) => ({ value, label }));
  }, [data.entries]);

  const openCreateEntryModal = (preset?: {
    type?: HouseholdEntryType;
    memberId?: string;
    recipientMemberId?: string;
    amount?: string;
    description?: string;
  }) => {
    setEntryModalError(null);
    setEditingEntry(null);
    const defaultMember = preset?.memberId || selfMember?.id || data.members[0]?.id || "";
    const otherMember =
      preset?.recipientMemberId ||
      data.members.find((m) => m.id !== defaultMember)?.id ||
      defaultMember;
    setEntryType(preset?.type || "expense");
    setEntryMemberId(defaultMember);
    setEntryRecipientId(otherMember);
    setEntryAmount(preset?.amount || "");
    setEntryDate(getTodayLocalIso());
    setEntryCategoryId(orderedCategories[0]?.id || "");
    setEntryDesc(preset?.description || "");
    setEntryNotes("");
    setEntryModalMode("create");
  };

  const openEditEntryModal = (entry: HouseholdEntryRecord) => {
    setEntryModalError(null);
    setEditingEntry(entry);
    setEntryType(entry.entryType);
    setEntryMemberId(entry.memberId);
    setEntryRecipientId(
      entry.recipientMemberId ||
        data.members.find((m) => m.id !== entry.memberId)?.id ||
        entry.memberId
    );
    setEntryAmount(Math.abs(parseFloat(entry.amount) || 0).toFixed(2));
    setEntryDate(entry.date);
    setEntryCategoryId(entry.categoryId || "");
    setEntryDesc(entry.description);
    setEntryNotes(entry.notes || "");
    setEntryModalMode("edit");
  };

  // Live anti-duplicate matcher when adding a standalone entry for "self"
  const potentialBankMatches = useMemo(() => {
    if (entryModalMode !== "create" || entryType === "settlement") return [];
    const selectedMember = data.members.find((m) => m.id === entryMemberId);
    if (!selectedMember?.isSelf) return [];
    const amt = parseFloat(entryAmount);
    if (!Number.isFinite(amt) || amt <= 0 || !entryDate) return [];
    const signedCandidate = entryType === "income" ? Math.abs(amt) : -Math.abs(amt);
    return findMatchingUnlinkedTransactions(
      { date: entryDate, amount: signedCandidate },
      data.unlinkedTransactions,
      new Set(),
      { dayWindow: 3 }
    );
  }, [
    entryModalMode,
    entryType,
    entryMemberId,
    entryAmount,
    entryDate,
    data.members,
    data.unlinkedTransactions,
  ]);

  const handleSaveEntry = (e: React.FormEvent) => {
    e.preventDefault();
    setEntryModalError(null);
    const numAmt = parseFloat(entryAmount);
    if (!Number.isFinite(numAmt) || numAmt <= 0) {
      setEntryModalError("Please enter a valid positive amount.");
      return;
    }
    if (!entryMemberId) {
      setEntryModalError("Please select a household member.");
      return;
    }
    if (!entryDesc.trim()) {
      setEntryModalError("Please enter a description.");
      return;
    }
    if (entryType === "settlement" && entryRecipientId === entryMemberId) {
      setEntryModalError("Sender and recipient must be different members.");
      return;
    }

    const signedAmt = entryType === "income" ? Math.abs(numAmt) : -Math.abs(numAmt);
    const cat = data.categories.find((c) => c.id === entryCategoryId);

    startTransition(async () => {
      if (entryModalMode === "edit" && editingEntry) {
        const res = await updateHouseholdEntryAction({
          id: editingEntry.id,
          memberId: entryMemberId,
          recipientMemberId: entryType === "settlement" ? entryRecipientId : null,
          categoryId: entryCategoryId || null,
          categoryNameFallback: cat?.name || editingEntry.categoryNameFallback || null,
          entryType,
          amount: signedAmt,
          date: entryDate,
          description: entryDesc.trim(),
          notes: entryNotes.trim() || null,
        });
        if (!res.success) {
          setEntryModalError(res.error || "Failed to update entry.");
          return;
        }
        await refreshData();
        setEntryModalMode(null);
        setEditingEntry(null);
        setMessage({ type: "success", text: "Household entry updated." });
        return;
      }

      const res = await createHouseholdEntryAction({
        memberId: entryMemberId,
        recipientMemberId: entryType === "settlement" ? entryRecipientId : null,
        categoryId: entryCategoryId || null,
        categoryNameFallback: cat?.name || (entryType === "settlement" ? "Settlement" : "Other"),
        entryType,
        amount: signedAmt,
        date: entryDate,
        description: entryDesc.trim(),
        notes: entryNotes.trim() || null,
      });
      if (!res.success) {
        setEntryModalError(res.error || "Failed to add entry.");
        return;
      }
      await refreshData();
      setEntryModalMode(null);
      setMessage({
        type: "success",
        text:
          entryType === "settlement"
            ? "Settlement transfer recorded."
            : entryType === "income"
              ? `Shared income (${fmtSigned(signedAmt)}) recorded.`
              : `Household expense (${fmtSigned(signedAmt)}) recorded.`,
      });
    });
  };

  const handleLinkBankTx = (txId: string, skipMatchCheck = false) => {
    setMessage(null);
    startTransition(async () => {
      const res = await toggleTransactionHouseholdShareAction({
        transactionId: txId,
        share: true,
        memberId: linkMemberId || selfMember?.id,
        entryType: linkAsSettlement ? "settlement" : "auto",
        skipMatchCheck,
      });
      if (!res.success) {
        setMessage({ type: "error", text: res.error || "Failed to link transaction." });
        return;
      }
      if (res.potentialDuplicateMatch) {
        const match = res.potentialDuplicateMatch;
        const adoptRes = await toggleTransactionHouseholdShareAction({
          transactionId: txId,
          share: true,
          memberId: linkMemberId || selfMember?.id,
          adoptEntryId: match.id,
        });
        if (adoptRes.success) {
          await refreshData();
          setLinkModalOpen(false);
          setEntryModalMode(null);
          setMessage({
            type: "success",
            text: `Linked bank transaction to existing "${match.description}" entry (no duplicate created).`,
          });
        }
        return;
      }
      await refreshData();
      setLinkModalOpen(false);
      setEntryModalMode(null);
      setMessage({ type: "success", text: "Bank transaction linked to Household." });
    });
  };

  const handleDeleteEntry = (entry: HouseholdEntryRecord) => {
    setMessage(null);
    startTransition(async () => {
      const res = await deleteHouseholdEntryAction(entry.id);
      if (!res.success) {
        setMessage({ type: "error", text: res.error || "Failed to remove entry." });
        return;
      }
      await refreshData();
      setMessage({
        type: "success",
        text: entry.linkedTransactionId
          ? `Unlinked "${entry.description}" from Household (your bank transaction remains intact).`
          : `Deleted "${entry.description}".`,
      });
    });
  };

  const handleAddMember = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMemberName.trim()) return;
    setMessage(null);
    startTransition(async () => {
      const res = await addHouseholdMemberAction({
        name: newMemberName.trim(),
        color: newMemberColor,
      });
      if (!res.success) {
        setMessage({ type: "error", text: res.error || "Failed to add member." });
        return;
      }
      setNewMemberName("");
      await refreshData();
      setMessage({ type: "success", text: `Added member "${res.member?.name}".` });
    });
  };

  const handleSaveMemberRename = (member: HouseholdMemberRecord) => {
    if (!editingMemberName.trim()) return;
    startTransition(async () => {
      const res = await updateHouseholdMemberAction({
        id: member.id,
        name: editingMemberName.trim(),
      });
      if (!res.success) {
        setMessage({ type: "error", text: res.error || "Failed to rename member." });
        return;
      }
      setEditingMemberId(null);
      await refreshData();
    });
  };

  const handleMoveMember = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= data.members.length) return;
    const reordered = [...data.members];
    const [item] = reordered.splice(index, 1);
    reordered.splice(target, 0, item);
    startTransition(async () => {
      await reorderHouseholdMembersAction(reordered.map((m) => m.id));
      await refreshData();
    });
  };

  const handleDeleteMember = (member: HouseholdMemberRecord) => {
    setMessage(null);
    startTransition(async () => {
      const res = await deleteHouseholdMemberAction(member.id);
      if (!res.success) {
        setMessage({ type: "error", text: res.error || "Failed to delete member." });
        return;
      }
      await refreshData();
      setMessage({ type: "success", text: `Removed member "${member.name}".` });
    });
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setImportJsonText(text);
  };

  const handleImportCoreNest = () => {
    if (!importJsonText.trim()) {
      setMessage({ type: "error", text: "Paste or upload a CoreNest JSON backup first." });
      return;
    }
    setMessage(null);
    startTransition(async () => {
      const res = await importCoreNestJsonAction(importJsonText, importMode);
      if (!res.success) {
        setMessage({ type: "error", text: res.error || "Import failed." });
        return;
      }
      setImportJsonText("");
      await refreshData();
      setMessage({
        type: "success",
        text: `Imported ${res.importedEntries} household entries and ${res.importedMembers} new member(s) from CoreNest (signs converted to CoreCapital format).`,
      });
    });
  };

  const filteredUnlinkedTxs = useMemo(() => {
    const q = linkSearch.trim().toLowerCase();
    return data.unlinkedTransactions.filter((tx) => {
      if (!q) return true;
      return (
        tx.cleanDescription.toLowerCase().includes(q) ||
        (tx.merchant || "").toLowerCase().includes(q) ||
        (tx.accountName || "").toLowerCase().includes(q) ||
        tx.amount.toLowerCase().includes(q)
      );
    });
  }, [data.unlinkedTransactions, linkSearch]);

  const { settlement, analytics } = data;

  return (
    <div className="space-y-6 cc-animate-in">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight flex items-center gap-2.5">
            <Users className="h-7 w-7 text-indigo-500" />
            Household Finance
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Shared rent, bills, groceries, and shared income (e.g. DHA Rent Assistance) — linked to your ledger without duplicates.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" asChild className="gap-1.5">
            <a href="/api/export/csv?type=household">
              <Download className="h-4 w-4" />
              Export CSV
            </a>
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setLinkSearch("");
              setLinkMemberId(selfMember?.id || data.members[0]?.id || "");
              setLinkAsSettlement(false);
              setLinkModalOpen(true);
            }}
            className="gap-1.5"
          >
            <Link2 className="h-4 w-4" />
            Link Bank Tx
          </Button>
          <Button
            size="sm"
            onClick={() => openCreateEntryModal()}
            className="gap-1.5 shadow-sm"
          >
            <Plus className="h-4 w-4" />
            Log Household Entry
          </Button>
        </div>
      </div>

      {message && (
        <div
          className={`p-3 rounded-lg border text-xs flex items-center justify-between gap-2 ${
            message.type === "success"
              ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
              : "bg-destructive/10 border-destructive/30 text-destructive"
          }`}
        >
          <div className="flex items-center gap-2">
            {message.type === "success" ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" />
            )}
            <span>{message.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setMessage(null)}
            className="text-muted-foreground hover:text-foreground"
            aria-label="Dismiss notification"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* KPI Summary Strip (CoreCapital Sign Convention: income +, expense -) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Card className="border-border/60">
          <CardContent className="p-4 space-y-1">
            <span className="text-[11px] text-muted-foreground block">Household Net</span>
            <span
              className={`text-xl font-bold font-mono ${
                settlement.householdNetCashFlow >= 0
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-foreground"
              }`}
            >
              {fmtSigned(settlement.householdNetCashFlow)}
            </span>
            <span className="text-[10px] text-muted-foreground block">
              {settlement.activeEntryCount} active entries (excludes settlements)
            </span>
          </CardContent>
        </Card>

        <Card className="border-border/60">
          <CardContent className="p-4 space-y-1">
            <span className="text-[11px] text-muted-foreground block">Shared Spending</span>
            <span className="text-xl font-bold font-mono text-foreground">
              {fmtSigned(settlement.totalExpenses)}
            </span>
            <span className="text-[10px] text-muted-foreground block">
              Negative outflows (-)
            </span>
          </CardContent>
        </Card>

        <Card className="border-border/60">
          <CardContent className="p-4 space-y-1">
            <span className="text-[11px] text-muted-foreground block">Shared Income</span>
            <span className="text-xl font-bold font-mono text-emerald-600 dark:text-emerald-400">
              {fmtSigned(settlement.totalIncome)}
            </span>
            <span className="text-[10px] text-muted-foreground block">
              Positive inflows (+) e.g. DHA RA
            </span>
          </CardContent>
        </Card>

        <Card className="border-border/60">
          <CardContent className="p-4 space-y-1">
            <span className="text-[11px] text-muted-foreground block">Target Equal Share</span>
            <span className="text-xl font-bold font-mono text-indigo-600 dark:text-indigo-400">
              {fmtSigned(settlement.targetSharePerMember)}
            </span>
            <span className="text-[10px] text-muted-foreground block">
              Per member ({settlement.memberSummaries.length} active)
            </span>
          </CardContent>
        </Card>
      </div>

      {/* Settlement Overview Panel */}
      <Card className="border-border/60">
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Handshake className="h-4 w-4 text-indigo-500" />
            Settlement Overview
          </CardTitle>
          <CardDescription className="text-xs">
            Positive balance (+): ahead / gets back. Negative balance (-): behind / owes the household.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {settlement.memberSummaries.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              Add household members in the Members &amp; Import tab to start tracking splits.
            </p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {settlement.memberSummaries.map((ms) => {
                const isAhead = ms.settlementDelta > 0.01;
                const isBehind = ms.settlementDelta < -0.01;
                return (
                  <div
                    key={ms.memberId}
                    className="p-3.5 rounded-xl border border-border/70 bg-muted/20 flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className="h-9 w-9 rounded-full flex items-center justify-center text-white font-bold text-sm shrink-0"
                        style={{ backgroundColor: ms.color }}
                      >
                        {ms.memberName.charAt(0).toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold text-sm truncate">{ms.memberName}</span>
                          {ms.isSelf && (
                            <Badge variant="outline" className="text-[10px] px-1.5 py-0">
                              You
                            </Badge>
                          )}
                        </div>
                        <p className="text-[11px] text-muted-foreground font-mono truncate">
                          Paid {fmtSigned(ms.expensesPaid)} · In {fmtSigned(ms.incomeReceived)} · Net{" "}
                          {fmtSigned(ms.netCashFlow)}
                        </p>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      {isAhead ? (
                        <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30 font-mono text-xs">
                          Gets back {fmtSigned(ms.settlementDelta)}
                        </Badge>
                      ) : isBehind ? (
                        <Badge className="bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30 font-mono text-xs">
                          Owes {fmtSigned(ms.settlementDelta)}
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="font-mono text-xs">
                          Settled up
                        </Badge>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {settlement.suggestedTransfers.length > 0 && (
            <div className="pt-3 border-t space-y-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Suggested Settlement Transfers
              </span>
              <div className="flex flex-col gap-2">
                {settlement.suggestedTransfers.map((tr, idx) => (
                  <div
                    key={`${tr.fromMemberId}-${tr.toMemberId}-${idx}`}
                    className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg bg-indigo-500/10 border border-indigo-500/20 text-xs"
                  >
                    <div className="flex items-center gap-2 font-medium">
                      <span>{tr.fromMemberName}</span>
                      <ArrowRight className="h-3.5 w-3.5 text-indigo-500" />
                      <span>{tr.toMemberName}</span>
                      <span className="font-mono font-bold text-indigo-600 dark:text-indigo-400">
                        {fmt(tr.amount)}
                      </span>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs gap-1"
                      onClick={() =>
                        openCreateEntryModal({
                          type: "settlement",
                          memberId: tr.fromMemberId,
                          recipientMemberId: tr.toMemberId,
                          amount: tr.amount.toFixed(2),
                          description: `Settlement: ${tr.fromMemberName} to ${tr.toMemberName}`,
                        })
                      }
                    >
                      <Handshake className="h-3.5 w-3.5" />
                      Settle Up
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Tabs */}
      <Tabs
        value={activeTab}
        onValueChange={(v) => setActiveTab(v as "entries" | "analytics" | "members")}
        className="space-y-4"
      >
        <TabsList className="bg-muted/60 p-1">
          <TabsTrigger value="entries" className="text-xs gap-2">
            Transactions &amp; Split
            <Badge variant="secondary" className="text-[10px] font-mono px-1.5 py-0">
              {data.entries.length}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="analytics" className="text-xs">
            Analytics
          </TabsTrigger>
          <TabsTrigger value="members" className="text-xs">
            Members &amp; Import
          </TabsTrigger>
        </TabsList>

        {/* TAB 1: TRANSACTIONS & SPLIT */}
        <TabsContent value="entries" className="space-y-4">
          <Card className="border-border/60">
            <CardContent className="p-4 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                <div className="relative">
                  <Search className="h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    placeholder="Search description, member, notes..."
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="pl-9 h-9 text-xs"
                  />
                </div>

                <select
                  aria-label="Filter by household member"
                  value={filterMember}
                  onChange={(e) => setFilterMember(e.target.value)}
                  className={SELECT_CLS}
                >
                  <option value="all">All Members</option>
                  {data.members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Filter by household category"
                  value={filterCategory}
                  onChange={(e) => setFilterCategory(e.target.value)}
                  className={SELECT_CLS}
                >
                  <option value="all">All Categories</option>
                  {distinctCategories.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Filter by entry type"
                  value={filterType}
                  onChange={(e) =>
                    setFilterType(
                      e.target.value as
                        | "all"
                        | "expense"
                        | "income"
                        | "settlement"
                        | "linked"
                        | "standalone"
                    )
                  }
                  className={SELECT_CLS}
                >
                  <option value="all">All Types</option>
                  <option value="expense">Expenses (-)</option>
                  <option value="income">Shared Income (+)</option>
                  <option value="settlement">Settlements</option>
                  <option value="linked">Linked to Bank</option>
                  <option value="standalone">Standalone</option>
                </select>

                <select
                  aria-label="Sort household entries"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortKey)}
                  className={SELECT_CLS}
                >
                  <option value="date_desc">Date (Newest)</option>
                  <option value="date_asc">Date (Oldest)</option>
                  <option value="amount_desc">Amount (High to Low)</option>
                  <option value="amount_asc">Amount (Low to High)</option>
                  <option value="member_asc">Member (A–Z)</option>
                </select>
              </div>

              <div className="pt-2 border-t flex flex-wrap items-center gap-2">
                <span className="text-[11px] text-muted-foreground mr-1">Period:</span>
                {(
                  [
                    { key: "all", label: "All Time" },
                    { key: "this_month", label: "This Month" },
                    { key: "last_month", label: "Last Month" },
                    { key: "this_fy", label: "This FY" },
                  ] as const
                ).map((p) => (
                  <Button
                    key={p.key}
                    type="button"
                    size="sm"
                    variant={periodPreset === p.key ? "secondary" : "ghost"}
                    onClick={() => setPeriodPreset(p.key)}
                    className="h-7 text-xs"
                  >
                    {p.label}
                  </Button>
                ))}
              </div>
            </CardContent>
          </Card>

          <Card className="border-border/60 overflow-hidden">
            <CardContent className="p-0 overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[105px]">
                      <button
                        type="button"
                        onClick={() =>
                          setSortBy((s) => (s === "date_desc" ? "date_asc" : "date_desc"))
                        }
                        className="inline-flex items-center gap-1 hover:text-foreground"
                      >
                        Date
                        {sortBy === "date_desc" ? (
                          <ArrowDown className="h-3 w-3" />
                        ) : sortBy === "date_asc" ? (
                          <ArrowUp className="h-3 w-3" />
                        ) : (
                          <ArrowUpDown className="h-3 w-3 opacity-40" />
                        )}
                      </button>
                    </TableHead>
                    <TableHead>Description</TableHead>
                    <TableHead>Member</TableHead>
                    <TableHead>Category</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredEntries.length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={6}
                        className="text-center py-10 text-sm text-muted-foreground"
                      >
                        No household transactions match the current filter.
                      </TableCell>
                    </TableRow>
                  ) : (
                    filteredEntries.map((entry) => {
                      const amt = parseFloat(entry.amount) || 0;
                      const isIncome = entry.entryType === "income";
                      const isSettlement = entry.entryType === "settlement";
                      return (
                        <TableRow key={entry.id}>
                          <TableCell className="font-mono text-xs whitespace-nowrap">
                            {formatDate(entry.date)}
                          </TableCell>
                          <TableCell>
                            <div className="font-medium text-xs sm:text-sm flex items-center gap-1.5 flex-wrap">
                              <span>{entry.description}</span>
                              {entry.linkedTransactionId ? (
                                <Badge
                                  variant="outline"
                                  className="text-[10px] px-1.5 py-0 border-indigo-500/40 bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 gap-1"
                                >
                                  <Link2 className="h-2.5 w-2.5" />
                                  {entry.linkedAccountName
                                    ? `Linked: ${entry.linkedAccountName}`
                                    : "Linked"}
                                </Badge>
                              ) : (
                                <Badge
                                  variant="outline"
                                  className="text-[10px] px-1.5 py-0 text-muted-foreground"
                                >
                                  Standalone
                                </Badge>
                              )}
                              {isSettlement && (
                                <Badge
                                  variant="outline"
                                  className="text-[10px] px-1.5 py-0 border-amber-500/40 text-amber-600 dark:text-amber-400"
                                >
                                  Settlement
                                </Badge>
                              )}
                            </div>
                            {entry.notes && (
                              <div className="text-[11px] text-muted-foreground truncate max-w-[280px]">
                                {entry.notes}
                              </div>
                            )}
                          </TableCell>
                          <TableCell className="text-xs whitespace-nowrap">
                            <span className="inline-flex items-center gap-1.5">
                              <span
                                className="h-2 w-2 rounded-full inline-block"
                                style={{ backgroundColor: entry.memberColor || "#6366f1" }}
                              />
                              {entry.memberName}
                              {isSettlement && entry.recipientMemberName && (
                                <>
                                  <ArrowRight className="h-3 w-3 text-muted-foreground" />
                                  <span>{entry.recipientMemberName}</span>
                                </>
                              )}
                            </span>
                          </TableCell>
                          <TableCell className="text-xs whitespace-nowrap">
                            <span className="inline-flex items-center gap-1.5">
                              <span
                                className="h-2 w-2 rounded-full inline-block"
                                style={{ backgroundColor: entry.categoryColor || "#64748b" }}
                              />
                              {entry.categoryName || "Uncategorized"}
                            </span>
                          </TableCell>
                          <TableCell
                            className={`text-right font-mono font-semibold text-xs sm:text-sm whitespace-nowrap ${
                              isIncome
                                ? "text-emerald-600 dark:text-emerald-400"
                                : isSettlement
                                  ? "text-amber-600 dark:text-amber-400"
                                  : "text-foreground"
                            }`}
                          >
                            {fmtSigned(amt)}
                          </TableCell>
                          <TableCell className="text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2 text-[11px]"
                                onClick={() => openEditEntryModal(entry)}
                              >
                                <Pencil className="h-3 w-3 mr-1" />
                                Edit
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={isPending}
                                className="h-7 px-2 text-[11px] text-muted-foreground hover:text-destructive"
                                onClick={() => handleDeleteEntry(entry)}
                                title={
                                  entry.linkedTransactionId
                                    ? "Unlink from Household (keeps bank transaction)"
                                    : "Delete household entry"
                                }
                              >
                                {entry.linkedTransactionId ? (
                                  <>
                                    <Unlink className="h-3 w-3 mr-1" />
                                    Unlink
                                  </>
                                ) : (
                                  <>
                                    <Trash2 className="h-3 w-3 mr-1" />
                                    Delete
                                  </>
                                )}
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* TAB 2: ANALYTICS */}
        <TabsContent value="analytics" className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card className="border-border/60">
              <CardHeader className="pb-2">
                <CardTitle className="text-base">6-Month Spending vs. Shared Income</CardTitle>
                <CardDescription className="text-xs">
                  Excludes internal settlement transfers between members.
                </CardDescription>
              </CardHeader>
              <CardContent className="h-[280px]">
                {mounted ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={analytics.monthlyTrend}>
                      <CartesianGrid strokeDasharray="3 3" opacity={0.18} />
                      <XAxis dataKey="month" fontSize={11} />
                      <YAxis fontSize={11} tickFormatter={(v) => `$${v}`} />
                      <Tooltip
                        formatter={(value: number) => fmt(value)}
                        contentStyle={{
                          borderRadius: "8px",
                          fontSize: "12px",
                        }}
                      />
                      <Bar dataKey="expenses" name="Spending" fill="#6366f1" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="income" name="Shared Income" fill="#10b981" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="h-full flex items-center justify-center text-xs text-muted-foreground">
                    Loading chart...
                  </div>
                )}
              </CardContent>
            </Card>

            <Card className="border-border/60">
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Spending by Category</CardTitle>
                <CardDescription className="text-xs">
                  Total shared spending: {fmt(analytics.totalExpenseMagnitude)}
                </CardDescription>
              </CardHeader>
              <CardContent>
                {analytics.expenseCategories.length === 0 ? (
                  <div className="h-[240px] flex items-center justify-center text-xs text-muted-foreground">
                    Add shared expense entries to see category breakdown.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
                    <div className="h-[220px]">
                      {mounted && (
                        <ResponsiveContainer width="100%" height="100%">
                          <PieChart>
                            <Pie
                              data={analytics.expenseCategories}
                              dataKey="value"
                              nameKey="name"
                              innerRadius={52}
                              outerRadius={84}
                              paddingAngle={2}
                            >
                              {analytics.expenseCategories.map((c, idx) => (
                                <Cell key={idx} fill={c.color} />
                              ))}
                            </Pie>
                            <Tooltip formatter={(value: number) => fmt(value)} />
                          </PieChart>
                        </ResponsiveContainer>
                      )}
                    </div>
                    <div className="space-y-2 max-h-[220px] overflow-y-auto pr-1">
                      {analytics.expenseCategories.map((c) => {
                        const pct =
                          analytics.totalExpenseMagnitude > 0
                            ? (c.value / analytics.totalExpenseMagnitude) * 100
                            : 0;
                        return (
                          <div key={c.name} className="flex items-center justify-between text-xs">
                            <span className="inline-flex items-center gap-2 min-w-0">
                              <span
                                className="h-2.5 w-2.5 rounded-full shrink-0"
                                style={{ backgroundColor: c.color }}
                              />
                              <span className="truncate">{c.name}</span>
                            </span>
                            <span className="font-mono text-muted-foreground shrink-0 ml-2">
                              {fmt(c.value)} ({pct.toFixed(0)}%)
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* TAB 3: MEMBERS & CORENEST IMPORT */}
        <TabsContent value="members" className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card className="border-border/60">
              <CardHeader>
                <CardTitle className="text-base">Household Members</CardTitle>
                <CardDescription className="text-xs">
                  Add people who split household expenses or shared income. Partner members do not need a CoreCapital login.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <form onSubmit={handleAddMember} className="flex flex-wrap gap-2">
                  <Input
                    placeholder="Member name (e.g. Alex, Partner)"
                    value={newMemberName}
                    onChange={(e) => setNewMemberName(e.target.value)}
                    className="flex-1 min-w-[160px] h-9 text-xs"
                  />
                  <div className="flex items-center gap-1">
                    {MEMBER_COLOR_SWATCHES.slice(0, 5).map((col) => (
                      <button
                        key={col}
                        type="button"
                        onClick={() => setNewMemberColor(col)}
                        aria-label={`Select color ${col}`}
                        className={`h-6 w-6 rounded-full border-2 ${
                          newMemberColor === col ? "border-foreground scale-110" : "border-transparent"
                        }`}
                        style={{ backgroundColor: col }}
                      />
                    ))}
                  </div>
                  <Button type="submit" size="sm" disabled={isPending}>
                    <Plus className="h-4 w-4 mr-1" />
                    Add
                  </Button>
                </form>

                <div className="space-y-2">
                  {data.members.map((m, idx) => (
                    <div
                      key={m.id}
                      className="p-2.5 rounded-lg border border-border/70 flex items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <span
                          className="h-7 w-7 rounded-full flex items-center justify-center text-white text-xs font-bold shrink-0"
                          style={{ backgroundColor: m.color }}
                        >
                          {m.name.charAt(0).toUpperCase()}
                        </span>
                        {editingMemberId === m.id ? (
                          <div className="flex items-center gap-1.5 flex-1">
                            <Input
                              value={editingMemberName}
                              onChange={(e) => setEditingMemberName(e.target.value)}
                              className="h-8 text-xs"
                            />
                            <Button
                              size="sm"
                              className="h-8 text-xs"
                              onClick={() => handleSaveMemberRename(m)}
                            >
                              Save
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-8 text-xs"
                              onClick={() => setEditingMemberId(null)}
                            >
                              Cancel
                            </Button>
                          </div>
                        ) : (
                          <div className="min-w-0">
                            <span className="text-sm font-medium truncate block">{m.name}</span>
                            {m.isSelf && (
                              <span className="text-[10px] text-indigo-500 font-medium">
                                Primary Account Owner (Me)
                              </span>
                            )}
                          </div>
                        )}
                      </div>

                      {editingMemberId !== m.id && (
                        <div className="flex items-center gap-1 shrink-0">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7"
                            disabled={idx === 0 || isPending}
                            onClick={() => handleMoveMember(idx, -1)}
                            aria-label={`Move ${m.name} up`}
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7"
                            disabled={idx === data.members.length - 1 || isPending}
                            onClick={() => handleMoveMember(idx, 1)}
                            aria-label={`Move ${m.name} down`}
                          >
                            <ArrowDown className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7"
                            onClick={() => {
                              setEditingMemberId(m.id);
                              setEditingMemberName(m.name);
                            }}
                            aria-label={`Rename ${m.name}`}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          {!m.isSelf && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 text-muted-foreground hover:text-destructive"
                              disabled={isPending}
                              onClick={() => handleDeleteMember(m)}
                              aria-label={`Delete ${m.name}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>

            <Card className="border-border/60">
              <CardHeader>
                <CardTitle className="text-base flex items-center gap-2">
                  <Upload className="h-4 w-4 text-indigo-500" />
                  Import CoreNest Backup (JSON)
                </CardTitle>
                <CardDescription className="text-xs">
                  Upload or paste your existing <code>corenest-v1</code> JSON export. Legacy signs are automatically inverted to CoreCapital&apos;s format (expenses become negative <code>-</code>, income becomes positive <code>+</code>).
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    type="file"
                    accept="application/json,.json"
                    onChange={handleImportFile}
                    className="text-xs h-9 flex-1"
                  />
                  <select
                    aria-label="Import mode"
                    value={importMode}
                    onChange={(e) => setImportMode(e.target.value as "merge" | "replace")}
                    className="h-9 rounded-lg border border-input bg-background px-3 text-xs"
                  >
                    <option value="merge">Merge with existing</option>
                    <option value="replace">Replace household data</option>
                  </select>
                </div>
                <Textarea
                  placeholder='Paste corenest-v1 JSON here: {"members":["You","Partner"],"expenses":[...]}'
                  value={importJsonText}
                  onChange={(e) => setImportJsonText(e.target.value)}
                  className="font-mono text-[11px] min-h-[130px]"
                />
                <Button
                  type="button"
                  onClick={handleImportCoreNest}
                  disabled={isPending || !importJsonText.trim()}
                  className="w-full gap-1.5"
                >
                  <Upload className="h-4 w-4" />
                  Import CoreNest Data
                </Button>
              </CardContent>
            </Card>
          </div>
        </TabsContent>
      </Tabs>

      {/* Log / Edit Household Entry Modal */}
      {entryModalMode && (
        <ModalPortal>
        <div
          className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-[2px] flex items-center justify-center p-4 cc-animate-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setEntryModalMode(null);
              setEditingEntry(null);
            }
          }}
        >
          <div className="bg-card border rounded-xl max-w-lg w-full p-5 sm:p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto cc-animate-modal">
            <div className="flex items-center justify-between border-b pb-3">
              <div>
                <h3 className="text-lg font-bold">
                  {entryModalMode === "edit" ? "Edit Household Entry" : "Log Household Entry"}
                </h3>
                <p className="text-xs text-muted-foreground">
                  Expenses are stored as negative (-), shared income as positive (+).
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEntryModalMode(null);
                  setEditingEntry(null);
                }}
                className="text-muted-foreground hover:text-foreground text-sm font-bold"
              >
                ✕
              </button>
            </div>

            {entryModalError && (
              <div className="p-3 rounded-lg border bg-destructive/10 border-destructive/30 text-destructive text-xs flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{entryModalError}</span>
              </div>
            )}

            <form onSubmit={handleSaveEntry} className="space-y-4">
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={entryType === "expense" ? "default" : "outline"}
                  onClick={() => setEntryType("expense")}
                  className="flex-1 text-xs"
                >
                  Expense (-)
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={entryType === "income" ? "default" : "outline"}
                  onClick={() => setEntryType("income")}
                  className="flex-1 text-xs"
                >
                  Shared Income (+)
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={entryType === "settlement" ? "default" : "outline"}
                  onClick={() => setEntryType("settlement")}
                  className="flex-1 text-xs"
                >
                  Settlement
                </Button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="hh-member">
                    {entryType === "income"
                      ? "Received By"
                      : entryType === "settlement"
                        ? "From Member"
                        : "Paid By"}
                  </Label>
                  <select
                    id="hh-member"
                    value={entryMemberId}
                    onChange={(e) => setEntryMemberId(e.target.value)}
                    className={SELECT_CLS}
                  >
                    {data.members.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                        {m.isSelf ? " (You)" : ""}
                      </option>
                    ))}
                  </select>
                </div>

                {entryType === "settlement" ? (
                  <div className="space-y-1">
                    <Label htmlFor="hh-recipient">To Member</Label>
                    <select
                      id="hh-recipient"
                      value={entryRecipientId}
                      onChange={(e) => setEntryRecipientId(e.target.value)}
                      className={SELECT_CLS}
                    >
                      {data.members.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}
                          {m.isSelf ? " (You)" : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <div className="space-y-1">
                    <Label htmlFor="hh-category">Category</Label>
                    <select
                      id="hh-category"
                      value={entryCategoryId}
                      onChange={(e) => setEntryCategoryId(e.target.value)}
                      className={SELECT_CLS}
                    >
                      <option value="">Uncategorized</option>
                      {orderedCategories.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.depth === 1 ? `↳ ${c.displayLabel}` : c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="hh-amount">Amount ({data.baseCurrency})</Label>
                  <Input
                    id="hh-amount"
                    type="number"
                    step="0.01"
                    min="0.01"
                    placeholder="200.00"
                    value={entryAmount}
                    onChange={(e) => setEntryAmount(e.target.value)}
                    className="h-9 text-xs font-mono"
                    required
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="hh-date">Date</Label>
                  <Input
                    id="hh-date"
                    type="date"
                    value={entryDate}
                    onChange={(e) => setEntryDate(e.target.value)}
                    className="h-9 text-xs tabular-nums"
                    required
                  />
                </div>
              </div>

              {/* Live anti-duplicate banner */}
              {potentialBankMatches.length > 0 && (
                <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 text-xs space-y-2">
                  <div className="font-semibold text-amber-700 dark:text-amber-300">
                    Possible duplicate detected in your bank ledger
                  </div>
                  <p className="text-muted-foreground">
                    Found unlinked bank transaction matching this amount within ±3 days:
                  </p>
                  <div className="flex flex-wrap items-center justify-between gap-2 bg-background/80 p-2 rounded border">
                    <span>
                      <strong>{potentialBankMatches[0].cleanDescription}</strong> ·{" "}
                      {formatDate(potentialBankMatches[0].date)} ·{" "}
                      <span className="font-mono">
                        {fmtSigned(parseFloat(potentialBankMatches[0].amount))}
                      </span>
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs gap-1"
                      onClick={() => handleLinkBankTx(potentialBankMatches[0].id, true)}
                    >
                      <Link2 className="h-3 w-3" />
                      Link Instead
                    </Button>
                  </div>
                </div>
              )}

              <div className="space-y-1">
                <Label htmlFor="hh-desc">Description</Label>
                <Input
                  id="hh-desc"
                  placeholder={
                    entryType === "income"
                      ? "e.g. DHA Rent Assistance"
                      : "e.g. Electricity Bill"
                  }
                  value={entryDesc}
                  onChange={(e) => setEntryDesc(e.target.value)}
                  className="h-9 text-xs"
                  required
                />
              </div>

              <div className="space-y-1">
                <Label htmlFor="hh-notes">Notes (optional)</Label>
                <Input
                  id="hh-notes"
                  placeholder="Optional memo"
                  value={entryNotes}
                  onChange={(e) => setEntryNotes(e.target.value)}
                  className="h-9 text-xs"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setEntryModalMode(null);
                    setEditingEntry(null);
                  }}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={isPending}>
                  {entryModalMode === "edit" ? "Save Changes" : "Save Entry"}
                </Button>
              </div>
            </form>
          </div>
        </div>
        </ModalPortal>
      )}

      {/* Link Existing Bank Transaction Modal */}
      {linkModalOpen && (
        <ModalPortal>
        <div
          className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-[2px] flex items-center justify-center p-4 cc-animate-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget) setLinkModalOpen(false);
          }}
        >
          <div className="bg-card border rounded-xl max-w-2xl w-full p-5 sm:p-6 shadow-2xl space-y-4 max-h-[85vh] flex flex-col cc-animate-modal">
            <div className="flex items-center justify-between border-b pb-3 shrink-0">
              <div>
                <h3 className="text-lg font-bold">Link Existing Bank Transaction</h3>
                <p className="text-xs text-muted-foreground">
                  Select a CoreCapital ledger transaction to share in Household without duplicating it.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setLinkModalOpen(false)}
                className="text-muted-foreground hover:text-foreground text-sm font-bold"
              >
                ✕
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 shrink-0">
              <div className="relative sm:col-span-2">
                <Search className="h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <Input
                  placeholder="Search unlinked bank transactions..."
                  value={linkSearch}
                  onChange={(e) => setLinkSearch(e.target.value)}
                  className="pl-9 h-9 text-xs"
                />
              </div>
              <select
                aria-label="Attribute linked transaction to member"
                value={linkMemberId}
                onChange={(e) => setLinkMemberId(e.target.value)}
                className={SELECT_CLS}
              >
                {data.members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                    {m.isSelf ? " (You)" : ""}
                  </option>
                ))}
              </select>
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-muted-foreground shrink-0 cursor-pointer">
              <input
                type="checkbox"
                checked={linkAsSettlement}
                onChange={(e) => setLinkAsSettlement(e.target.checked)}
              />
              Record as a settlement transfer (instead of shared expense/income)
            </label>

            <div className="overflow-y-auto flex-1 space-y-2 pr-1">
              {filteredUnlinkedTxs.length === 0 ? (
                <div className="py-10 text-center text-xs text-muted-foreground">
                  All matching bank transactions are already linked or none exist yet.
                </div>
              ) : (
                filteredUnlinkedTxs.slice(0, 60).map((tx) => {
                  const amt = parseFloat(tx.amount) || 0;
                  return (
                    <div
                      key={tx.id}
                      className="p-3 rounded-lg border border-border/70 flex items-center justify-between gap-3 hover:bg-muted/30 transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="text-xs sm:text-sm font-medium truncate">
                          {tx.cleanDescription}
                        </div>
                        <div className="text-[11px] text-muted-foreground">
                          {formatDate(tx.date)} · {tx.accountName || "Account"} ·{" "}
                          {tx.ledgerEntries[0]?.categoryName || "Uncategorized"}
                        </div>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <span
                          className={`font-mono text-xs sm:text-sm font-semibold ${
                            amt >= 0
                              ? "text-emerald-600 dark:text-emerald-400"
                              : "text-foreground"
                          }`}
                        >
                          {fmtSigned(amt)}
                        </span>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={isPending}
                          onClick={() => handleLinkBankTx(tx.id)}
                          className="h-7 text-xs gap-1"
                        >
                          <Link2 className="h-3 w-3" />
                          Link
                        </Button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
        </ModalPortal>
      )}
    </div>
  );
}
