import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { cn, useMedia } from "@/lib/utils";
import { Select } from "@/components/ui/Select";

const TABS = [
  { to: "general", label: "General" },
  { to: "goals", label: "Goals" },
  { to: "vips", label: "VIPs" },
  { to: "filing", label: "Filing" },
  { to: "calendar", label: "Calendar" },
  { to: "writing", label: "Writing" },
  { to: "accuracy", label: "Accuracy" },
  { to: "advanced", label: "Advanced" },
];

export function SettingsLayout() {
  // Eight sections do not fit a phone as a row of links, so there they are one picker.
  const phone = useMedia("(max-width: 639px)");
  const nav = useNavigate();
  const here = useLocation().pathname.split("/")[2] ?? "general";
  const current = TABS.some((t) => t.to === here) ? here : "general";
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[47.5rem] flex-col gap-6 px-6 pb-12 pt-7 max-sm:px-4 max-sm:pt-5">
        <header className="flex flex-col gap-3">
          <h1 className="text-xl font-semibold tracking-tight">Settings</h1>
          {phone ? (
            <div data-settings-picker className="border-b border-border pb-3">
              <Select value={current} onChange={(v) => nav(v)} options={TABS.map((t) => ({ value: t.to, label: t.label }))} label="Settings section" className="w-full" />
            </div>
          ) : (
            <nav className="scrollbar-none flex items-center gap-5 overflow-x-auto border-b border-border" aria-label="Settings sections">
              {TABS.map((t) => (
                <NavLink key={t.to} to={t.to} className={({ isActive }) => cn("relative -mb-px inline-flex h-8 shrink-0 items-center text-13 font-medium transition-colors", isActive ? "text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-t-full after:bg-foreground" : "text-muted-foreground hover:text-foreground")}>
                  {t.label}
                </NavLink>
              ))}
            </nav>
          )}
        </header>
        <Outlet />
      </div>
    </div>
  );
}

/**
 * A heading inside a tab. Leave `title` out when it would only repeat the tab
 * name: the hint and the button then stand on their own.
 */
export function SectionTitle({ title, hint, children }: { title?: string; hint?: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
      <div className="min-w-0">
        {title && <h2 className="text-13 font-semibold">{title}</h2>}
        {hint && <p className={cn("max-w-[32.5rem] text-xs text-muted-foreground", title && "mt-0.5")}>{hint}</p>}
      </div>
      {children}
    </div>
  );
}

/** One card, divided. Every list of settings sits in one of these: full-width hairlines, content 12px in. */
export function SettingCard({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn("divide-y divide-border overflow-hidden rounded-lg border border-border bg-card", className)}>{children}</div>;
}

/**
 * Label on the left, control on the right. `stack` puts the control under the
 * label at full width (a text area). On a phone every row stacks when the
 * control is wide.
 */
export function SettingRow({ label, hint, children, stack, tone }: { label: string; hint?: React.ReactNode; children: React.ReactNode; stack?: boolean; tone?: "warning" }) {
  return (
    <div className={cn("flex min-h-9 gap-x-6 gap-y-2 px-3 py-1.5", stack ? "flex-col pb-3 pt-2" : "flex-wrap items-center justify-between")}>
      <div className={cn("min-w-0", !stack && "max-w-[32.5rem] flex-1 basis-56 text-pretty")}>
        <p className="text-13 font-medium">{label}</p>
        {hint && <p className={cn("text-xs", tone === "warning" ? "text-warning-text" : "text-muted-foreground")}>{hint}</p>}
      </div>
      <div className={cn("min-w-0", stack ? "w-full" : "max-w-full shrink-0")}>{children}</div>
    </div>
  );
}
