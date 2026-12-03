import { useState } from "react";
import { ChevronDown, Plus, Send, Trash2 } from "lucide-react";
import type { ApiVip, VipInput, VipSuggestion } from "@remail/core/api-types";
import type { VipMatchKind, VipRules, VipTier } from "@remail/core/types";
import { useMailboxId } from "@/lib/mailbox";
import { useVipMutations, useVips } from "@/lib/queries";
import { toast } from "@/lib/toast";
import { cn, TIER_LABEL } from "@/lib/utils";
import { Avatar } from "@/components/ui/Avatar";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ConfirmButton } from "@/components/ui/ConfirmButton";
import { EmptyState, LoadError } from "@/components/ui/EmptyState";
import { Input } from "@/components/ui/Input";
import { Segmented } from "@/components/ui/Segmented";
import { Skeleton } from "@/components/ui/Skeleton";
import { Switch } from "@/components/ui/Switch";
import { SectionTitle } from "./SettingsLayout";

const TIERS: { value: VipTier; label: string }[] = (["inner", "key", "team"] as VipTier[]).map((t) => ({ value: t, label: TIER_LABEL[t] }));
const KINDS: { value: VipMatchKind; label: string; placeholder: string }[] = [
  { value: "address", label: "Person", placeholder: "priya@northwind.vc" },
  { value: "domain", label: "Domain", placeholder: "acme.com" },
  { value: "description", label: "Group", placeholder: "anyone on our board" },
];

export function VipsSettings() {
  const mailboxId = useMailboxId();
  const q = useVips(mailboxId);
  const m = useVipMutations(mailboxId);
  const [adding, setAdding] = useState(false);
  const [suggestions, setSuggestions] = useState<VipSuggestion[] | null>(null);

  const suggest = () => m.suggest.mutate(undefined, {
    onSuccess: (s) => setSuggestions(s.filter((x) => !q.data?.some((v) => v.match.toLowerCase() === x.email.toLowerCase()))),
    onError: (e) => toast({ title: "No suggestions", detail: e.message, tone: "destructive" }),
  });

  return (
    <div className="flex flex-col gap-2">
      <SectionTitle hint="Add a person, a whole domain, or describe a group.">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="sm" variant="ghost" icon={<Send />} onClick={suggest} loading={m.suggest.isPending}>Suggest from my sent mail</Button>
          <Button size="sm" icon={<Plus />} onClick={() => setAdding(true)}>Add VIP</Button>
        </div>
      </SectionTitle>

      {suggestions && (
        <div className="slide-up divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
          <div className="flex h-9 items-center justify-between px-3 text-xs">
            <span className="font-medium">Suggested from your sent mail</span>
            <Button size="sm" variant="ghost" onClick={() => setSuggestions(null)}>Hide</Button>
          </div>
          {suggestions.length === 0 && <p className="px-3 py-3 text-xs text-muted-foreground">Everyone suggested is already a VIP.</p>}
          {suggestions.map((s) => (
            <div key={s.email} className="flex h-11 items-center gap-3 px-3">
              <Avatar name={s.name} size="md" />
              <span className="min-w-0 flex-1 truncate text-13">{s.name} <span className="text-muted-foreground">{s.email} · {s.reason}</span></span>
              <Button size="sm" onClick={() => m.create.mutate({ name: s.name, matchKind: "address", match: s.email, tier: "key" }, { onSuccess: () => setSuggestions((x) => x?.filter((y) => y.email !== s.email) ?? null) })}>Add</Button>
            </div>
          ))}
        </div>
      )}

      {adding && (
        <VipEditor
          onCancel={() => setAdding(false)}
          onSave={(input) => m.create.mutate(input, { onSuccess: () => setAdding(false), onError: (e) => toast({ title: "Could not add the VIP", detail: e.message, tone: "destructive" }) })}
          saving={m.create.isPending}
        />
      )}

      {q.isPending && <Skeleton className="h-60 w-full rounded-lg" />}
      {q.isError && !q.data && <LoadError what="your VIPs" error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} className="rounded-lg border border-border bg-card py-10" />}
      {q.data && q.data.length > 0 && (
        <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
          {q.data.map((v) => <VipRow key={v.id} v={v} onPatch={(patch) => m.update.mutate({ vipId: v.id, patch })} onDelete={() => m.remove.mutate(v.id)} />)}
        </div>
      )}
      {q.data?.length === 0 && !adding && (
        <EmptyState title="No VIPs yet." detail="Add the people whose mail should always come first." className="rounded-lg border border-border bg-card py-10" />
      )}
    </div>
  );
}

function Labelled({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

function VipEditor({ onSave, onCancel, saving }: { onSave: (v: VipInput) => void; onCancel: () => void; saving: boolean }) {
  const [v, setV] = useState<VipInput>({ name: "", matchKind: "address", match: "", tier: "key", rules: {} });
  const kind = KINDS.find((k) => k.value === v.matchKind)!;
  return (
    <form className="slide-up flex flex-col gap-3 rounded-lg border border-border bg-card p-3" onSubmit={(e) => { e.preventDefault(); if (v.name.trim() && v.match.trim()) onSave({ ...v, name: v.name.trim(), match: v.match.trim() }); }}>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <Input autoFocus placeholder="Name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} aria-label="VIP name" />
        <Input placeholder={kind.placeholder} value={v.match} onChange={(e) => setV({ ...v, match: e.target.value })} aria-label={kind.label} />
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <Labelled label="Match"><Segmented label="Match" value={v.matchKind} options={KINDS} onChange={(matchKind) => setV({ ...v, matchKind })} /></Labelled>
        <Labelled label="Tier"><Segmented label="Tier" value={v.tier ?? "key"} options={TIERS} onChange={(tier) => setV({ ...v, tier })} /></Labelled>
      </div>
      <Rules rules={v.rules ?? {}} onChange={(rules) => setV({ ...v, rules })} />
      <div className="flex justify-end gap-1.5">
        <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button size="sm" variant="primary" type="submit" loading={saving} disabled={!v.name.trim() || !v.match.trim()}>Add VIP</Button>
      </div>
    </form>
  );
}

function VipRow({ v, onPatch, onDelete }: { v: ApiVip; onPatch: (p: Partial<VipInput>) => void; onDelete: () => void }) {
  const [open, setOpen] = useState(false);
  const matchLabel = v.matchKind === "domain" ? `Anyone at ${v.match}` : v.matchKind === "description" ? `“${v.match}”` : v.match;
  return (
    <div>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className={cn("flex h-11 w-full items-center gap-3 px-3 text-left transition-colors hover:bg-card-hover", open && "bg-card-hover")}>
        <Avatar name={v.name} size="md" />
        <span className="flex min-w-0 flex-1 flex-col leading-tight">
          <span className="flex min-w-0 items-center gap-2 text-13 font-medium"><span className="truncate">{v.name}</span> <Badge>{TIER_LABEL[v.tier]}</Badge></span>
          <span className="truncate text-11 text-muted-foreground">{matchLabel}</span>
        </span>
        <span className="hidden min-w-0 shrink truncate text-11 text-muted-foreground md:block">{ruleSummary(v.rules)}</span>
        <span className="tnum hidden w-28 shrink-0 text-right text-11 text-muted-foreground sm:block">{v.matched7d} {v.matched7d === 1 ? "email" : "emails"} this week</span>
        <ChevronDown className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform duration-100", open && "rotate-180")} />
      </button>
      {open && (
        <div className="fade-in flex flex-col gap-3 border-t border-border bg-faint p-3">
          {/* How a VIP is matched is set when it is added: switching it here would leave the old value under a new meaning. */}
          <Labelled label="Tier"><Segmented label="Tier" value={v.tier} options={TIERS} onChange={(tier) => onPatch({ tier })} /></Labelled>
          <Rules rules={v.rules} onChange={(rules) => onPatch({ rules })} />
          <div className="flex justify-end">
            <ConfirmButton size="sm" variant="ghost" icon={<Trash2 />} onConfirm={onDelete} confirmLabel="Remove this VIP?">Remove</ConfirmButton>
          </div>
        </div>
      )}
    </div>
  );
}

function ruleSummary(r: VipRules): string {
  const parts = [
    r.alwaysTop && "Always on top",
    r.neverDraft && "No drafts",
    r.replyWithinHours ? `Reply within ${r.replyWithinHours} ${r.replyWithinHours === 1 ? "hour" : "hours"}` : null,
    r.followUpDays ? `Follow up after ${r.followUpDays} ${r.followUpDays === 1 ? "day" : "days"}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "Default rules";
}

function RuleRow({ label, children, checked, onToggle }: { label: string; children?: React.ReactNode; checked: boolean; onToggle: (v: boolean) => void }) {
  return (
    <div className="flex h-9 items-center gap-2 text-xs">
      <span className="flex min-w-0 flex-1 items-center gap-1.5">{children ?? label}</span>
      <Switch label={label} checked={checked} onChange={onToggle} />
    </div>
  );
}

/** Typing a number turns the rule on; the placeholder is what the switch would start it at. */
function RuleNumber({ value, max, label, placeholder, onChange }: { value: number | null | undefined; max: number; label: string; placeholder: string; onChange: (n: number) => void }) {
  return (
    <Input
      type="number" inputMode="numeric" min={1} max={max}
      placeholder={placeholder}
      value={value ?? ""}
      onChange={(e) => onChange(Math.min(max, Math.max(1, Number(e.target.value) || 1)))}
      aria-label={label}
      className="tnum h-6 w-14 px-1.5 text-xs"
    />
  );
}

/** The rules as switch rows in one divided card. The two timed rules carry a number once they are on. */
function Rules({ rules, onChange }: { rules: VipRules; onChange: (r: VipRules) => void }) {
  const set = (patch: Partial<VipRules>) => onChange({ ...rules, ...patch });
  return (
    <div className="divide-y divide-border border-y border-border">
      <RuleRow label="Always on top" checked={!!rules.alwaysTop} onToggle={(v) => set({ alwaysTop: v })} />
      <RuleRow label="No drafts" checked={!!rules.neverDraft} onToggle={(v) => set({ neverDraft: v })} />
      <RuleRow label="Reply within a set time" checked={rules.replyWithinHours != null} onToggle={(v) => set({ replyWithinHours: v ? 4 : null })}>
        Reply within <RuleNumber value={rules.replyWithinHours} max={72} label="Hours" placeholder="4" onChange={(n) => set({ replyWithinHours: n })} /> hours
      </RuleRow>
      <RuleRow label="Follow up after a set time" checked={rules.followUpDays != null} onToggle={(v) => set({ followUpDays: v ? 3 : null })}>
        Follow up after <RuleNumber value={rules.followUpDays} max={30} label="Days" placeholder="3" onChange={(n) => set({ followUpDays: n })} /> days
      </RuleRow>
    </div>
  );
}
