/**
 * BottomNav — Tab-Leiste für Screens < md: die vier häufigsten Ziele,
 * alles Weitere über «Mehr» (öffnet den MobileDrawer).
 */
import { NavLink, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { DashboardDots, DataTransferBoth, Menu, PiggyBank, Upload, type IconComponent } from "@/lib/icons";
import { useMobileMenu } from "@/lib/store";
import { clsx } from "clsx";
import { isNavItemActive } from "./navItems";

/** Kurze Beschriftungen: die vollen Namen laufen auf 375 px ineinander. */
const TABS = [
  { path: "/",             icon: DashboardDots,    labelKey: "nav.tabOverview" },
  { path: "/transactions", icon: DataTransferBoth, labelKey: "nav.tabBookings" },
  { path: "/import",       icon: Upload,           labelKey: "nav.import" },
  { path: "/budget",       icon: PiggyBank,        labelKey: "nav.tabBudget" },
] as const;

const tabClass = (active: boolean) =>
  clsx(
    "relative flex-1 min-w-0 flex flex-col items-center justify-center gap-1 text-2xs font-medium transition-colors",
    active ? "text-accent" : "text-text-tertiary hover:text-text-secondary",
  );

function TabContent({ icon: Icon, label, active }: { icon: IconComponent; label: string; active: boolean }) {
  return (
    <>
      <Icon className={clsx("w-5 h-5 transition-transform", active && "scale-110")} />
      <span className="leading-none">{label}</span>
      {active && <span className="absolute top-0 w-8 h-0.5 bg-accent rounded-full" />}
    </>
  );
}

export default function BottomNav() {
  const { pathname } = useLocation();
  const { t } = useTranslation();
  const { open, setOpen } = useMobileMenu();
  const elsewhere = !TABS.some((tab) => isNavItemActive(pathname, tab.path));

  return (
    <nav className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-bg-surface border-t border-border/50 safe-area-pb">
      <div className="flex items-stretch h-16">
        {TABS.map(({ path, icon, labelKey }) => {
          const active = isNavItemActive(pathname, path);
          return (
            <NavLink key={path} to={path} className={tabClass(active)}>
              <TabContent icon={icon} label={t(labelKey)} active={active} />
            </NavLink>
          );
        })}
        <button type="button" onClick={() => setOpen(true)} aria-expanded={open} className={tabClass(elsewhere)}>
          <TabContent icon={Menu} label={t("common.more")} active={elsewhere} />
        </button>
      </div>
    </nav>
  );
}
