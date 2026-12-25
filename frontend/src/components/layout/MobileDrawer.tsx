/**
 * MobileDrawer — vollständiges Menü für Screens < md, geöffnet über
 * «Mehr» in der BottomNav. Nutzt die gemeinsame NAV_GROUPS-Quelle.
 */
import { useEffect } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { LogOut, Reports, Xmark } from "@/lib/icons";
import { useAuth } from "@/lib/auth";
import { useMobileMenu } from "@/lib/store";
import { clsx } from "clsx";
import NotificationBell from "./NotificationBell";
import { NAV_GROUPS, SETTINGS_ITEM, isNavItemActive } from "./navItems";

export default function MobileDrawer() {
  const { user, logout } = useAuth();
  const location = useLocation();
  const { t } = useTranslation();
  const { open, setOpen } = useMobileMenu();
  const close = () => setOpen(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  const drawerContent = (
    <div className="flex flex-col h-full">
      {/* Logo */}
      <div className="flex items-center gap-3 px-4 py-5 border-b border-border/50">
        <div className="w-8 h-8 rounded-lg bg-gradient-accent flex items-center justify-center flex-shrink-0">
          <Reports className="w-4 h-4 text-white" />
        </div>
        <div className="flex-1 min-w-0">
          <span className="font-display text-text-primary font-semibold text-lg leading-tight">Budget</span>
          <span className="font-display text-accent font-semibold text-lg leading-tight">Pal</span>
        </div>
        <NotificationBell />
        <button type="button" onClick={close} aria-label={t("common.closeMenu")} className="p-1 text-text-tertiary hover:text-text-primary">
          <Xmark className="w-5 h-5" />
        </button>
      </div>

      {/* Navigation */}
      <nav className="flex-1 px-2 py-4 space-y-1 overflow-y-auto scrollbar-hide">
        {NAV_GROUPS.map((group) => (
          <div key={group.labelKey} role="group" aria-label={t(group.labelKey)} className="pb-3">
            <p className="px-3 pb-1 text-text-tertiary text-sm">{t(group.labelKey)}</p>
            {group.items.map((item) => (
              <NavLink
                key={item.path}
                to={item.path}
                onClick={close}
                className={clsx(
                  "flex items-center gap-3 px-3 py-2 rounded-md text-base font-medium transition-all duration-150",
                  isNavItemActive(location.pathname, item.path)
                    ? "bg-accent/15 text-accent"
                    : "text-text-secondary hover:text-text-primary hover:bg-bg-surface2"
                )}
              >
                <item.icon className="w-4 h-4 flex-shrink-0" />
                <span>
                  {t(item.labelKey)}
                  {item.hintKey && (
                    <span className="block text-2xs font-normal text-text-tertiary">{t(item.hintKey)}</span>
                  )}
                </span>
              </NavLink>
            ))}
          </div>
        ))}
      </nav>

      {/* Einstellungen + User */}
      <div className="px-2 py-2 border-t border-border/50 space-y-1">
        <NavLink
          to={SETTINGS_ITEM.path}
          onClick={close}
          className={clsx(
            "flex items-center gap-3 px-3 py-2 rounded-md text-base font-medium transition-all duration-150",
            isNavItemActive(location.pathname, SETTINGS_ITEM.path)
              ? "bg-accent/15 text-accent"
              : "text-text-secondary hover:text-text-primary hover:bg-bg-surface2"
          )}
        >
          <SETTINGS_ITEM.icon className="w-4 h-4 flex-shrink-0" />
          <span>{t(SETTINGS_ITEM.labelKey)}</span>
        </NavLink>

        <div className="flex items-center gap-3 px-3 py-2 mt-1">
          <div className="w-7 h-7 rounded-full bg-accent/20 border border-accent/30 flex items-center justify-center flex-shrink-0">
            <span className="text-accent text-sm font-semibold">
              {user?.name?.charAt(0).toUpperCase() || "U"}
            </span>
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-text-primary text-sm font-medium truncate">{user?.name}</p>
            <p className="text-text-tertiary text-sm truncate">{user?.email}</p>
          </div>
          <button
            onClick={logout}
            className="text-text-tertiary hover:text-loss transition-colors"
            title={t("user.logout")}
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Overlay */}
      {open && (
        <div className="md:hidden fixed inset-0 bg-black/60 z-40" onClick={close} />
      )}

      {/* Drawer */}
      <div
        className={clsx(
          "md:hidden fixed inset-y-0 left-0 z-50 w-64 bg-bg-surface border-r border-border/50 transform transition-[transform,visibility] duration-200",
          open ? "translate-x-0" : "-translate-x-full invisible"
        )}
      >
        {drawerContent}
      </div>
    </>
  );
}
