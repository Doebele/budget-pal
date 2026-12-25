/**
 * Budgetvorschlag aus den echten Ausgaben: prüfen, anpassen, übernehmen.
 * Gerechnet wird im Backend (`services/budget_suggestion.py`); hier wird nur
 * ausgewählt. Beträge sind Monatswerte in CHF, wie die Budgets selbst.
 */
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { clsx } from "clsx";

import { budgetApi, type BudgetSuggestion } from "@/lib/api";
import { useTaxonomy } from "@/lib/categories";
import { formatDate } from "@/lib/format";
import { Xmark } from "@/lib/icons";
import { formatAmount } from "@/lib/theme";

type Row = BudgetSuggestion["categories"][number];
interface Draft { selected: boolean; amount: string }

const chf = (n: number) => formatAmount(n, "CHF", 0);

/** `YYYY-MM-DD` als lokaler Monat; `new Date(iso)` läse es als UTC. */
const monthLabel = (iso: string) => {
  const [y, m] = iso.split("-").map(Number);
  return formatDate(new Date(y, m - 1, 1), { month: "long", year: "numeric" });
};

/** Bekannte Fixkosten bleiben, wie sie erfasst sind, bis man sie anwählt. */
const preselected = (r: Row) => r.suggested !== r.current && !(r.fixed && r.current > 0);

export default function BudgetSuggestionSidebar({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { superCategories } = useTaxonomy();
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});

  const { data, isError } = useQuery({
    queryKey: ["budget-suggestion"],
    queryFn: () => budgetApi.suggestion().then((r) => r.data),
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false, // sonst gingen Eingaben verloren
  });

  useEffect(() => {
    if (!data) return;
    setDrafts(Object.fromEntries(
      data.categories.map((r) => [r.id, { selected: preselected(r), amount: String(r.suggested) }]),
    ));
  }, [data]);

  useEffect(() => {
    const fn = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", fn);
    return () => window.removeEventListener("keydown", fn);
  }, [onClose]);

  const chosen = Object.entries(drafts).filter(([, d]) => d.selected);
  const amounts = Object.fromEntries(chosen.map(([id, d]) => [id, Number(d.amount)]));
  const valid = chosen.length > 0 && Object.values(amounts).every((a) => a > 0 && a <= 1_000_000);

  const apply = useMutation({
    mutationFn: () => budgetApi.applySuggestion(amounts),
    onSuccess: () => {
      // Dashboard, Analyse, Warnungen und Prognose rechnen alle mit den Budgets
      queryClient.invalidateQueries();
      onClose();
    },
  });

  const patch = (id: string, change: Partial<Draft>) =>
    setDrafts((prev) => ({ ...prev, [id]: { ...prev[id], ...change } }));

  const renderRow = (r: Row) => {
    const sc = superCategories.find((s) => s.id === r.id);
    const label = sc?.label ?? r.label;
    const draft = drafts[r.id];
    if (!draft) return null;
    // Nur erwähnen, wenn einzelne teure Monate den Schnitt deutlich anheben
    const uneven = r.typical < r.average * 0.75;
    return (
      <div key={r.id} className="flex items-center gap-3 py-3">
        <label className="flex items-start gap-3 flex-1 min-w-0 cursor-pointer">
          <input
            type="checkbox"
            checked={draft.selected}
            onChange={(e) => patch(r.id, { selected: e.target.checked })}
            className="accent-accent mt-1 shrink-0"
          />
          <span className="min-w-0">
            <span className="flex items-center gap-2 text-text-primary text-base">
              {sc && <sc.icon className="w-4 h-4 shrink-0" style={{ color: sc.color }} />}
              <span className="truncate">{label}</span>
            </span>
            <span className="block text-text-tertiary text-sm mt-1">
              {t("pages:suggest.average", { amount: chf(r.average) })}
              {" · "}
              {r.current > 0
                ? t("pages:suggest.current", { amount: chf(r.current) })
                : t("pages:suggest.noCurrent")}
            </span>
            {uneven && (
              <span className="block text-text-tertiary text-sm">
                {t("pages:suggest.uneven", { amount: chf(r.typical) })}
              </span>
            )}
          </span>
        </label>
        <input
          type="number"
          min="1"
          step="5"
          inputMode="decimal"
          value={draft.amount}
          aria-label={t("pages:suggest.amountLabel", { category: label })}
          onChange={(e) => patch(r.id, { amount: e.target.value, selected: true })}
          className={clsx("input input-amount text-base !w-28 shrink-0", !draft.selected && "opacity-50")}
        />
      </div>
    );
  };

  const groups = [
    { key: "everyday", rows: data?.categories.filter((r) => !r.fixed) ?? [] },
    { key: "fixed", rows: data?.categories.filter((r) => r.fixed) ?? [] },
  ].filter((g) => g.rows.length > 0);

  return (
    <>
      <div className="fixed inset-0 !mt-0 bg-black/40 backdrop-blur-sm z-40" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="budget-suggestion-title"
        className="fixed right-0 top-0 bottom-0 !mt-0 w-full max-w-lg bg-bg-surface border-l border-border flex flex-col z-50 shadow-2xl"
      >
        <div className="shrink-0 px-5 py-4 border-b border-border bg-bg-surface2">
          <div className="flex items-center justify-between gap-2">
            <h2 id="budget-suggestion-title" className="text-text-primary font-semibold text-lg">
              {t("pages:suggest.title")}
            </h2>
            <button
              type="button"
              onClick={onClose}
              aria-label={t("pages:suggest.close")}
              className="p-1 rounded-lg text-text-tertiary hover:text-text-primary transition-colors"
            >
              <Xmark className="w-5 h-5" />
            </button>
          </div>
          {data?.period_start && data.period_end && (
            <p className="text-text-tertiary text-sm mt-1">
              {t("pages:suggest.basis", {
                count: data.months,
                from: monthLabel(data.period_start),
                to: monthLabel(data.period_end),
              })}
            </p>
          )}
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4">
          {isError ? (
            <p className="text-text-tertiary text-base">{t("pages:suggest.loadError")}</p>
          ) : !data ? (
            <div className="h-56 rounded-lg bg-bg-surface2 animate-pulse" />
          ) : groups.length === 0 ? (
            <p className="text-text-secondary text-base">
              {t("pages:suggest.tooFew", { needed: data.months_needed, have: data.months })}{" "}
              <Link to="/import" className="text-accent hover:underline">{t("pages:month.import")}</Link>
            </p>
          ) : (
            <div className="space-y-6">
              {groups.map(({ key, rows }) => (
                <section key={key}>
                  <h3 className="text-text-primary font-semibold text-base">{t(`pages:month.${key}`)}</h3>
                  {key === "fixed" && (
                    <p className="text-text-tertiary text-sm mt-1">{t("pages:suggest.fixedHint")}</p>
                  )}
                  <div className="divide-y divide-border-subtle">{rows.map(renderRow)}</div>
                </section>
              ))}
            </div>
          )}
        </div>

        {groups.length > 0 && (
          <div className="shrink-0 border-t border-border bg-bg-surface2 px-5 py-4 space-y-3">
            <p className="text-text-tertiary text-sm">{t("pages:suggest.applyHint")}</p>
            {apply.isError && (
              <p className="text-loss text-sm">{t("pages:ui.fehler_beim_speichern_bitte_erneut_versuchen")}</p>
            )}
            <button
              type="button"
              onClick={() => apply.mutate()}
              disabled={!valid || apply.isPending}
              className="btn-primary w-full disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {t("pages:suggest.apply", { count: chosen.length })}
            </button>
          </div>
        )}
      </div>
    </>
  );
}
