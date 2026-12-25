/**
 * Filter der Budgetanalyse: Rhythmus, Überträge, sichtbare Kategorien.
 * Liegt hinter dem Knopf «Filter»; die Seite hält den Zustand.
 */
import type { ReactNode } from "react";
import { clsx } from "clsx";
import { useTranslation } from "react-i18next";
import type { SuperCategory } from "@/lib/categories";

interface Props {
  id: string;
  frequencies: readonly { key: string; label: string }[];
  selectedFreqs: Set<string>;
  onToggleFreq: (key: string) => void;
  excludeTransfers: boolean;
  onToggleTransfers: () => void;
  categories: SuperCategory[];
  hiddenCategoryIds: Set<string>;
  onToggleCategory: (id: string) => void;
}

function Chip({ active, onClick, title, children }: {
  active: boolean;
  onClick: () => void;
  title?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      title={title}
      onClick={onClick}
      className={clsx(
        "flex items-center gap-1 px-3 py-1 rounded-lg text-sm border transition-colors",
        active
          ? "bg-accent/15 border-accent/40 text-accent"
          : "bg-bg-surface2 border-border text-text-tertiary hover:text-text-primary",
      )}
    >
      {children}
    </button>
  );
}

function Group({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="space-y-2">
      <p className="text-sm text-text-secondary">
        {label} <span className="text-text-tertiary">· {hint}</span>
      </p>
      <div className="flex flex-wrap gap-2">{children}</div>
    </div>
  );
}

export default function BudgetFilterPanel({
  id, frequencies, selectedFreqs, onToggleFreq,
  excludeTransfers, onToggleTransfers,
  categories, hiddenCategoryIds, onToggleCategory,
}: Props) {
  const { t } = useTranslation();
  return (
    <div id={id} className="card space-y-4">
      <Group label={t("pages:budget.filterRhythm")} hint={t("pages:budget.appliesToAll")}>
        {frequencies.map(({ key, label }) => (
          <Chip key={key} active={selectedFreqs.has(key)} onClick={() => onToggleFreq(key)}>
            {t(label)}
          </Chip>
        ))}
      </Group>

      <Group label={t("pages:budget.filterTransfers")} hint={t("pages:budget.appliesToAll")}>
        <Chip active={!excludeTransfers} title={t("pages:misc.r23")} onClick={onToggleTransfers}>
          {t("pages:budget.includeTransfers")}
        </Chip>
      </Group>

      <Group label={t("pages:budget.filterCategories")} hint={t("pages:budget.filterCategoriesHint")}>
        {categories.map((sc) => (
          <Chip key={sc.id} active={!hiddenCategoryIds.has(sc.id)} onClick={() => onToggleCategory(sc.id)}>
            <sc.icon className="w-3 h-3 shrink-0" style={{ color: sc.color }} />
            {sc.label}
          </Chip>
        ))}
      </Group>
    </div>
  );
}
