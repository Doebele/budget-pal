/**
 * «Was wäre wenn»: Änderungen auf die fertige Prognose anwenden.
 *
 * Verschoben wird nur die Prognose; Buchungen und Budgets bleiben unberührt.
 * Beträge sind Monatswerte in der Referenzwährung.
 */
export interface WhatIfChange {
  /** Kategorie der Prognose; null = neuer Posten mit eigenem `label` */
  category: string | null;
  label: string;
  income: boolean;
  mode: "more" | "less" | "gone";
  /** Betrag pro Monat, immer positiv; bei «gone» ohne Wirkung */
  amount: number;
}

/** Variante A und B */
export type WhatIfVariants = [WhatIfChange[], WhatIfChange[]];
export const NO_VARIANTS: WhatIfVariants = [[], []];

export interface ForecastMonthBase {
  month: string;
  predicted_income: number;
  predicted_expense: number;
  net: number;
  category_breakdown: Record<string, { predicted: number }>;
}

export interface WhatIfSummary {
  /** Durchschnitt pro Monat */
  income: number;
  expense: number;
  net: number;
  /** Aufsummiertes Netto nach jedem Monat */
  cumulative: number[];
}

/** Betrag (positiv) dieses Postens im Monat, vor der Änderung. */
function baseAmount(f: ForecastMonthBase, c: WhatIfChange): number {
  const predicted = c.category ? f.category_breakdown[c.category]?.predicted ?? 0 : 0;
  // Eine Ausgabenkategorie kann in einem Monat im Plus sein (Rückerstattung)
  return Math.max(0, c.income ? predicted : -predicted);
}

function delta(f: ForecastMonthBase, c: WhatIfChange): number {
  const base = baseAmount(f, c);
  if (c.mode === "gone") return -base;
  // Weniger als nichts geht nicht: CHF 50 für Abos lassen sich nicht um 200 senken
  return c.mode === "more" ? c.amount : -Math.min(c.amount, base);
}

export function applyWhatIf(forecast: ForecastMonthBase[], changes: WhatIfChange[]): WhatIfSummary {
  let income = 0, expense = 0, sum = 0;
  const cumulative: number[] = [];
  for (const f of forecast) {
    let dIncome = 0, dExpense = 0;
    for (const c of changes) {
      if (c.income) dIncome += delta(f, c);
      else dExpense += delta(f, c);
    }
    income += f.predicted_income + dIncome;
    expense += f.predicted_expense + dExpense;
    sum += f.net + dIncome - dExpense;
    cumulative.push(sum);
  }
  const n = Math.max(forecast.length, 1);
  return { income: income / n, expense: expense / n, net: sum / n, cumulative };
}

export interface CategoryOption { name: string; income: boolean; average: number }

/** Kategorien der Prognose mit Monatsschnitt, grösste zuerst. */
export function categoryOptions(forecast: ForecastMonthBase[]): CategoryOption[] {
  const sums = new Map<string, number>();
  for (const f of forecast) {
    for (const [name, v] of Object.entries(f.category_breakdown)) {
      sums.set(name, (sums.get(name) ?? 0) + v.predicted);
    }
  }
  return [...sums]
    .map(([name, s]) => ({ name, income: s > 0, average: Math.abs(s) / Math.max(forecast.length, 1) }))
    .filter((o) => o.average >= 0.5)
    .sort((a, b) => b.average - a.average);
}
