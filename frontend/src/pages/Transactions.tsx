/**
 * Reale Angaben / Actual Data — transactions imported from real bank
 * statements (CSV/PDF). The counterpart is "empirische Angaben" /
 * "Empirical Data": assumed and statistical values from the wizard
 * (see pages/Wizard.tsx). Do not read "empirical" as "observed".
 */
import { useState, useMemo, useEffect, useRef, useCallback } from "react";
import { keepPreviousData, useInfiniteQuery, useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { transactionsApi, accountsApi } from "@/lib/api";
import { formatAmount, formatAmountRounded, frequencyPillStyle, pillStyle, PERIODICITY_LABELS } from "@/lib/theme";
import { useThemeColors } from "@/hooks/useThemeColors";
import { useAuth } from "@/lib/auth";
import { useTaxonomy, useTaxonomySuperCategories } from "@/lib/categories";
import { format } from "date-fns";
import { de } from "date-fns/locale";
import { Archive, Building, Check, DataTransferBoth, Download, Eye, EyeClosed, MoreHoriz, GraphUp, NavArrowDown, PercentageCircle, Repeat, Scissor, Search, Trash, Upload, ViewGrid, Wallet, Xmark } from "@/lib/icons";
import GranularityNavigator from "@/components/GranularityNavigator";
import { computeDateRange, TimeGranularity } from "@/lib/granularity";
import { Link, useSearchParams } from "react-router-dom";
import { clsx } from "clsx";
import { getBankByName } from "@/data/banks-with-logos";
import { TransactionOverviewHeader } from "@/components/transactions/TransactionOverviewHeader";
import SplitTransactionModal from "@/components/transactions/SplitTransactionModal";
import {
  RECURRENCE_FILTER_OPTIONS,
  recurrenceFilterToApiParams,
  type RecurrenceFilterValue,
} from "@/lib/recurrenceFilter";
import { translateCategory } from "@/lib/categoryLabel";
import { useTranslation } from "react-i18next";

type RecurrenceType = "weekly" | "monthly" | "quarterly" | "halfyearly" | "yearly";

interface Transaction {
  id: number;
  account_name: string;
  date: string;
  description: string;
  merchant_normalized?: string;
  amount: number;
  currency: string;
  account_currency: string;
  amount_reference: number;
  reference_currency: string;
  category?: string;
  subcategory?: string;
  confidence_score?: number;
  user_verified: boolean;
  notes?: string;
  is_transfer?: boolean;
  is_ignored?: boolean;
  transfer_pair_id?: number | null;
  transfer_account_name?: string | null;
  is_recurring?: boolean;
  periodicity?: RecurrenceType;
  parent_id?: number | null;
  is_split?: boolean;
  split_count?: number;
}

interface RecurringCostItem {
  description: string;
  category?: string;
  amount: number;
  periodicity: RecurrenceType;
  monthly_equivalent: number;
}

interface BudgetAnalysis {
  total_monthly_income: number;
  fixed_recurring_costs: number;
  variable_costs: number;
  monthly_budget_limit: number;
  variance: number;
  recurring_items: RecurringCostItem[];
  period_start: string;
  period_end: string;
  reference_currency: string;
}

export default function Transactions() {
  const { t } = useTranslation();
  const { theme } = useThemeColors();
  const { user } = useAuth();
  const refCcy = user?.currency ?? "CHF";
  const superCategories = useTaxonomySuperCategories();
  const { resolveSuperCategory } = useTaxonomy();
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [recurrenceFilter, setRecurrenceFilter] = useState<RecurrenceFilterValue>("");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editCategory, setEditCategory] = useState("");
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<number | null>(null);
  const [splittingTxn, setSplittingTxn] = useState<Transaction | null>(null);
  // ?account=<id> (Link von der Kontenkarte) waehlt das Konto vor — und den
  // ganzen Zeitraum, damit auch ein aelterer letzter Auszug oben erscheint
  const [searchParams] = useSearchParams();
  const accountParam = searchParams.get("account");
  const [granularity, setGranularity] = useState<TimeGranularity>(accountParam ? "max" : "ytd");
  const [anchor, setAnchor] = useState<Date>(new Date());
  const queryClient = useQueryClient();
  const [viewMode, setViewMode] = useState(accountParam ?? "all");
  const [showBudgetAnalysis, setShowBudgetAnalysis] = useState(false);

  const [showAccountDropdown, setShowAccountDropdown] = useState(false);

  // All selectable categories, grouped by supercategory (full txn labels from taxonomy)
  const ALL_CAT_GROUPS = useMemo(
    () =>
      superCategories
        .filter((sc) => sc.txnCategories.length > 0)
        .map((sc) => ({ sc, cats: sc.txnCategories })),
    [superCategories],
  );

  function titleCase(s: string) {
    return s.replace(/(?:^|\s|-)\S/g, (c) => c.toUpperCase());
  }

  // Fetch accounts for filter
  const { data: accounts } = useQuery({
    queryKey: ["accounts"],
    queryFn: () => accountsApi.list().then((r) => r.data),
  });

  type AccountRow = { id: number | string; name: string; bank: string };

  const selectedAccount = useMemo(() => {
    if (viewMode === "all" || !accounts?.length) return null;
    return (accounts as AccountRow[]).find((a) => String(a.id) === String(viewMode)) ?? null;
  }, [viewMode, accounts]);

  /** Avoid preview/delete with a stale id after the account disappeared from the list (e.g. deactivated). */
  useEffect(() => {
    if (viewMode === "all" || accounts === undefined) return;
    const exists = (accounts as AccountRow[]).some((a) => String(a.id) === String(viewMode));
    if (!exists) setViewMode("all");
  }, [viewMode, accounts]);

  const range = useMemo(() => computeDateRange(granularity, anchor), [granularity, anchor]);
  const periodStart = format(range.from, "yyyy-MM-dd");
  const periodEnd   = format(range.to,   "yyyy-MM-dd");

  // ── Infinite-scroll transaction list ──────────────────────────
  const txnQueryParams = {
    q: search || undefined,
    category: categoryFilter || undefined,
    ...recurrenceFilterToApiParams(recurrenceFilter),
    account_id: viewMode === "all" ? undefined : Number(viewMode),
    start: periodStart,
    end: periodEnd,
  };

  const {
    data: txnPages,
    isLoading,
    isFetchingNextPage,
    fetchNextPage,
    hasNextPage,
    isPlaceholderData,
  } = useInfiniteQuery({
    queryKey: ["transactions", txnQueryParams],
    queryFn: ({ pageParam }) =>
      transactionsApi.listPage(txnQueryParams, pageParam as string | undefined),
    initialPageParam: undefined as string | undefined,
    // Beim Filterwechsel die alten Zeilen und das alte Total stehen lassen,
    // bis die neuen da sind: sonst verschwindet die Summenkarte und die Seite springt
    placeholderData: keepPreviousData,
    getNextPageParam: (_lastPage, _pages, _lastParam, allPagesParam) => {
      // next cursor comes from the X-Next-Cursor response header
      const lastRes = allPagesParam[allPagesParam.length - 1] as unknown as { nextCursor?: string };
      return lastRes?.nextCursor ?? undefined;
    },
    select: (data) => {
      // Summe aller Treffer (nicht nur der geladenen Seiten): vom Server, erste Seite
      const h = (data.pages[0] as { headers?: Record<string, string> } | undefined)?.headers;
      return {
      ...data,
      totalIn: Number(h?.["x-total-in"] ?? 0),
      totalOut: Number(h?.["x-total-out"] ?? 0),
      totalCount: Number(h?.["x-total-count"] ?? 0),
      pages: data.pages.map((page, i) => ({
        data: (page as { data: Transaction[] }).data,
        nextCursor: (page as { headers: Record<string, string> }).headers?.["x-next-cursor"],
        _pageIdx: i,
      })),
      };
    },
  });

  // Flatten all pages into a single list
  const transactions = useMemo(
    () => txnPages?.pages.flatMap((p) => p.data) ?? [],
    [txnPages]
  );

  // IntersectionObserver sentinel for infinite scroll
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const onIntersect = useCallback(
    (entries: IntersectionObserverEntry[]) => {
      if (entries[0].isIntersecting && hasNextPage && !isFetchingNextPage) {
        fetchNextPage();
      }
    },
    [fetchNextPage, hasNextPage, isFetchingNextPage]
  );
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(onIntersect, { threshold: 0.1 });
    observer.observe(el);
    return () => observer.disconnect();
  }, [onIntersect]);

  const taxonomyCatLower = useMemo(() => {
    const s = new Set<string>();
    for (const sc of superCategories) {
      for (const c of sc.txnCategories) s.add(c.toLowerCase());
    }
    return s;
  }, [superCategories]);

  /** Category strings present in loaded txns but not in taxonomy (still filterable). */
  const orphanFilterCategories = useMemo(() => {
    if (!transactions?.length) return [];
    const out = new Set<string>();
    for (const t of transactions) {
      const c = t.category;
      if (!c) continue;
      if (!taxonomyCatLower.has(c.toLowerCase())) out.add(c);
    }
    return Array.from(out).sort((a, b) => a.localeCompare(b, "de-CH"));
  }, [transactions, taxonomyCatLower]);

  // Budget analysis query
  const { data: budgetAnalysis } = useQuery({
    queryKey: ["budget-analysis", granularity, anchor.toISOString(), viewMode],
    queryFn: () =>
      transactionsApi
        .budgetAnalysis({
          account_id: viewMode === "all" ? undefined : Number(viewMode),
          start: periodStart,
          end: periodEnd,
        })
        .then((r) => r.data as BudgetAnalysis),
    enabled: showBudgetAnalysis,
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: Record<string, unknown> }) =>
      transactionsApi.update(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      setEditingId(null);
    },
  });

  // «⋯»-Menü bzw. Kontextmenü einer Zeile
  const [menuFor, setMenuFor] = useState<number | null>(null);

  // Kontoüberträge zwischen eigenen Konten erkennen (läuft auch nach jedem Import)
  const matchTransfersMutation = useMutation({
    mutationFn: () => transactionsApi.matchTransfers().then((r) => r.data.pairs),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["transactions"] }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => transactionsApi.delete(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      setConfirmingDeleteId(null);
    },
  });

  const handleExportCsv = () => {
    const params: Record<string, unknown> = {
      start: periodStart,
      end: periodEnd,
    };
    if (viewMode !== "all") params.account_id = Number(viewMode);
    if (categoryFilter) params.category = categoryFilter;
    if (search) params.q = search;

    transactionsApi.exportCsv(params).then((res) => {
      const url = URL.createObjectURL(res.data as Blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `transaktionen_${periodStart}_${periodEnd}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    });
  };

  const handleCategoryEdit = (txn: Transaction) => {
    setEditingId(txn.id);
    setEditCategory(txn.category || "");
  };

  const handleCategorySave = (id: number) => {
    updateMutation.mutate({ id, data: { category: editCategory, user_verified: true } });
  };

  const handleRecurringChange = (txn: Transaction, value: string) => {
    if (value === "") {
      updateMutation.mutate({ id: txn.id, data: { is_recurring: false, periodicity: null } });
    } else {
      updateMutation.mutate({ id: txn.id, data: { is_recurring: true, periodicity: value } });
    }
  };

  return (
    <div className="space-y-4 animate-fade-in">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-light text-text-primary">{t("pages:transactions.title")}</h1>
          <p className="text-text-tertiary text-base mt-1">
            {t("common:sources.actualShort")} · {range.label} · {t("pages:ui.entriesCount", { count: txnPages?.totalCount ?? 0 })}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            to="/transactions/archived"
            className="btn-secondary flex items-center gap-2"
            aria-label={t("common:nav.archive")}
          >
            <Archive className="w-4 h-4" />
            <span className="hidden sm:inline">{t("common:nav.archive")}</span>
          </Link>
          <button
            onClick={handleExportCsv}
            className="btn-secondary flex items-center gap-2"
            title="Als CSV exportieren"
          >
            <Download className="w-4 h-4" />
            <span className="hidden sm:inline">Export</span>
          </button>
          <Link to="/import" className="btn-primary flex items-center gap-2">
            <Upload className="w-4 h-4" />
            Import
          </Link>
        </div>
      </div>

      {/* TransactionFilterBar - Account Selection */}
      <div className="sticky top-0 z-20 bg-bg-surface border-b border-border rounded-lg mb-4">
        <div className="flex items-center justify-between p-4">
          <div className="flex items-center gap-3">
            {viewMode === "all" ? (
              <ViewGrid className="w-5 h-5 text-accent" />
            ) : (
              <Building className="w-5 h-5 text-accent" />
            )}
            <div>
              <h2 className="text-text-primary text-lg font-medium">
                {viewMode === "all"
                  ? t("filters.allAccounts")
                  : selectedAccount?.name || "Konto"}
              </h2>
              <p className="text-text-tertiary text-sm">
                {viewMode === "all"
                  ? `${accounts?.length || 0} Konten aggregiert`
                  : "Einzelkonto-Ansicht"}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3 flex-wrap justify-end">
            {selectedAccount && (
              <TransactionOverviewHeader
                accountId={Number(selectedAccount.id)}
                accountName={selectedAccount.name}
              />
            )}
            <button
              onClick={() => setShowBudgetAnalysis(!showBudgetAnalysis)}
              className={clsx(
                "flex items-center gap-2 px-3 py-2 rounded-md text-base transition-colors",
                showBudgetAnalysis
                  ? "bg-accent/20 text-accent border border-accent/30"
                  : "text-text-tertiary hover:text-text-primary hover:bg-bg-surface2 border border-transparent"
              )}
            >
              <PercentageCircle className="w-4 h-4" />
              <span className="hidden sm:inline">Budget-Analyse</span>
            </button>
            <button
              type="button"
              onClick={() => matchTransfersMutation.mutate()}
              disabled={matchTransfersMutation.isPending}
              title={t("txn.matchTransfersHint")}
              className="flex items-center gap-2 px-3 py-2 rounded-md text-base text-text-tertiary hover:text-text-primary hover:bg-bg-surface2 border border-transparent transition-colors disabled:opacity-50"
            >
              <DataTransferBoth className="w-4 h-4" />
              <span className="hidden sm:inline">
                {matchTransfersMutation.isSuccess
                  ? t("txn.transfersMatched", { count: matchTransfersMutation.data })
                  : t("txn.matchTransfers")}
              </span>
            </button>
            <span className="text-text-tertiary text-base hidden sm:inline">{t("filters.overview")}</span>

            {/* Custom Account Dropdown with Logos */}
            <div className="relative">
              <button
                onClick={() => setShowAccountDropdown(!showAccountDropdown)}
                className="flex items-center gap-2 bg-bg-surface2 text-text-primary px-3 py-2 pr-8 rounded-md border border-border-strong text-base focus:outline-none focus:ring-2 focus:ring-accent focus:border-transparent cursor-pointer min-w-[180px] hover:bg-bg-elevated transition-colors"
              >
                {viewMode === "all" ? (
                  <>
                    <ViewGrid className="w-4 h-4 text-accent" />
                    <span>{t("filters.allAccounts")}</span>
                  </>
                ) : (
                  (() => {
                    const acc = accounts?.find(
                      (a: AccountRow) => String(a.id) === String(viewMode)
                    );
                    if (!acc) return <span>{t("table.account")}</span>;
                    const bank = getBankByName(acc.bank);
                    return (
                      <>
                        {bank ? (
                          <img
                            src={bank.logoUrl}
                            alt={bank.name}
                            className="w-5 h-5 object-contain rounded"
                            onError={(e) => {
                              (e.target as HTMLImageElement).style.display = 'none';
                            }}
                          />
                        ) : (
                          <Building className="w-4 h-4 text-text-tertiary" />
                        )}
                        <span className="truncate">{acc.name}</span>
                      </>
                    );
                  })()
                )}
              </button>
              <NavArrowDown className="absolute right-2 top-1/2 -translate-y-1/2 w-4 h-4 text-text-tertiary pointer-events-none" />

              {/* Dropdown Menu */}
              {showAccountDropdown && (
                <>
                  {/* Backdrop to close */}
                  <div
                    className="fixed inset-0 z-10"
                    onClick={() => setShowAccountDropdown(false)}
                  />
                  <div className="absolute top-full right-0 mt-1 w-64 bg-bg-surface2 border border-border rounded-md shadow-xl z-20 py-1 max-h-72 overflow-y-auto">
                    {/* All Accounts Option */}
                    <button
                      onClick={() => {
                        setViewMode("all");
                        setShowAccountDropdown(false);
                      }}
                      className={clsx(
                        "w-full flex items-center gap-3 px-3 py-2 text-left text-base hover:bg-bg-elevated transition-colors",
                        viewMode === "all" && "bg-bg-elevated/80"
                      )}
                    >
                      <div className="w-6 h-6 rounded bg-accent/20 flex items-center justify-center flex-shrink-0">
                        <ViewGrid className="w-3.5 h-3.5 text-accent" />
                      </div>
                      <span className="text-text-primary">{t("filters.allAccounts")}</span>
                      {viewMode === "all" && (
                        <Check className="w-4 h-4 text-accent ml-auto" />
                      )}
                    </button>

                    <div className="border-t border-border my-1" />

                    {/* Account Options */}
                    {(accounts || []).map((acc: AccountRow) => {
                      const bank = getBankByName(acc.bank);
                      return (
                        <button
                          key={acc.id}
                          onClick={() => {
                            setViewMode(String(acc.id));
                            setShowAccountDropdown(false);
                          }}
                          className={clsx(
                            "w-full flex items-center gap-3 px-3 py-2 text-left text-base hover:bg-bg-elevated transition-colors",
                            String(viewMode) === String(acc.id) && "bg-bg-elevated/80"
                          )}
                        >
                          <div className="w-6 h-6 rounded bg-white/10 flex items-center justify-center flex-shrink-0 overflow-hidden">
                            {bank ? (
                              <img
                                src={bank.logoUrl}
                                alt={bank.name}
                                className="w-5 h-5 object-contain"
                                onError={(e) => {
                                  (e.target as HTMLImageElement).style.display = 'none';
                                  const parent = (e.target as HTMLImageElement).parentElement;
                                  if (parent) parent.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="text-text-tertiary"><path d="M2 10h20M6 10V6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v4"/><path d="M12 14v7"/><path d="M4 10v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10"/></svg>';
                                }}
                              />
                            ) : (
                              <Building className="w-3.5 h-3.5 text-text-tertiary" />
                            )}
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="text-text-primary truncate">{acc.name}</p>
                            <p className="text-text-disabled text-sm truncate">{acc.bank}</p>
                          </div>
                          {String(viewMode) === String(acc.id) && (
                            <Check className="w-4 h-4 text-accent flex-shrink-0" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Budget Analysis Panel */}
      {showBudgetAnalysis && budgetAnalysis && (
        <div className="bg-bg-surface2/50 border border-border rounded-lg p-box space-y-4 animate-fade-in">
          <div className="flex items-center gap-2 text-accent mb-2">
            <Wallet className="w-5 h-5" />
            <h3 className="font-medium">Budget-Analyse: {range.label}</h3>
          </div>
          {/* Summary Cards — Beträge in Referenzwährung */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div className="bg-bg-surface rounded-lg p-box">
              <p className="text-text-tertiary text-sm mb-1">{t("pages:transactions.monthlyIncome")}</p>
              <p className="text-gain font-mono text-lg">
                +{formatAmount(budgetAnalysis.total_monthly_income, budgetAnalysis.reference_currency || refCcy)}
              </p>
            </div>
            <div className="bg-bg-surface rounded-lg p-box">
              <p className="text-text-tertiary text-sm mb-1">Fixe Kosten</p>
              <p className="text-loss font-mono text-lg">
                −{formatAmount(budgetAnalysis.fixed_recurring_costs, budgetAnalysis.reference_currency || refCcy)}
              </p>
            </div>
            <div className="bg-bg-surface rounded-lg p-box">
              <p className="text-text-tertiary text-sm mb-1">Variable Kosten</p>
              <p className="text-loss font-mono text-lg">
                −{formatAmount(budgetAnalysis.variable_costs, budgetAnalysis.reference_currency || refCcy)}
              </p>
            </div>
            <div className={clsx(
              "rounded-lg p-box",
              budgetAnalysis.variance >= 0 ? "bg-gain/10" : "bg-loss/10"
            )}>
              <p className="text-text-tertiary text-sm mb-1">Verbleibend</p>
              <p className={clsx(
                "font-mono text-lg",
                budgetAnalysis.variance >= 0 ? "text-gain" : "text-loss"
              )}>
                {budgetAnalysis.variance >= 0 ? "+" : ""}
                {formatAmount(budgetAnalysis.variance, budgetAnalysis.reference_currency || refCcy)}
              </p>
            </div>
          </div>

          {/* Recurring Items List */}
          {budgetAnalysis.recurring_items.length > 0 && (
            <div className="mt-4">
              <h4 className="text-base text-text-secondary mb-2 flex items-center gap-2">
                <Repeat className="w-4 h-4 text-accent" />
                Wiederkehrende Zahlungen
              </h4>
              <div className="bg-bg-surface rounded-lg overflow-hidden">
                <table className="w-full text-base">
                  <thead className="bg-bg-surface2 text-text-tertiary text-sm">
                    <tr>
                      <th className="text-left px-3 py-2">Beschreibung</th>
                      <th className="text-left px-3 py-2">Periode</th>
                      <th className="text-right px-3 py-2">{t("table.amount")}</th>
                      <th className="text-right px-3 py-2">{t("table.monthlyEquiv")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-subtle">
                    {budgetAnalysis.recurring_items.map((item, idx) => (
                      <tr key={idx} className="hover:bg-bg-surface2/50">
                        <td className="px-3 py-2 text-text-secondary">{item.description}</td>
                        <td className="px-3 py-2">
                          <span className="pill" style={frequencyPillStyle(item.periodicity, theme)}>
                            {PERIODICITY_LABELS[item.periodicity] ?? item.periodicity}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-text-tertiary">
                          {formatAmount(item.amount, budgetAnalysis.reference_currency || refCcy)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-loss">
                          {formatAmount(item.monthly_equivalent, budgetAnalysis.reference_currency || refCcy)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Progress Bar */}
          <div className="mt-4">
            <div className="flex justify-between text-sm text-text-tertiary mb-1">
              <span>Budget-Auslastung</span>
              <span>
                {budgetAnalysis.monthly_budget_limit > 0
                  ? `${Math.round((budgetAnalysis.fixed_recurring_costs + budgetAnalysis.variable_costs) / budgetAnalysis.monthly_budget_limit * 100)}%`
                  : "0%"}
              </span>
            </div>
            <div className="h-2 bg-bg-elevated rounded-full overflow-hidden flex">
              <div
                className="h-full bg-loss transition-all"
                style={{
                  width: `${Math.min(100, (budgetAnalysis.fixed_recurring_costs / (budgetAnalysis.fixed_recurring_costs + budgetAnalysis.variable_costs || 1)) * 100)}%`,
                  opacity: 0.7
                }}
                title="Fixe Kosten"
              />
              <div
                className="h-full bg-loss-light transition-all"
                style={{
                  width: `${Math.min(100, (budgetAnalysis.variable_costs / (budgetAnalysis.fixed_recurring_costs + budgetAnalysis.variable_costs || 1)) * 100)}%`,
                  opacity: 0.7
                }}
                title="Variable Kosten"
              />
            </div>
            <div className="flex gap-4 mt-2 text-sm">
              <span className="flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-loss opacity-70" />
                <span className="text-text-tertiary">Fix</span>
              </span>
              <span className="flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-loss-light opacity-70" />
                <span className="text-text-tertiary">Variable</span>
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Total aller Treffer im Zeitraum, mit allen Filtern */}
      {txnPages && (
        <div className={clsx(
          "card py-3 flex flex-wrap items-end gap-x-6 gap-y-1 transition-opacity",
          isPlaceholderData && "opacity-60",
        )}>
          <div>
            <p className="text-text-tertiary text-xs">
              {t("pages:ui.periodTotal", { count: txnPages.totalCount })}
              {categoryFilter ? ` · ${translateCategory(titleCase(categoryFilter))}` : ""}
            </p>
            <p className={clsx(
              "text-2xl font-mono font-light",
              txnPages.totalIn + txnPages.totalOut > 0 && "text-gain",
              txnPages.totalIn + txnPages.totalOut < 0 && "text-loss",
              txnPages.totalIn + txnPages.totalOut === 0 && "text-text-primary",
            )}>
              {formatAmountRounded(txnPages.totalIn + txnPages.totalOut, refCcy)}
            </p>
          </div>
          {/* Beschriftet statt mit Vorzeichen: Intl setzt das Minus hinter
              die Währung («CHF-200.00»), ein Plus davor sähe anders aus */}
          {txnPages.totalIn !== 0 && txnPages.totalOut !== 0 && (
            <p className="text-sm text-text-secondary">
              {t("pages:dashboard.income")}{" "}
              <span className="text-gain font-mono">{formatAmountRounded(txnPages.totalIn, refCcy)}</span>
              {" · "}
              {t("pages:dashboard.expenses")}{" "}
              <span className="text-loss font-mono">{formatAmountRounded(-txnPages.totalOut, refCcy)}</span>
            </p>
          )}
        </div>
      )}

      {/* Filters */}
      <div className="flex gap-3 flex-wrap items-center">
        {/* Period Navigator */}
        <GranularityNavigator
          granularity={granularity}
          anchor={anchor}
          onChange={(g, a) => { setGranularity(g); setAnchor(a); }}
        />

        <div className="w-px h-8 bg-border/50 mx-1" />

        <div className="relative flex-1 min-w-48">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-text-tertiary" />
          <input
            type="text"
            placeholder={t("filters.search")}
            className="input pl-9"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <select
          className="input w-auto min-w-[14rem]"
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          aria-label={t("filters.filterByCategory")}
        >
          <option value="">{t("filters.allCategories")}</option>
          {ALL_CAT_GROUPS.map(({ sc, cats }) => (
            <optgroup key={sc.id} label={`${sc.emoji} ${sc.label}`}>
              {cats.map((cat) => (
                <option key={cat} value={cat}>{translateCategory(titleCase(cat))}</option>
              ))}
            </optgroup>
          ))}
          {orphanFilterCategories.length > 0 && (
            <optgroup label={t("pages:ui.weitere_in_deinen_daten")}>
              {orphanFilterCategories.map((cat) => (
                <option key={cat} value={cat}>{translateCategory(titleCase(cat))}</option>
              ))}
            </optgroup>
          )}
        </select>
        <select
          className="input w-auto min-w-[12rem]"
          value={recurrenceFilter}
          onChange={(e) =>
            setRecurrenceFilter(e.target.value as RecurrenceFilterValue)
          }
          aria-label={t("pages:ui.nach_wiederkehrend_rhythmus_filtern")}
        >
          {RECURRENCE_FILTER_OPTIONS.map(({ value, label }) => (
            <option key={value || "all"} value={value}>
              {t(label)}
            </option>
          ))}
        </select>
      </div>

      {/* Table */}
      <div className="card p-0 overflow-hidden">
        <div className="overflow-auto max-h-[calc(100vh-320px)]">
          <table className="w-full">
            <thead className="sticky top-0 z-10 bg-bg-surface">
              <tr className="border-b border-border/50">
                {[t("table.date"), t("table.description"), t("table.account"), t("table.category"), t("table.recurring"), t("table.amount"), t("table.reference"), ""].map((h, colIdx) => (
                  <th
                    key={h || "actions"}
                    className={clsx(
                      "text-text-tertiary text-sm   px-4 py-3 font-medium",
                      // Betrag (5) und Referenz (6): rechts wie die Zahlen in den Zellen
                      colIdx === 5 || colIdx === 6 ? "text-right" : "text-left",
                    )}
                  >
                    {h === "Referenz" ? `Referenz (${refCcy})` : h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {isLoading &&
                Array.from<undefined>({ length: 8 }).map((_el, i) => (
                  <tr key={i} className="border-b border-border/30">
                    {Array.from<undefined>({ length: 8 }).map((_c, j) => (
                      <td key={j} className="px-4 py-3">
                        <div className="skeleton h-4 w-24 rounded" />
                      </td>
                    ))}
                  </tr>
                ))}
              {!isLoading &&
                (transactions || []).map((txn: Transaction) => (
                  <tr
                    key={txn.id}
                    className="group border-b border-border/30 hover:bg-bg-surface2/50 transition-colors"
                    onContextMenu={(e) => { e.preventDefault(); setMenuFor(txn.id); }}
                  >
                    <td className="px-4 py-3 text-text-tertiary text-sm font-mono whitespace-nowrap">
                      {format(new Date(txn.date), "dd.MM.yyyy")}
                    </td>
                    <td
                      className="px-4 py-3 max-w-xs"
                      title={
                        txn.merchant_normalized &&
                        txn.description &&
                        txn.merchant_normalized !== txn.description
                          ? `${txn.merchant_normalized} — ${txn.description}`
                          : (txn.merchant_normalized || txn.description || undefined)
                      }
                    >
                      <div className="flex items-center gap-1 flex-wrap">
                        <p
                          className="text-text-primary text-base truncate"
                          title={txn.merchant_normalized || txn.description || undefined}
                        >
                          {txn.merchant_normalized || txn.description}
                        </p>
                        {txn.is_split && (
                          <span className="inline-flex items-center gap-1 px-1 py-1 rounded text-2xs font-medium bg-accent/15 text-accent border border-accent/25 shrink-0">
                            <Scissor className="w-2.5 h-2.5" />
                            {txn.split_count ?? ""}
                          </span>
                        )}
                        {txn.parent_id && (
                          <span className="inline-flex items-center gap-1 px-1 py-1 rounded text-2xs font-medium bg-text-tertiary/10 text-text-tertiary border border-border/40 shrink-0">
                            Teil
                          </span>
                        )}
                      </div>
                      {txn.merchant_normalized && txn.description !== txn.merchant_normalized && (
                        <p className="text-text-tertiary text-sm truncate" title={txn.description}>
                          {txn.description}
                        </p>
                      )}
                      {txn.is_ignored && (
                        <p className="text-text-tertiary text-sm">{t("txn.ignoredHint")}</p>
                      )}
                      {txn.is_transfer && (
                        <p className="flex items-center gap-1 text-text-tertiary text-sm">
                          <DataTransferBoth className="w-3 h-3 shrink-0" />
                          {txn.transfer_account_name
                            ? t(txn.amount < 0 ? "txn.transferTo" : "txn.transferFrom", { account: txn.transfer_account_name })
                            : t("txn.transfer")}
                          {txn.transfer_pair_id && (
                            <button
                              type="button"
                              onClick={() => updateMutation.mutate({ id: txn.id, data: { is_transfer: false } })}
                              title={t("txn.unlinkTransferHint")}
                              className="ml-1 underline hover:text-text-primary"
                            >
                              {t("txn.unlinkTransfer")}
                            </button>
                          )}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3 text-text-tertiary text-sm whitespace-nowrap">
                      {txn.account_name}
                    </td>
                    <td className="px-4 py-3">
                      {editingId === txn.id ? (
                        <div className="flex items-center gap-1">
                          <select
                            autoFocus
                            value={editCategory}
                            onChange={(e) => {
                              const val = e.target.value;
                              setEditCategory(val);
                              updateMutation.mutate({ id: txn.id, data: { category: val, user_verified: true } });
                              setEditingId(null);
                            }}
                            onBlur={() => setEditingId(null)}
                            onKeyDown={(e) => e.key === "Escape" && setEditingId(null)}
                            className="input py-1 pr-6 text-sm text-text-primary"
                          >
                            {/* Keep current value selectable even if not in canonical list */}
                            {editCategory && !ALL_CAT_GROUPS.some((g) =>
                              g.cats.includes(editCategory.toLowerCase())
                            ) && (
                              <option value={editCategory}>{titleCase(editCategory)}</option>
                            )}
                            {ALL_CAT_GROUPS.map(({ sc, cats }) => (
                              <optgroup key={sc.id} label={`${sc.emoji}  ${sc.label}`}>
                                {cats.map((cat) => (
                                  <option key={cat} value={cat}>{translateCategory(titleCase(cat))}</option>
                                ))}
                              </optgroup>
                            ))}
                          </select>
                          <button onClick={() => setEditingId(null)} className="text-text-tertiary hover:text-loss">
                            <Xmark className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <button
                          onClick={() => handleCategoryEdit(txn)}
                          className="flex items-center gap-1 group"
                        >
                          {(() => {
                            const sc = resolveSuperCategory(txn.category || "");
                            return (
                              <span className="pill" style={pillStyle(sc.color, theme)}>
                                <sc.icon className="w-3 h-3 shrink-0" />
                                {txn.category ? translateCategory(txn.category) : t("txn.uncategorized")}
                              </span>
                            );
                          })()}
                          {!txn.user_verified && txn.confidence_score !== undefined && (
                            <span className="text-warning text-sm opacity-70">
                              {Math.round((txn.confidence_score || 0) * 100)}%
                            </span>
                          )}
                        </button>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div
                        className="pill transition-colors"
                        style={frequencyPillStyle(txn.is_recurring ? (txn.periodicity ?? "monthly") : null, theme)}
                      >
                        <Repeat className="w-3 h-3 shrink-0" />
                        <select
                          value={txn.is_recurring ? (txn.periodicity ?? "monthly") : ""}
                          onChange={(e) => handleRecurringChange(txn, e.target.value)}
                          className="bg-transparent border-none outline-none cursor-pointer text-sm text-current appearance-none [field-sizing:content]"
                        >
                          <option value="">—</option>
                          <option value="weekly">{t("periodicity.weekly")}</option>
                          <option value="monthly">{t("periodicity.monthly")}</option>
                          <option value="quarterly">{t("periodicity.quarterly")}</option>
                          <option value="halfyearly">{t("periodicity.halfyearly")}</option>
                          <option value="yearly">{t("periodicity.yearly")}</option>
                        </select>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <span className={clsx("text-base font-mono", txn.amount >= 0 ? "text-gain" : "text-loss", txn.is_ignored && "line-through opacity-50")}>
                        {txn.amount >= 0 ? "+" : ""}
                        {formatAmount(txn.amount, txn.currency || txn.account_currency || "CHF")}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <span
                        className={clsx(
                          "text-base font-mono",
                          txn.amount_reference >= 0 ? "text-gain" : "text-loss",
                          txn.is_ignored && "line-through opacity-50",
                        )}
                      >
                        {txn.amount_reference >= 0 ? "+" : ""}
                        {formatAmount(
                          txn.amount_reference,
                          txn.reference_currency || refCcy,
                        )}
                      </span>
                    </td>
                    <td className="px-2 py-3 w-24 relative">
                      {menuFor === txn.id && (
                        <>
                          {/* Klick daneben schliesst */}
                          <div className="fixed inset-0 z-30" onClick={() => setMenuFor(null)} />
                          <div className="absolute right-2 top-10 z-40 min-w-max whitespace-nowrap rounded-md border border-border bg-bg-surface shadow-card py-1">
                            <button
                              type="button"
                              onClick={() => {
                                updateMutation.mutate({ id: txn.id, data: { is_ignored: !txn.is_ignored } });
                                setMenuFor(null);
                              }}
                              className="w-full flex items-center gap-2 px-3 py-2 text-left text-sm text-text-primary hover:bg-bg-surface2"
                            >
                              {txn.is_ignored ? <Eye className="w-4 h-4" /> : <EyeClosed className="w-4 h-4" />}
                              {t(txn.is_ignored ? "txn.unignore" : "txn.ignore")}
                            </button>
                          </div>
                        </>
                      )}
                      {confirmingDeleteId === txn.id ? (
                        <div className="flex items-center gap-1">
                          <button
                            onClick={() => deleteMutation.mutate(txn.id)}
                            disabled={deleteMutation.isPending}
                            className="text-2xs font-medium px-1 py-1 rounded bg-loss/20 text-loss border border-loss/30 hover:bg-loss/40 transition-colors whitespace-nowrap"
                          >
                            {t("pages:ui.loeschen")}
                          </button>
                          <button
                            onClick={() => setConfirmingDeleteId(null)}
                            className="text-text-tertiary hover:text-text-secondary transition-colors"
                          >
                            <Xmark className="w-3 h-3" />
                          </button>
                        </div>
                      ) : (
                        <div className={clsx("flex items-center gap-1 group-hover:opacity-100 transition-all", menuFor === txn.id ? "opacity-100" : "opacity-0")}>
                          <button
                            type="button"
                            onClick={() => setMenuFor(menuFor === txn.id ? null : txn.id)}
                            className="text-text-tertiary hover:text-text-primary transition-colors"
                            title={t("common.more")}
                            aria-haspopup="menu"
                          >
                            <MoreHoriz className="w-4 h-4" />
                          </button>
                          {!txn.parent_id && (
                            <button
                              onClick={() => setSplittingTxn(txn)}
                              className="text-text-tertiary hover:text-accent transition-colors"
                              title="Transaktion aufteilen"
                            >
                              <Scissor className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            onClick={() => setConfirmingDeleteId(txn.id)}
                            className="text-text-tertiary hover:text-loss transition-colors"
                            title={t("pages:transactions.deleteEntry")}
                          >
                            <Trash className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              {!isLoading && (!transactions || transactions.length === 0) && (
                <tr>
                  <td colSpan={8} className="px-4 py-12 text-center text-text-tertiary text-base">
                    Keine Transaktionen für {range.label} gefunden.{" "}
                    <Link to="/import" className="text-accent hover:text-accent-light">
                      {t("pages:ui.csv_importieren")}
                    </Link>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Infinite-scroll sentinel */}
      <div ref={sentinelRef} className="h-4" />
      {isFetchingNextPage && (
        <div className="flex justify-center py-4 text-text-tertiary text-base animate-pulse">
          {t("pages:ui.weitere_transaktionen_laden")}
        </div>
      )}

      {/* Split modal */}
      {splittingTxn && (
        <SplitTransactionModal
          transaction={splittingTxn}
          onClose={() => setSplittingTxn(null)}
        />
      )}
    </div>
  );
}
