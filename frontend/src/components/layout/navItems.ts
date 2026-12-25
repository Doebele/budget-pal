/**
 * Gemeinsame Navigations-Konfiguration für Rail (Desktop),
 * MobileDrawer («Mehr») und BottomNav (Mobile-Tabs).
 * Labels sind i18n-Schlüssel im "common"-Namespace.
 */
import {
  Brain,
  Calendar,
  DashboardDots,
  DataTransferBoth,
  GraphUp,
  MagicWand,
  PiggyBank,
  Position,
  Settings,
  StatsReport,
  Upload,
  Wallet,
  type IconComponent,
} from "@/lib/icons";

export type NavItem = {
  path: string;
  icon: IconComponent;
  /** i18n-Schlüssel, z. B. "nav.dashboard" */
  labelKey: string;
  /** Kurze Erklärung unter der Beschriftung */
  hintKey?: string;
};

export type NavGroup = {
  /** i18n-Schlüssel der Überschrift */
  labelKey: string;
  items: NavItem[];
};

/** Vier Gruppen nach Tätigkeit; das Dashboard steht als Startseite zuoberst. */
export const NAV_GROUPS: NavGroup[] = [
  {
    labelKey: "nav.groupUnderstand",
    items: [
      { path: "/", icon: DashboardDots, labelKey: "nav.dashboard" },
      { path: "/budget", icon: PiggyBank, labelKey: "nav.budget" },
    ],
  },
  {
    labelKey: "nav.groupRecord",
    items: [
      { path: "/import", icon: Upload, labelKey: "nav.import" },
      { path: "/transactions", icon: DataTransferBoth, labelKey: "nav.transactions", hintKey: "sources.actualHint" },
      { path: "/accounts", icon: Wallet, labelKey: "nav.accounts" },
      { path: "/wizard", icon: MagicWand, labelKey: "nav.wizard", hintKey: "sources.empiricalHint" },
    ],
  },
  {
    labelKey: "nav.groupPlan",
    items: [
      { path: "/budgetplan", icon: Calendar, labelKey: "nav.budgetplan" },
      { path: "/goals", icon: Position, labelKey: "nav.goals" },
      { path: "/finanzplan", icon: StatsReport, labelKey: "nav.finanzplan" },
    ],
  },
  {
    labelKey: "nav.groupForecast",
    items: [
      { path: "/forecast", icon: Brain, labelKey: "nav.forecast" },
      { path: "/projections", icon: GraphUp, labelKey: "nav.projections" },
    ],
  },
];

export const SETTINGS_ITEM: NavItem = {
  path: "/settings",
  icon: Settings,
  labelKey: "nav.settings",
};

/** Aktiv-Logik — Unterseiten zählen mit (das Archiv gehört zu Reale Angaben). */
export function isNavItemActive(pathname: string, path: string): boolean {
  if (path === "/") return pathname === "/";
  return pathname === path || pathname.startsWith(`${path}/`);
}
