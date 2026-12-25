/**
 * «Was wäre wenn»: zwei Varianten neben der heutigen Prognose.
 * Die Seite hält die Varianten, damit sie Tab- und Zeitraumwechsel überleben.
 */
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { clsx } from "clsx";
import {
  CartesianGrid, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";

import { useThemeColors } from "@/hooks/useThemeColors";
import { formatDate, formatNumber } from "@/lib/format";
import { Plus, Trash } from "@/lib/icons";
import { formatAmount } from "@/lib/theme";
import {
  applyWhatIf, categoryOptions,
  type CategoryOption, type ForecastMonthBase, type WhatIfChange, type WhatIfSummary, type WhatIfVariants,
} from "@/lib/whatIf";

/** Blau/Orange: auf beiden Flächen auch bei Farbfehlsichtigkeit unterscheidbar */
const VARIANT_COLORS = {
  dark: ["#3b82f6", "#d97706"],
  light: ["#2563eb", "#c2570c"],
} as const;
const NAMES = ["pages:whatIf.variantA", "pages:whatIf.variantB"] as const;

// Auswahlwerte für neue Posten; Kategorien stehen mit Präfix «c:»
const NEW_EXPENSE = "new:expense";
const NEW_INCOME = "new:income";

const shortMonth = (m: string) => {
  const [y, mo] = m.split("-").map(Number);
  return formatDate(new Date(y, mo - 1, 1), { month: "short", year: "2-digit" });
};

interface Props {
  forecast: ForecastMonthBase[];
  currency: string;
  variants: WhatIfVariants;
  onChange: (next: WhatIfVariants) => void;
}

export default function WhatIfPanel({ forecast, currency, variants, onChange }: Props) {
  const { t } = useTranslation();
  const { theme, colors, fs } = useThemeColors();
  const variantColors = VARIANT_COLORS[theme];
  const fmt = (n: number) => formatAmount(n, currency, 0);
  // In der Tabelle steht die Währung im Titel, sonst wird sie auf dem Handy zu breit
  const num = (n: number) => formatNumber(Math.round(n) || 0);
  const signed = (n: number) => `${Math.round(n) > 0 ? "+" : ""}${num(n)}`;

  const options = useMemo(() => categoryOptions(forecast), [forecast]);
  const today = useMemo(() => applyWhatIf(forecast, []), [forecast]);
  const results = useMemo(() => variants.map((v) => applyWhatIf(forecast, v)), [forecast, variants]);

  if (options.length === 0) {
    return <div className="card text-text-tertiary text-base">{t("pages:whatIf.noData")}</div>;
  }

  const setVariant = (i: number, changes: WhatIfChange[]) =>
    onChange(i === 0 ? [changes, variants[1]] : [variants[0], changes]);

  // Eine leere Variante läge genau auf «Heute» und sagt nichts aus
  const shown = [0, 1].filter((i) => variants[i].length > 0);

  const chart = [0, ...forecast.map((_, i) => i + 1)].map((step) => ({
    label: step === 0 ? t("pages:whatIf.start") : shortMonth(forecast[step - 1].month),
    today: step === 0 ? 0 : today.cumulative[step - 1],
    v0: step === 0 ? 0 : results[0].cumulative[step - 1],
    v1: step === 0 ? 0 : results[1].cumulative[step - 1],
  }));

  const last = (s: WhatIfSummary) => s.cumulative[s.cumulative.length - 1] ?? 0;
  const rows: { label: string; value: (s: WhatIfSummary) => string; strong?: boolean }[] = [
    { label: t("pages:whatIf.income"), value: (s) => num(s.income) },
    { label: t("pages:whatIf.expense"), value: (s) => num(s.expense) },
    { label: t("pages:whatIf.net"), value: (s) => num(s.net), strong: true },
    { label: t("pages:whatIf.total", { count: forecast.length }), value: (s) => num(last(s)), strong: true },
  ];
  const axis = { fill: colors.textTertiary, fontSize: fs.xs };

  return (
    <div className="space-y-4">
      <p className="text-text-secondary text-base">{t("pages:whatIf.intro")}</p>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
        {[0, 1].map((i) => (
          <VariantEditor
            key={i}
            name={t(NAMES[i])}
            color={variantColors[i]}
            changes={variants[i]}
            options={options}
            fmt={fmt}
            onChange={(changes) => setVariant(i, changes)}
          />
        ))}
      </div>

      <div className="card overflow-x-auto">
        <h2 className="text-text-primary font-semibold text-base mb-3">{t("pages:whatIf.compare", { currency })}</h2>
        <table className="w-full text-sm">
          <thead>
            <tr className="text-text-tertiary">
              <th className="py-2 pr-3" />
              <th className="py-2 pl-3 font-medium text-right">{t("pages:whatIf.today")}</th>
              {shown.map((i) => (
                <th key={i} className="py-2 pl-3 font-medium text-right whitespace-nowrap">
                  <span className="inline-block w-2 h-2 rounded-full mr-1" style={{ background: variantColors[i] }} />
                  <span className="hidden sm:inline">{t(NAMES[i])}</span>
                  {/* Auf dem Handy nur «A»/«B», sonst wird die Tabelle abgeschnitten */}
                  <span className="sm:hidden" aria-label={t(NAMES[i])}>{"AB"[i]}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.label} className="border-t border-border-subtle">
                <th scope="row" className="py-2 pr-3 text-left font-normal text-text-secondary">{row.label}</th>
                {[today, ...shown.map((i) => results[i])].map((s, k) => (
                  <td
                    key={k}
                    className={clsx(
                      "py-2 pl-3 text-right font-mono whitespace-nowrap text-text-primary",
                      row.strong && "font-semibold",
                    )}
                  >
                    {row.value(s)}
                  </td>
                ))}
              </tr>
            ))}
            {shown.length > 0 && (
              <tr className="border-t border-border-subtle">
                <th scope="row" className="py-2 pr-3 text-left font-normal text-text-secondary">
                  {t("pages:whatIf.difference")}
                </th>
                <td />
                {shown.map((i) => {
                  const d = results[i].net - today.net;
                  return (
                    <td
                      key={i}
                      className={clsx(
                        "py-2 pl-3 text-right font-mono whitespace-nowrap",
                        Math.round(d) === 0 ? "text-text-primary" : d > 0 ? "text-gain" : "text-loss",
                      )}
                    >
                      {signed(d)}
                    </td>
                  );
                })}
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="card">
        <h2 className="text-text-primary font-semibold text-base">{t("pages:whatIf.chartTitle")}</h2>
        <p className="text-text-tertiary text-sm mt-1 mb-4">{t("pages:whatIf.chartHint")}</p>
        <ResponsiveContainer width="100%" height={280}>
          <LineChart data={chart} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
            <CartesianGrid stroke={colors.borderSubtle} vertical={false} />
            <XAxis dataKey="label" tick={axis} axisLine={false} tickLine={false} interval="preserveStartEnd" minTickGap={24} />
            <YAxis
              tick={axis} axisLine={false} tickLine={false} width={48}
              tickFormatter={(v: number) => (Math.abs(v) >= 1000 ? `${+(v / 1000).toFixed(1)}k` : String(v))}
            />
            <ReferenceLine y={0} stroke={colors.borderStrong} />
            <Tooltip
              contentStyle={{ backgroundColor: colors.bgElevated, border: `1px solid ${colors.border}`, borderRadius: "6px", fontSize: fs.sm }}
              labelStyle={{ color: colors.textPrimary }}
              itemStyle={{ color: colors.textPrimary }}
              formatter={(v: number) => fmt(v)}
            />
            <Legend
              wrapperStyle={{ fontSize: fs.xs }}
              formatter={(name: string) => <span style={{ color: colors.textSecondary }}>{name}</span>}
            />
            <Line
              dataKey="today" name={t("pages:whatIf.today")} stroke={colors.textTertiary}
              strokeWidth={2} strokeDasharray="6 4" dot={false} isAnimationActive={false}
            />
            {shown.map((i) => (
              <Line
                key={i} dataKey={`v${i}`} name={t(NAMES[i])} stroke={variantColors[i]}
                strokeWidth={2} dot={false} isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

function VariantEditor({ name, color, changes, options, fmt, onChange }: {
  name: string;
  color: string;
  changes: WhatIfChange[];
  options: CategoryOption[];
  fmt: (n: number) => string;
  onChange: (changes: WhatIfChange[]) => void;
}) {
  const { t } = useTranslation();
  const patch = (i: number, change: Partial<WhatIfChange>) =>
    onChange(changes.map((c, k) => (k === i ? { ...c, ...change } : c)));

  const used = new Set(changes.map((c) => c.category));
  const add = () => {
    const next = options.find((o) => !o.income && !used.has(o.name));
    onChange([...changes, {
      category: next?.name ?? null, label: "", income: false, mode: "more", amount: 100,
    }]);
  };

  const pick = (i: number, value: string) => {
    if (value === NEW_EXPENSE || value === NEW_INCOME) {
      patch(i, { category: null, income: value === NEW_INCOME, mode: "more" });
      return;
    }
    const option = options.find((o) => `c:${o.name}` === value);
    if (option) patch(i, { category: option.name, label: "", income: option.income });
  };

  const optionGroup = (income: boolean, current: string | null) => (
    <optgroup label={t(income ? "pages:whatIf.incomeGroup" : "pages:whatIf.expenseGroup")}>
      {options
        // Jede Kategorie einmal je Variante, sonst widersprächen sich «weg» und «mehr»
        .filter((o) => o.income === income && (o.name === current || !used.has(o.name)))
        .map((o) => (
          <option key={o.name} value={`c:${o.name}`}>{o.name} ({fmt(o.average)})</option>
        ))}
      <option value={income ? NEW_INCOME : NEW_EXPENSE}>
        {t(income ? "pages:whatIf.newIncome" : "pages:whatIf.newExpense")}
      </option>
    </optgroup>
  );

  return (
    <section className="card space-y-3">
      <h2 className="flex items-center gap-2 text-text-primary font-semibold text-base">
        <span className="w-2 h-2 rounded-full" style={{ background: color }} />
        {name}
      </h2>

      {changes.length === 0 && (
        <p className="text-text-tertiary text-sm">{t("pages:whatIf.empty")}</p>
      )}

      {changes.map((c, i) => (
        <div key={i} className="rounded-lg bg-bg-surface2 p-box-sm space-y-2">
          <div className="flex items-center gap-2">
            <select
              value={c.category ? `c:${c.category}` : c.income ? NEW_INCOME : NEW_EXPENSE}
              onChange={(e) => pick(i, e.target.value)}
              aria-label={t("pages:whatIf.category")}
              className="input text-base flex-1 min-w-0"
            >
              {/* Gespeicherte Kategorie, die in dieser Prognose nicht mehr vorkommt */}
              {c.category && !options.some((o) => o.name === c.category) && (
                <option value={`c:${c.category}`}>{c.category}</option>
              )}
              {optionGroup(false, c.category)}
              {optionGroup(true, c.category)}
            </select>
            <button
              type="button"
              onClick={() => onChange(changes.filter((_, k) => k !== i))}
              aria-label={t("pages:whatIf.remove")}
              className="p-1 rounded text-text-tertiary hover:text-loss transition-colors shrink-0"
            >
              <Trash className="w-4 h-4" />
            </button>
          </div>
          <div className="flex items-center gap-2">
            {c.category ? (
              <select
                value={c.mode}
                onChange={(e) => patch(i, { mode: e.target.value as WhatIfChange["mode"] })}
                aria-label={t("pages:whatIf.kind")}
                className="input text-base flex-1 min-w-0"
              >
                <option value="more">{t("pages:whatIf.more")}</option>
                <option value="less">{t("pages:whatIf.less")}</option>
                <option value="gone">{t("pages:whatIf.gone")}</option>
              </select>
            ) : (
              <input
                type="text"
                maxLength={100}
                value={c.label}
                placeholder={t("pages:whatIf.labelPlaceholder")}
                aria-label={t("pages:whatIf.label")}
                onChange={(e) => patch(i, { label: e.target.value })}
                className="input text-base flex-1 min-w-0"
              />
            )}
            {c.mode !== "gone" && (
              <>
                <input
                  type="number"
                  min="0"
                  step="10"
                  inputMode="decimal"
                  value={c.amount || ""}
                  placeholder="0"
                  aria-label={t("pages:whatIf.amount")}
                  onChange={(e) =>
                    patch(i, { amount: Math.min(Math.max(Number(e.target.value) || 0, 0), 1_000_000) })}
                  className="input input-amount text-base !w-24 shrink-0"
                />
                <span className="text-text-tertiary text-sm shrink-0">{t("pages:whatIf.perMonth")}</span>
              </>
            )}
          </div>
        </div>
      ))}

      <button
        type="button"
        onClick={add}
        disabled={changes.length >= 20}
        className="btn-secondary text-sm flex items-center gap-1"
      >
        <Plus className="w-4 h-4" />
        {t("pages:whatIf.add")}
      </button>
    </section>
  );
}
