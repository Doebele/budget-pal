/**
 * Forecast page — Predictive Budgeting Engine.
 *
 * Tabs:
 *   1. Übersicht   — ForecastComparisonChart (historical + predicted overlay)
 *   2. Monatlich   — ForecastCard grid (month-by-month)
 *   3. Kategorien  — Category-level breakdown table
 *   4. Was wäre wenn — WhatIfPanel: zwei Varianten neben der Prognose
 *   5. Ruhestand   — RetirementPlanner component
 *
 * Zeithorizonte: 3M | 6M | 12M | 2J | 5J | Bis Rente
 */
import { clsx } from "clsx";
import { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Bank, Brain, Calendar, FloppyDisk, InfoCircle, NavArrowDown, Refresh, Reports, Shuffle, Table } from "@/lib/icons";

import { api, accountsApi, transactionsApi, recurringPlanApi, categoriesApi, forecastingApi } from "@/lib/api";
import { formatAmount } from "@/lib/theme";
import ForecastComparisonChart, {
  type HistoricalPoint,
  type ForecastPoint,
  type BudgetPlanPoint,
} from "@/components/charts/ForecastComparisonChart";
import BudgetStackedBarChart, {
  type HistoricalCategoryItem,
  type WizardSnapshot,
  CHART_SC_ORDER,
} from "@/components/charts/BudgetStackedBarChart";
import { useTaxonomySuperCategories, resolveSuperCategoryFromList } from "@/lib/categories";
import { applicableMonths, monthlyAmount } from "@/lib/planSchedule";
import ForecastCard from "@/components/ForecastCard";
import WhatIfPanel from "@/components/WhatIfPanel";
import { NO_VARIANTS, type WhatIfVariants } from "@/lib/whatIf";
import RetirementPlanner from "@/components/RetirementPlanner";
import { useAuth } from "@/lib/auth";
import { useTranslation } from "react-i18next";
import i18n from "@/i18n";

// ── Types ────────────────────────────────────────────────────

interface ForecastMonthRaw {
  month: string;
  predicted_income: number;
  predicted_expense: number;
  net: number;
  confidence_low: number;
  confidence_high: number;
  peer_calibrated: boolean;
  category_breakdown: Record<string, {
    predicted: number;
    confidence_low: number;
    confidence_high: number;
  }>;
}

interface ForecastResult {
  months: string[];
  forecast: ForecastMonthRaw[];
  data_months: number;
  first_date: string | null;
  last_date: string | null;
  total_monthly_income_mean: number;
  total_monthly_expense_mean: number;
  scenario_id: number | null;
  basis?: Basis;
  peer_net_monthly: number;
  empirical_net_monthly: number;
  reference_currency?: string;
}

/** Two separate views, never blended: imported statements vs. wizard assumptions. */
type Basis = "actual" | "empirical";

interface SavedScenario {
  id: number;
  name: string;
  parameters: {
    horizon_months?: number;
    basis?: Basis;
    peer_profile?: PeerProfile | null;
    what_if?: WhatIfVariants | null;
  };
}

interface PeerProfile {
  age_group: string;
  canton: string;
  household_type: string;
  employment_status: string;
  income_level: string;
}

// ── Horizon options ──────────────────────────────────────────

const HORIZONS = [
  { key: "3m", label: "pages:ui.3_monate", months: 3 },
  { key: "6m", label: "pages:ui.6_monate", months: 6 },
  { key: "12m", label: "pages:ui.12_monate", months: 12 },
  { key: "2y", label: "pages:ui.2_jahre", months: 24 },
  { key: "5y", label: "pages:ui.5_jahre", months: 60 },
  { key: "retirement", label: "pages:ui.bis_rente", months: 240 },
] as const;

type HorizonKey = typeof HORIZONS[number]["key"];

// ── Tabs ─────────────────────────────────────────────────────

const TABS = [
  { key: "overview", label: "pages:ui.uebersicht", icon: Reports },
  { key: "monthly", label: "pages:ui.monatlich", icon: Calendar },
  { key: "categories", label: "pages:ui.kategorien", icon: Table },
  { key: "whatif", label: "pages:whatIf.tab", icon: Shuffle },
  { key: "retirement", label: "pages:ui.ruhestand", icon: Bank },
] as const;

type TabKey = typeof TABS[number]["key"];

// ── Age groups etc. for peer profile ─────────────────────────

const AGE_GROUPS = ["25-34", "35-44", "45-54", "55-64", "65+"];
const HOUSEHOLD_TYPES = [
  { value: "single", label: "Single" },
  { value: "couple", label: "pages:ui.paar" },
  { value: "family", label: "pages:ui.familie" },
  { value: "single-parent", label: "pages:ui.alleinerziehend" },
];
const EMPLOYMENT = [
  { value: "employed", label: "pages:ui.angestellt" },
  { value: "self-employed", label: "pages:ui.selbstaendig" },
  { value: "mixed", label: "pages:ui.gemischt" },
  { value: "retired", label: "pages:ui.rentner_in" },
];
const INCOME_LEVELS = [
  { value: "low", label: "pages:ui.gering" },
  { value: "medium", label: "pages:ui.mittel" },
  { value: "high", label: "pages:ui.hoch" },
];

// ── Helper ───────────────────────────────────────────────────

function formatMonthShort(m: string): string {
  const [year, month] = m.split("-");
  return `${new Intl.DateTimeFormat(i18n.language, { month: "short" }).format(new Date(Number(year), parseInt(month, 10) - 1, 1))} ${year}`;
}

// ── Budgetplan-Eintraege ──────────────────────────────────────

interface PlanEntry {
  id: number;
  amount: number;
  /** Betrag in der Referenzwaehrung des Nutzers — bei Fremdwaehrung ≠ amount. */
  amount_reference?: number;
  periodicity: string;
  start_date: string;
  end_date: string | null;
  description: string;
  category_id: number | null;
}

/** Monatswert in Referenzwaehrung. `amount` steht in der Planwaehrung: eine
 *  Zeile in EUR floss vorher unkonvertiert in die Prognose. */
function planMonthlyAmount(entry: PlanEntry): number {
  return monthlyAmount(entry.amount_reference ?? entry.amount, entry.periodicity);
}

function categoryColor(name: string): string {
  const palette: Record<string, string> = {
    Wohnen: "#60a5fa", Lebensmittel: "#4ade80", Transport: "#f59e0b",
    Krankenkasse: "#f87171", Restaurant: "#fb923c", Freizeit: "#a78bfa",
    Kleider: "#34d399", Reisen: "#38bdf8", Bildung: "#c084fc",
    Abonnemente: "#facc15", Kommunikation: "#6ee7b7", Einkommen: "#86efac",
    Sparen: "#93c5fd", Sonstiges: "#94a3b8",
  };
  return palette[name] ?? "#94a3b8";
}

// ── Main component ───────────────────────────────────────────

export default function Forecast() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const superCategories = useTaxonomySuperCategories();
  const [tab, setTab] = useState<TabKey>("overview");
  const [horizon, setHorizon] = useState<HorizonKey>("12m");
  // showBreakdown is now managed internally by ForecastComparisonChart toggles
  const [showPeerSettings, setShowPeerSettings] = useState(false);
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null);
  const [scenarioName, setScenarioName] = useState("");
  const [basis, setBasis] = useState<Basis>("actual");
  // Je Basis eigene Varianten: die Kategorien der beiden Sichten sind verschieden
  const [whatIf, setWhatIf] = useState<Record<Basis, WhatIfVariants>>({
    actual: NO_VARIANTS,
    empirical: NO_VARIANTS,
  });
  const queryClient = useQueryClient();

  const [peerProfile, setPeerProfile] = useState<PeerProfile>({
    age_group: "35-44",
    canton: "ZH",
    household_type: "single",
    employment_status: "employed",
    income_level: "medium",
  });

  const selectedHorizon = HORIZONS.find((h) => h.key === horizon)!;

  // Fetch accounts for net worth
  const { data: accounts } = useQuery({
    queryKey: ["accounts"],
    queryFn: () => accountsApi.list().then((r) => r.data),
  });
  const totalBalance: number = (accounts ?? []).reduce(
    (s: number, a: { balance: number }) => s + a.balance,
    0
  );

  // Fetch category breakdown for the last 24 months directly from the dedicated endpoint
  const { data: categorySummary = [] } = useQuery<HistoricalCategoryItem[]>({
    queryKey: ["monthly-category-breakdown-24m"],
    queryFn: () =>
      api.get("/transactions/monthly-category-breakdown", { params: { months: 24 } })
        .then((r) => r.data),
    staleTime: 15 * 60_000,
  });

  // Fetch historical monthly summary (for overlay chart) — last 2 years
  const { data: historicalSummary } = useQuery({
    queryKey: ["monthly-summary-forecast"],
    queryFn: async () => {
      const thisYear = new Date().getFullYear();
      const [r1, r2] = await Promise.all([
        transactionsApi.monthlySummary({ year: thisYear - 1 }),
        transactionsApi.monthlySummary({ year: thisYear }),
      ]);
      return [...(r1.data as Array<{
        year: number; month: number;
        income: number; expenses: number; net: number;
      }>), ...(r2.data as Array<{
        year: number; month: number;
        income: number; expenses: number; net: number;
      }>)];
    },
    staleTime: 5 * 60_000,
  });

  // Build forecast request
  const forecastPayload = {
    horizon_months: selectedHorizon.months,
    time_horizon: horizon,
    basis,
    include_peer_baseline: true,
    peer_profile: peerProfile,
    lookback_months: 24,
  };

  const {
    data: forecast,
    isLoading,
    refetch,
    isFetching,
  } = useQuery<ForecastResult>({
    queryKey: ["forecast", forecastPayload],
    queryFn: () => forecastingApi.generate(forecastPayload).then((r) => r.data),
    staleTime: 10 * 60_000,
  });

  const forecastCcy = forecast?.reference_currency ?? user?.currency ?? "CHF";
  const fmtFc = (n: number) => formatAmount(n, forecastCcy);

  // Fetch wizard state — used by BudgetStackedBarChart for empirical forecast
  // (flat monthly amounts from user input, no AI drift on Steuern)
  const { data: wizardState } = useQuery<WizardSnapshot | null>({
    queryKey: ["wizard-state"],
    queryFn: () =>
      api.get("/wizard/state").then((r) => r.data ?? null).catch(() => null),
    staleTime: 60 * 60_000, // wizard data is quasi-static
    retry: false,
  });

  // Fetch peer-baseline independently (not coupled to forecast cache)
  const { data: peerBaseline } = useQuery({
    queryKey: ["peer-baseline", peerProfile],
    queryFn: () => forecastingApi.peerBaseline(peerProfile).then((r) => r.data),
    staleTime: 30 * 60_000,
  });

  const PEER_EXPENSE_KEYS = [
    "housing", "groceries", "transport", "health_insurance", "other_insurance",
    "communication", "dining_out", "entertainment", "clothing", "travel",
    "education", "subscriptions",
  ] as const;

  const peerNetMonthly = useMemo(() => {
    if (!peerBaseline?.defaults) return 0;
    const d = peerBaseline.defaults as Record<string, number>;
    const income = d.incomeMedian ?? 0;
    const expenses = PEER_EXPENSE_KEYS.reduce((s, k) => s + (d[k] ?? 0), 0);
    const taxes = d.direct_taxes ?? 0;
    return income - expenses - taxes;
  }, [peerBaseline]);

  const empiricalNetMonthly = useMemo(() => {
    if (!peerBaseline?.defaults) return 0;
    const d = peerBaseline.defaults as Record<string, number>;
    return (d.incomeMedian ?? 0) * ((d.savings_rate ?? 0) / 100);
  }, [peerBaseline]);

  // ── Budgetplan recurring plan — fetch for current + next 2 years ──
  const currentYear = new Date().getFullYear();

  const { data: planY0 = [] } = useQuery<PlanEntry[]>({
    queryKey: ["recurring-plan", currentYear],
    queryFn: () => recurringPlanApi.list({ year: currentYear }).then((r) => r.data as PlanEntry[]),
    staleTime: 5 * 60_000,
  });
  const { data: planY1 = [] } = useQuery<PlanEntry[]>({
    queryKey: ["recurring-plan", currentYear + 1],
    queryFn: () => recurringPlanApi.list({ year: currentYear + 1 }).then((r) => r.data as PlanEntry[]),
    staleTime: 5 * 60_000,
  });
  const { data: planY2 = [] } = useQuery<PlanEntry[]>({
    queryKey: ["recurring-plan", currentYear + 2],
    queryFn: () => recurringPlanApi.list({ year: currentYear + 2 }).then((r) => r.data as PlanEntry[]),
    staleTime: 5 * 60_000,
  });

  // Compute monthly budget plan points for the full forecast horizon
  const budgetPlanPoints = useMemo((): BudgetPlanPoint[] => {
    const planByYear: Record<number, PlanEntry[]> = {
      [currentYear]:     planY0,
      [currentYear + 1]: planY1,
      [currentYear + 2]: planY2,
    };
    const today = new Date();
    const points: BudgetPlanPoint[] = [];

    // Like the forecast, start with next month.
    for (let i = 1; i <= selectedHorizon.months; i++) {
      const d = new Date(today.getFullYear(), today.getMonth() + i, 1);
      const year = d.getFullYear();
      const month = d.getMonth() + 1; // 1–12
      const monthKey = `${year}-${String(month).padStart(2, "0")}`;

      // For years beyond our fetched range, repeat the last available year's entries
      const entries = planByYear[year] ?? planY2;
      let income = 0;
      let expense = 0;

      for (const entry of entries) {
        if (applicableMonths(entry, year).includes(month)) {
          const amt = planMonthlyAmount(entry);
          if (amt > 0) income += amt;
          else expense += amt; // already negative
        }
      }
      // Only add point if there's actual plan data
      if (income !== 0 || expense !== 0) {
        points.push({ month: monthKey, income, expense, net: income + expense });
      }
    }
    return points;
  }, [planY0, planY1, planY2, selectedHorizon, currentYear]);

  // Categories for supercategory resolution of budget plan entries
  const { data: categories = [] } = useQuery({
    queryKey: ["categories"],
    queryFn: () => categoriesApi.list().then((r) => r.data),
    staleTime: 10 * 60_000,
  });

  const catById = useMemo(() =>
    new Map((categories as Array<{ id: number; name: string; icon?: string }>).map((c) => [c.id, c])),
    [categories]
  );

  const VALID_SC_ID_SET = useMemo(() => new Set(CHART_SC_ORDER), []);

  // Per-supercategory expense breakdown for the BudgetStackedBarChart "Budgetplan" mode
  const budgetPlanByMonth = useMemo((): Record<string, Record<string, number>> => {
    const planByYear: Record<number, PlanEntry[]> = {
      [currentYear]:     planY0,
      [currentYear + 1]: planY1,
      [currentYear + 2]: planY2,
    };
    const today = new Date();
    const result: Record<string, Record<string, number>> = {};

    for (let i = 1; i <= selectedHorizon.months; i++) {
      const d = new Date(today.getFullYear(), today.getMonth() + i, 1);
      const year = d.getFullYear();
      const month = d.getMonth() + 1;
      const monthKey = `${year}-${String(month).padStart(2, "0")}`;
      const entries = planByYear[year] ?? planY2;

      for (const entry of entries) {
        // Only expense entries (negative amount)
        if (entry.amount >= 0) continue;
        if (!applicableMonths(entry, year).includes(month)) continue;

        const amt = Math.abs(planMonthlyAmount(entry));
        let scId = "sonstiges";

        const cat = entry.category_id != null ? catById.get(entry.category_id) : null;
        if (cat) {
          const icon = String((cat as any).icon ?? "").trim().toLowerCase();
          if (VALID_SC_ID_SET.has(icon)) {
            scId = icon;
          } else {
            const sc = resolveSuperCategoryFromList(superCategories, (cat as any).name, false);
            if (sc && sc.id !== "sparen") scId = sc.id;
          }
        } else {
          const sc = resolveSuperCategoryFromList(superCategories, entry.description, false);
          if (sc && sc.id !== "sparen") scId = sc.id;
        }

        if (!result[monthKey]) result[monthKey] = {};
        result[monthKey][scId] = (result[monthKey][scId] ?? 0) + amt;
      }
    }
    return result;
  }, [planY0, planY1, planY2, selectedHorizon, currentYear, catById, superCategories, VALID_SC_ID_SET]);

  // Saved scenarios keep their basis, so each view can be reopened as it was.
  const { data: savedScenarios = [] } = useQuery<SavedScenario[]>({
    queryKey: ["forecast-scenarios"],
    queryFn: () => forecastingApi.listScenarios().then((r) => r.data),
  });

  const saveMutation = useMutation({
    mutationFn: (name: string) =>
      forecastingApi.generate({ ...forecastPayload, save_as: name, what_if: whatIf[basis] }).then((r) => r.data),
    onSuccess: () => {
      setScenarioName("");
      queryClient.invalidateQueries({ queryKey: ["forecast-scenarios"] });
    },
  });

  function loadScenario(id: number) {
    const p = savedScenarios.find((sc) => sc.id === id)?.parameters;
    if (!p) return;
    const savedBasis = p.basis ?? "actual";
    setBasis(savedBasis);
    setWhatIf((prev) => ({ ...prev, [savedBasis]: p.what_if ?? NO_VARIANTS }));
    if (p.what_if?.some((changes) => changes.length > 0)) setTab("whatif");
    const h = HORIZONS.find((x) => x.months === p.horizon_months);
    if (h) setHorizon(h.key);
    if (p.peer_profile) setPeerProfile(p.peer_profile);
  }

  // Historical data for chart (API returns `expenses` as positive number)
  const historicalPoints: HistoricalPoint[] = useMemo(() => {
    return (historicalSummary ?? []).map((row) => ({
      month: `${row.year}-${String(row.month).padStart(2, "0")}`,
      income: row.income,
      expense: row.expenses ?? 0,
      net: row.net,
    }));
  }, [historicalSummary]);

  // Forecast data for chart
  const forecastPoints: ForecastPoint[] = useMemo(() => {
    return (forecast?.forecast ?? []).map((f) => ({
      month: f.month,
      predicted_income: f.predicted_income,
      predicted_expense: f.predicted_expense,
      net: f.net,
      confidence_low: f.confidence_low,
      confidence_high: f.confidence_high,
      peer_calibrated: f.peer_calibrated,
    }));
  }, [forecast]);

  // Categories for the table tab
  const categoryNames = useMemo(() => {
    const cats = new Set<string>();
    forecast?.forecast?.forEach((f) =>
      Object.keys(f.category_breakdown).forEach((c) => cats.add(c))
    );
    return [...cats].sort();
  }, [forecast]);

  const isRunning = isLoading || isFetching;

  return (
    <div className="space-y-5 animate-fade-in">

      {/* ── Header ── */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-light text-text-primary flex items-center gap-2">
            <Brain className="w-6 h-6 text-accent" />
            Budgetprognose
          </h1>
          <p className="text-text-tertiary text-base mt-1">
            {t("pages:ui.ki_gestuetzte_vorhersage_historische_analyse")}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {savedScenarios.length > 0 && (
            <select
              aria-label={t("pages:ui.scenario")}
              value=""
              onChange={(e) => e.target.value && loadScenario(Number(e.target.value))}
              className="input text-base w-44"
            >
              <option value="">{t("pages:ui.scenario")}…</option>
              {savedScenarios.map((sc) => (
                <option key={sc.id} value={sc.id}>
                  {sc.name} · {t(sc.parameters.basis === "empirical" ? "common:sources.empirical" : "common:sources.actual")}
                </option>
              ))}
            </select>
          )}
          {/* Save scenario */}
          <div className="flex gap-1">
            <input
              type="text"
              placeholder="Szenario speichern…"
              value={scenarioName}
              onChange={(e) => setScenarioName(e.target.value)}
              className="input-field text-base w-44"
            />
            <button
              onClick={() => scenarioName && saveMutation.mutate(scenarioName)}
              disabled={!scenarioName || saveMutation.isPending}
              className="btn-secondary flex items-center gap-1 text-base"
            >
              <FloppyDisk className="w-3.5 h-3.5" />
            </button>
          </div>
          <button
            onClick={() => refetch()}
            disabled={isRunning}
            className="btn-secondary flex items-center gap-2 text-base"
          >
            <Refresh className={`w-4 h-4 ${isRunning ? "animate-spin" : ""}`} />
            Neu
          </button>
        </div>
      </div>

      {/* ── Basis: Reale vs. Empirische Angaben ── */}
      <div className="flex flex-wrap gap-2 items-center">
        {(["actual", "empirical"] as const).map((b) => (
          <button
            key={b}
            onClick={() => setBasis(b)}
            className={clsx("toggle-btn", basis === b && "active")}
          >
            {t(b === "actual" ? "common:sources.actual" : "common:sources.empirical")}
          </button>
        ))}
      </div>

      {/* ── Horizon selector ── */}
      <div className="flex flex-wrap gap-2 items-center">
        <span className="text-text-tertiary text-sm font-medium mr-1">Zeithorizont:</span>
        {HORIZONS.map((h) => (
          <button
            key={h.key}
            onClick={() => setHorizon(h.key)}
            className={clsx("toggle-btn", horizon === h.key && "active")}
          >
            {t(h.label)}
          </button>
        ))}
      </div>

      {/* ── Data quality banner ── */}
      {forecast && (
        <div className={`msg ${
          basis === "actual" && (forecast.data_months ?? 0) < 3 ? "msg-warning" : "msg-success"
        }`}>
          <InfoCircle />
          <span>
            {basis === "empirical"
              ? forecast.total_monthly_income_mean === 0 && forecast.total_monthly_expense_mean === 0
                ? "Noch keine empirischen Angaben erfasst — fülle zuerst den Wizard aus."
                : "Annahmen aus den empirischen Angaben: feste Monatsbeträge, ohne Kontoauszüge."
              : (forecast.data_months ?? 0) < 3
                ? `Nur ${forecast.data_months} Monate Transaktionsdaten — die Prognose ist entsprechend unsicher.`
                : `${forecast.data_months} Monate Transaktionshistorie analysiert (${forecast.first_date} – ${forecast.last_date}).`
            }
            {" "}Ø Einnahmen: {fmtFc(forecast.total_monthly_income_mean)}/Mt · Ø Ausgaben: {fmtFc(forecast.total_monthly_expense_mean)}/Mt
          </span>
        </div>
      )}

      {/* ── Peer-group settings (collapsible) ── */}
      <div className="card py-3">
        <button
          className="flex items-center justify-between w-full text-base text-text-secondary hover:text-text-primary"
          onClick={() => setShowPeerSettings(!showPeerSettings)}
        >
          <span className="font-medium">Peer-Gruppe Kalibrierung</span>
          <NavArrowDown className={`w-4 h-4 transition-transform ${showPeerSettings ? "rotate-180" : ""}`} />
        </button>
        {showPeerSettings && (
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 mt-4">
            <div>
              <label className="text-text-tertiary text-xs mb-1 block">Altersgruppe</label>
              <select
                value={peerProfile.age_group}
                onChange={(e) => setPeerProfile((p) => ({ ...p, age_group: e.target.value }))}
                className="input-field text-base w-full"
              >
                {AGE_GROUPS.map((g) => <option key={g} value={g}>{g}</option>)}
              </select>
            </div>
            <div>
              <label className="text-text-tertiary text-xs mb-1 block">{t("pages:ui.haushalt")}</label>
              <select
                value={peerProfile.household_type}
                onChange={(e) => setPeerProfile((p) => ({ ...p, household_type: e.target.value }))}
                className="input-field text-base w-full"
              >
                {HOUSEHOLD_TYPES.map((h) => <option key={h.value} value={h.value}>{t(h.label)}</option>)}
              </select>
            </div>
            <div>
              <label className="text-text-tertiary text-xs mb-1 block">{t("pages:misc.r25")}</label>
              <select
                value={peerProfile.employment_status}
                onChange={(e) => setPeerProfile((p) => ({ ...p, employment_status: e.target.value }))}
                className="input-field text-base w-full"
              >
                {EMPLOYMENT.map((e) => <option key={e.value} value={e.value}>{t(e.label)}</option>)}
              </select>
            </div>
            <div>
              <label className="text-text-tertiary text-xs mb-1 block">Einkommen</label>
              <select
                value={peerProfile.income_level}
                onChange={(e) => setPeerProfile((p) => ({ ...p, income_level: e.target.value }))}
                className="input-field text-base w-full"
              >
                {INCOME_LEVELS.map((l) => <option key={l.value} value={l.value}>{t(l.label)}</option>)}
              </select>
            </div>
            <div>
              <label className="text-text-tertiary text-xs mb-1 block">Kanton</label>
              <input
                type="text"
                maxLength={2}
                value={peerProfile.canton}
                onChange={(e) => setPeerProfile((p) => ({ ...p, canton: e.target.value.toUpperCase() }))}
                className="input-field text-base w-full uppercase"
                placeholder="ZH"
              />
            </div>
          </div>
        )}
      </div>

      {/* ── Tabs ── */}
      <div className="flex gap-1 border-b border-border overflow-x-auto scrollbar-hide">
        {TABS.map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={`flex items-center gap-2 px-4 py-2 text-base font-medium whitespace-nowrap shrink-0 border-b-2 transition-colors -mb-px ${
              tab === key
                ? "border-accent text-accent"
                : "border-transparent text-text-secondary hover:text-text-primary"
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            {t(label)}
          </button>
        ))}
      </div>

      {/* ── Loading skeleton ── */}
      {isRunning && (
        <div className="card h-72 flex items-center justify-center animate-pulse">
          <div className="text-center space-y-2">
            <Brain className="w-8 h-8 text-accent mx-auto animate-pulse" />
            <p className="text-text-secondary text-base">{t("pages:misc.r26")}</p>
            <p className="text-text-tertiary text-sm">
              {t("pages:ui.zeitreihen_analyse_saisonalitaet_peer_kalibr")}
            </p>
          </div>
        </div>
      )}

      {/* ── Tab: Übersicht ── */}
      {!isRunning && tab === "overview" && (
        <div className="space-y-4">
          {/* KPI row */}
          {forecast && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {[
                {
                  label: "pages:ui.prognose_einnahmen",
                  value: fmtFc(
                    (forecast.forecast ?? []).reduce((s, f) => s + f.predicted_income, 0) /
                      Math.max(forecast.forecast?.length ?? 1, 1)
                  ),
                  color: "text-gain",
                },
                {
                  label: "pages:ui.prognose_ausgaben",
                  value: fmtFc(
                    (forecast.forecast ?? []).reduce((s, f) => s + f.predicted_expense, 0) /
                      Math.max(forecast.forecast?.length ?? 1, 1)
                  ),
                  color: "text-loss",
                },
                {
                  label: "pages:ui.netto_monat",
                  value: fmtFc(
                    (forecast.forecast ?? []).reduce((s, f) => s + f.net, 0) /
                      Math.max(forecast.forecast?.length ?? 1, 1)
                  ),
                  color: (forecast.forecast ?? []).reduce((s, f) => s + f.net, 0) >= 0
                    ? "text-gain" : "text-loss",
                },
                {
                  label: "pages:ui.konfidenz_band",
                  value: `±${fmtFc(
                    (forecast.forecast ?? []).reduce(
                      (s, f) => s + (f.confidence_high - f.confidence_low) / 2,
                      0
                    ) / Math.max(forecast.forecast?.length ?? 1, 1)
                  )}`,
                  color: "text-text-secondary",
                },
              ].map(({ label, value, color }) => (
                <div key={label} className="card py-3">
                  <p className="text-text-tertiary text-xs mb-1">{t(label)}</p>
                  <p className={`text-2xl font-mono font-light ${color}`}>{value}</p>
                </div>
              ))}
            </div>
          )}

          {/* Main chart */}
          <div className="card">
            <h2 className="text-text-primary font-semibold text-base mb-4">
              {t("pages:ui.historisch_vs_prognose_netto_cashflow")}
            </h2>
            {historicalPoints.length === 0 && forecastPoints.length === 0 ? (
              <div className="h-64 flex items-center justify-center text-text-tertiary text-base">
                {t("pages:ui.keine_daten_importiere_zuerst_kontoauszuege")}
              </div>
            ) : (
              <ForecastComparisonChart
                historical={historicalPoints}
                forecast={forecastPoints}
                budgetPlanPoints={budgetPlanPoints}
                peerNetMonthly={peerNetMonthly}
                empiricalNetMonthly={empiricalNetMonthly}
                height={300}
              />
            )}
          </div>

          {/* Stacked bar: Historisch = real transactions, Prognose = wizard empirical */}
          <BudgetStackedBarChart
            historicalData={categorySummary ?? []}
            forecastData={forecast?.forecast ?? []}
            historicalAxisMonths={historicalPoints.map((p) => p.month)}
            forecastAxisMonths={forecastPoints.map((p) => p.month)}
            wizardData={basis === "empirical" ? wizardState : null}
            budgetPlanByMonth={budgetPlanByMonth}
            budgetPlanMonths={budgetPlanPoints.map((p) => p.month)}
            height={320}
          />
        </div>
      )}

      {/* ── Tab: Monatlich ── */}
      {!isRunning && tab === "monthly" && (
        <div className="space-y-4">
          {(forecast?.forecast ?? []).length === 0 ? (
            <div className="card text-center py-12 text-text-tertiary text-base">
              Keine Prognosedaten
            </div>
          ) : (
            <>
              {selectedMonth && (() => {
                const detail = forecast?.forecast?.find((f) => f.month === selectedMonth);
                if (!detail) return null;
                return (
                  <div className="card">
                    <h3 className="text-text-primary font-semibold text-base mb-3">
                      Detailansicht: {formatMonthShort(selectedMonth)}
                    </h3>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {Object.entries(detail.category_breakdown)
                        .sort((a, b) => Math.abs(b[1].predicted) - Math.abs(a[1].predicted))
                        .map(([cat, vals]) => (
                          <div
                            key={cat}
                            className="flex items-center justify-between p-box-sm bg-bg-surface2 rounded-lg text-sm"
                          >
                            <div className="flex items-center gap-1">
                              <div
                                className="w-2 h-2 rounded-full flex-shrink-0"
                                style={{ background: categoryColor(cat) }}
                              />
                              <span className="text-text-secondary">{cat}</span>
                            </div>
                            <span className={vals.predicted >= 0 ? "text-gain font-mono" : "text-loss font-mono"}>
                              {fmtFc(vals.predicted)}
                            </span>
                          </div>
                        ))}
                    </div>
                  </div>
                );
              })()}

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                {forecast!.forecast.map((f) => (
                  <ForecastCard
                    key={f.month}
                    data={f}
                    isSelected={selectedMonth === f.month}
                    onClick={() =>
                      setSelectedMonth(selectedMonth === f.month ? null : f.month)
                    }
                  />
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* ── Tab: Kategorien ── */}
      {!isRunning && tab === "categories" && (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border">
                <th className="text-left py-2 pr-4 text-text-tertiary font-medium">{t("table.category")}</th>
                {(forecast?.forecast ?? []).slice(0, 12).map((f) => (
                  <th key={f.month} className="text-right py-2 px-2 text-text-tertiary font-medium whitespace-nowrap">
                    {formatMonthShort(f.month)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {categoryNames.map((cat) => (
                <tr key={cat} className="border-b border-border/30 hover:bg-bg-surface2">
                  <td className="py-2 pr-4">
                    <div className="flex items-center gap-1">
                      <div
                        className="w-2 h-2 rounded-full flex-shrink-0"
                        style={{ background: categoryColor(cat) }}
                      />
                      <span className="text-text-primary font-medium">{cat}</span>
                    </div>
                  </td>
                  {(forecast?.forecast ?? []).slice(0, 12).map((f) => {
                    const val = f.category_breakdown[cat]?.predicted ?? 0;
                    return (
                      <td
                        key={f.month}
                        className={`text-right py-2 px-2 font-mono whitespace-nowrap ${
                          val >= 0 ? "text-gain/90" : "text-loss/90"
                        }`}
                      >
                        {fmtFc(val)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-border">
                <td className="py-2 pr-4 text-text-tertiary font-medium">{t("pages:ui.netto")}</td>
                {(forecast?.forecast ?? []).slice(0, 12).map((f) => (
                  <td
                    key={f.month}
                    className={`text-right py-2 px-2 font-mono font-semibold ${
                      f.net >= 0 ? "text-gain" : "text-loss"
                    }`}
                  >
                    {fmtFc(f.net)}
                  </td>
                ))}
              </tr>
            </tfoot>
          </table>
          {(forecast?.forecast?.length ?? 0) > 12 && (
            <p className="text-text-tertiary text-xs mt-3">
              {t("pages:hints.first12Months", { count: forecast!.forecast.length })}
            </p>
          )}
        </div>
      )}

      {/* ── Tab: Was wäre wenn ── */}
      {!isRunning && tab === "whatif" && (
        <WhatIfPanel
          forecast={forecast?.forecast ?? []}
          currency={forecastCcy}
          variants={whatIf[basis]}
          onChange={(next) => setWhatIf((prev) => ({ ...prev, [basis]: next }))}
        />
      )}

      {/* ── Tab: Ruhestand ── */}
      {!isRunning && tab === "retirement" && (
        <RetirementPlanner
          currentNetWorth={totalBalance}
          monthlyNetMean={
            forecast
              ? (forecast.total_monthly_income_mean - forecast.total_monthly_expense_mean)
              : 0
          }
          dateOfBirth={user?.date_of_birth ?? null}
        />
      )}
    </div>
  );
}
