import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { clsx } from "clsx";

import { budgetApi, type MonthOverview as MonthData } from "@/lib/api";
import { useTaxonomy } from "@/lib/categories";
import { formatDate } from "@/lib/format";
import { ArrowRight, NavArrowLeft, NavArrowRight } from "@/lib/icons";
import { formatAmount, formatAmountRounded } from "@/lib/theme";
import BudgetSuggestionSidebar from "@/components/budget/BudgetSuggestionSidebar";
import ProgressBar from "@/components/ui/ProgressBar";

type Category = MonthData["categories"][number];

/** `YYYY-MM-DD` als lokales Datum; `new Date(iso)` läse es als UTC. */
function localDate(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}

/**
 * «Wie viel kann ich diesen Monat noch ausgeben?»
 *
 * Das Budget (Empirische Angaben) und die Ausgaben (Reale Angaben) stehen
 * nebeneinander und werden nie gemischt. Gerechnet wird im Backend, mit
 * denselben Zahlen wie bei den Budgetwarnungen.
 */
export default function MonthOverview() {
  const { t } = useTranslation();
  const [shown, setShown] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() + 1 };
  });

  const [showSuggestion, setShowSuggestion] = useState(false);

  const { data, isError, isPlaceholderData } = useQuery({
    queryKey: ["budget-month", shown.year, shown.month],
    queryFn: () => budgetApi.month(shown.year, shown.month).then((r) => r.data),
    placeholderData: keepPreviousData,
    // Nach Import oder Umkategorisieren soll der Rest sofort stimmen
    staleTime: 0,
  });

  const now = new Date();
  const isThisMonth = shown.year === now.getFullYear() && shown.month === now.getMonth() + 1;
  const step = (delta: number) =>
    setShown(({ year, month }) => {
      const d = new Date(year, month - 1 + delta, 1);
      return { year: d.getFullYear(), month: d.getMonth() + 1 };
    });

  if (isError && !data) {
    return <div className="card text-text-tertiary text-sm">{t("pages:month.loadError")}</div>;
  }
  if (!data) return <div className="card h-56 animate-pulse" />;

  const ccy = data.reference_currency;
  const over = data.remaining < 0;
  const everyday = data.categories.filter((c) => !c.fixed);
  const fixed = data.categories.filter((c) => c.fixed);

  return (
    <div className={clsx("space-y-4 transition-opacity", isPlaceholderData && "opacity-60")}>
      <section className="card">
        <div className="flex items-center gap-1 -ml-1 mb-3">
          <button
            type="button"
            onClick={() => step(-1)}
            aria-label={t("pages:month.previous")}
            className="p-1 rounded hover:bg-bg-surface2 text-text-tertiary hover:text-text-primary transition-colors"
          >
            <NavArrowLeft className="w-4 h-4" />
          </button>
          <h2 className="text-text-primary text-base font-semibold min-w-32 text-center">
            {formatDate(new Date(shown.year, shown.month - 1, 1), { month: "long", year: "numeric" })}
          </h2>
          <button
            type="button"
            onClick={() => step(1)}
            disabled={isThisMonth}
            aria-label={t("pages:month.next")}
            className="p-1 rounded enabled:hover:bg-bg-surface2 text-text-tertiary enabled:hover:text-text-primary transition-colors disabled:opacity-30"
          >
            <NavArrowRight className="w-4 h-4" />
          </button>
        </div>

        {data.has_budget ? (
          <>
            <p className="text-text-tertiary text-sm">
              {over
                ? t("pages:month.overspent")
                : data.is_current
                  ? t("pages:month.available")
                  : t("pages:month.leftOver")}
            </p>
            <p className={clsx("text-3xl font-mono font-light mt-1", over ? "text-loss" : "text-text-primary")}>
              {formatAmountRounded(Math.abs(data.remaining), ccy, 1_000)}
            </p>
            {data.per_day !== null && !over && (
              <p className="text-text-secondary text-base mt-1">
                {t("pages:month.perDay", {
                  amount: formatAmount(data.per_day, ccy, 0),
                  count: data.days_left,
                })}
              </p>
            )}
            <ProgressBar
              className="mt-4"
              size="md"
              value={(data.spent / data.budget) * 100}
              color={over ? "var(--loss)" : undefined}
              label={t("pages:month.ofBudget", {
                spent: formatAmount(data.spent, ccy, 0),
                budget: formatAmount(data.budget, ccy, 0),
              })}
            />
            <p className="text-text-secondary text-sm mt-2">
              {t("pages:month.spentOf", {
                spent: formatAmount(data.spent, ccy, 0),
                budget: formatAmount(data.budget, ccy, 0),
              })}
            </p>
            <p className="text-text-tertiary text-sm mt-1">
              {t("pages:month.scope")}
              {data.is_current && data.has_bookings && data.last_booking && (
                <> {t("pages:month.asOf", { date: formatDate(localDate(data.last_booking), { day: "numeric", month: "long" }) })}.</>
              )}
            </p>
          </>
        ) : (
          <p className="text-text-secondary text-base">
            {t("pages:month.noBudget")}{" "}
            <Link to="/wizard" className="text-accent hover:underline">{t("pages:month.createBudget")}</Link>
          </p>
        )}
        <button
          type="button"
          onClick={() => setShowSuggestion(true)}
          className="mt-3 text-accent text-sm hover:underline"
        >
          {t("pages:suggest.open")}
        </button>

        {data.has_budget && !data.has_bookings && (
          <p className="mt-3 rounded-lg bg-bg-surface2 p-box-sm text-text-secondary text-sm">
            {t("pages:month.noBookings")}{" "}
            <Link to="/import" className="text-accent hover:underline">{t("pages:month.import")}</Link>
          </p>
        )}
      </section>

      {(data.categories.length > 0 || data.is_current) && (
        <div className={clsx("grid grid-cols-1 gap-4 items-start", data.is_current && "xl:grid-cols-3")}>
          {data.categories.length > 0 && (
            <section className={clsx("card space-y-6", data.is_current && "xl:col-span-2")}>
              <CategoryGroup title={t("pages:month.everyday")} rows={everyday} ccy={ccy} isCurrent={data.is_current} />
              <CategoryGroup title={t("pages:month.fixed")} rows={fixed} ccy={ccy} isCurrent={data.is_current} />
            </section>
          )}
          {data.is_current && (
            <section className={clsx("card", data.categories.length === 0 && "xl:col-span-3")}>
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-text-primary font-semibold text-base">{t("pages:month.upcoming")}</h3>
                <Link to="/budgetplan" className="text-accent text-sm flex items-center gap-1 hover:text-accent-light">
                  {t("pages:month.plan")} <ArrowRight className="w-3 h-3" />
                </Link>
              </div>
              {data.upcoming.length === 0 ? (
                <p className="text-text-tertiary text-sm">{t("pages:month.noUpcoming")}</p>
              ) : (
                <ul className="space-y-3">
                  {data.upcoming.map((u) => (
                    <li key={u.id} className="flex items-baseline justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-text-primary text-sm truncate">{u.description}</p>
                        <p className="text-text-tertiary text-sm">
                          {formatDate(localDate(u.due_date), { weekday: "short", day: "numeric", month: "long" })}
                        </p>
                      </div>
                      <span className="text-text-primary text-sm font-mono shrink-0">
                        {formatAmount(u.amount, ccy)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </div>
      )}
      {showSuggestion && <BudgetSuggestionSidebar onClose={() => setShowSuggestion(false)} />}
    </div>
  );
}

function CategoryGroup({ title, rows, ccy, isCurrent }: {
  title: string;
  rows: Category[];
  ccy: string;
  isCurrent: boolean;
}) {
  const { t } = useTranslation();
  const { superCategories } = useTaxonomy();
  if (rows.length === 0) return null;

  /** Rundungsdifferenzen unter 1 % (Miete 1'850.05) sind keine Überschreitung. */
  const status = (c: Category): { text: string; over: boolean } => {
    if (c.budget <= 0) return { text: t("pages:month.withoutBudget"), over: false };
    if (c.spent > c.budget * 1.01) {
      return { text: t("pages:month.over", { amount: formatAmount(-c.remaining, ccy, 0) }), over: true };
    }
    if (Math.abs(c.remaining) <= c.budget * 0.01) return { text: t("pages:month.paid"), over: false };
    return { text: t(isCurrent ? "pages:month.left" : "pages:month.unused", { amount: formatAmount(c.remaining, ccy, 0) }), over: false };
  };

  return (
    <div>
      <h3 className="text-text-primary font-semibold text-base mb-3">{title}</h3>
      <div className="space-y-3">
        {rows.map((c) => {
          const sc = superCategories.find((s) => s.id === c.id);
          const label = sc?.label ?? c.label;
          const { text, over } = status(c);
          const spent = formatAmount(c.spent, ccy, 0);
          return (
            <div key={c.id}>
              <div className="flex items-center justify-between gap-3 mb-1">
                <span className="flex items-center gap-2 min-w-0 text-text-secondary text-sm">
                  {sc && <sc.icon className="w-4 h-4 shrink-0" style={{ color: sc.color }} />}
                  <span className="truncate">{label}</span>
                </span>
                <span className={clsx("text-sm font-mono shrink-0", over ? "text-loss" : "text-text-primary")}>
                  {text}
                </span>
              </div>
              <ProgressBar
                value={c.budget > 0 ? (c.spent / c.budget) * 100 : 100}
                color={over ? "var(--loss)" : sc?.color}
                opacity={0.75}
                label={label}
              />
              <p className="text-text-tertiary text-2xs mt-1">
                {c.budget > 0
                  ? t("pages:month.ofBudget", { spent, budget: formatAmount(c.budget, ccy, 0) })
                  : spent}
              </p>
            </div>
          );
        })}
      </div>
    </div>
  );
}
