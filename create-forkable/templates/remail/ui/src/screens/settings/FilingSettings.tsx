import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { Lane } from "@remail/core/types";
import type { AutoFileMode } from "@remail/core/types";
import { useMailboxId } from "@/lib/mailbox";
import type { SenderRule, SenderRuleInput } from "@remail/core/api-types";
import { useSenderRuleMutations, useSenderRules, useSettings, useSettingsMutation } from "@/lib/queries";
import { toast } from "@/lib/toast";
import { offerUndo } from "@/lib/undo";
import { NeverFiledList, NeverFiledToggle } from "@/components/NeverFiled";
import { LANE_LABEL } from "@/lib/utils";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { ConfirmButton } from "@/components/ui/ConfirmButton";
import { LoadError } from "@/components/ui/EmptyState";
import { Input } from "@/components/ui/Input";
import { Segmented } from "@/components/ui/Segmented";
import { Select } from "@/components/ui/Select";
import { ListSkeleton, Skeleton } from "@/components/ui/Skeleton";
import { SectionTitle, SettingCard, SettingRow } from "./SettingsLayout";

const MODES: { value: AutoFileMode; label: string }[] = [{ value: "off", label: "Off" }, { value: "suggest", label: "Suggest" }, { value: "on", label: "On" }];
const MODE_HINT: Record<AutoFileMode, string> = {
  off: "Remail files nothing.",
  suggest: "Remail lists what it would file. You decide.",
  on: "Remail files these as they arrive and lists every one in Filed, with Undo.",
};
// No "Always in VIPs": the VIP list does that. A rule made earlier with it still shows and can be changed.
const RULE_LANES: Lane[] = ["goals", "reply", "other", "screener"];
const later = (fn: () => void) => setTimeout(fn, 0);

export function FilingSettings() {
  const mailboxId = useMailboxId();
  const q = useSettings(mailboxId);
  const save = useSettingsMutation(mailboxId);
  const s = q.data;
  const [neverOpen, setNeverOpen] = useState(false);

  const setMode = (mode: AutoFileMode) => {
    if (!s || mode === s.autoFile) return;
    const before = s.autoFile;
    save.mutate({ autoFile: mode }, {
      onSuccess: () => {
        const undo = offerUndo(() => { save.mutate({ autoFile: before }); later(() => toast({ title: `Filing is back to ${before === "suggest" ? "Suggest" : before === "on" ? "On" : "Off"}` })); });
        toast({
          title: mode === "on" ? "Filing is on" : mode === "suggest" ? "Remail will suggest" : "Filing is off",
          detail: mode === "on" ? "everything Remail files is listed in Filed" : undefined,
          actions: [{ label: "Undo", onClick: undo }],
        });
      },
    });
  };

  if (!s && q.isError) return <LoadError what="your settings" error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} className="rounded-lg border border-border bg-card" />;
  if (!s) return <Skeleton className="h-40 w-full rounded-lg" />;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <SectionTitle hint="Remail can file mail that needs nothing from you: cold pitches, automated mail, closing thanks and FYIs that are already settled." />
        <SettingCard>
          <SettingRow label="Filing" hint={MODE_HINT[s.autoFile]}>
            <Segmented value={s.autoFile} options={MODES} onChange={setMode} label="Filing" />
          </SettingRow>
          {/* Closed until asked for, as on Filed: the mode is the setting, the promise is the fine print. */}
          <div className="flex flex-col gap-2 px-3 py-3 text-xs">
            <NeverFiledToggle open={neverOpen} onToggle={() => setNeverOpen((v) => !v)} className="self-start max-sm:py-1.5" />
            {neverOpen && <NeverFiledList />}
          </div>
        </SettingCard>
      </div>
      <SenderRules mailboxId={mailboxId} />
    </div>
  );
}

type RuleChoice = Lane | "neverFile";
const ruleOptions = (current?: RuleChoice): { value: RuleChoice; label: string }[] => [
  ...(current === "vip" ? [{ value: "vip" as RuleChoice, label: `Always in ${LANE_LABEL.vip}` }] : []),
  ...RULE_LANES.map((l) => ({ value: l as RuleChoice, label: `Always in ${LANE_LABEL[l]}` })),
  { value: "neverFile", label: "Never filed" },
];
const ruleKey = (r: SenderRule) => `${r.kind}:${r.email}`;
const since = (iso: string | null) => (iso ? `since ${new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" })}` : null);
type Editable = Exclude<SenderRule, { kind: "unsubscribed" }>;
const choiceOf = (r: Editable): RuleChoice => (r.kind === "lane" ? r.lane : "neverFile");
const inputOf = (c: RuleChoice): SenderRuleInput => (c === "neverFile" ? { kind: "neverFile" } : { kind: "lane", lane: c });

/** What you decided about a sender, in one list: where their mail always goes, whose mail Remail never files, and who you unsubscribed from. */
function SenderRules({ mailboxId }: { mailboxId: string }) {
  const q = useSenderRules(mailboxId);
  const { set, remove } = useSenderRuleMutations(mailboxId);
  const [adding, setAdding] = useState(false);
  const [email, setEmail] = useState("");
  const [choice, setChoice] = useState<RuleChoice>("other");
  const [error, setError] = useState<string | null>(null);
  const rules = q.data?.rules ?? [];
  const nameOf = (r: { name: string | null; email: string }) => r.name || r.email;
  const restore = (r: Editable) => set.mutate({ email: r.email, input: inputOf(choiceOf(r)) });
  const said = (who: string, c: RuleChoice) => (c === "neverFile" ? `Remail will never file mail from ${who}` : `Mail from ${who} now goes to ${LANE_LABEL[c]}`);

  const add = () => {
    const v = email.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) { setError("Type one full address, like news@example.com."); return; }
    set.mutate({ email: v, input: inputOf(choice) }, {
      onSuccess: () => { setAdding(false); setEmail(""); setError(null); toast({ title: said(v, choice) }); },
      onError: (e) => setError(e.message),
    });
  };
  /** One picker for both kinds: a lane rule can become "never filed" and back. The old kind is taken away once the new one is saved. */
  const change = (r: Editable, next: RuleChoice) => {
    if (next === choiceOf(r)) return;
    const kindChanges = (next === "neverFile") !== (r.kind === "neverFile");
    set.mutate({ email: r.email, input: inputOf(next) }, {
      onSuccess: () => {
        if (kindChanges) remove.mutate({ email: r.email, kind: r.kind });
        const undo = offerUndo(() => {
          restore(r);
          if (kindChanges) later(() => remove.mutate({ email: r.email, kind: next === "neverFile" ? "neverFile" : "lane" }));
        });
        toast({ title: said(nameOf(r), next), actions: [{ label: "Undo", onClick: undo }] });
      },
      onError: (e) => toast({ title: "Rule not saved", detail: e.message, tone: "destructive" }),
    });
  };
  const drop = (r: SenderRule) => remove.mutate({ email: r.email, kind: r.kind }, {
    onSuccess: () => {
      // Unsubscribing happens with the sender, so there is nothing to put back here.
      if (r.kind === "unsubscribed") { toast({ title: `${nameOf(r)} is let back in`, detail: "Remail sorts their mail again. This does not subscribe you again." }); return; }
      const undo = offerUndo(() => restore(r));
      toast({ title: "Rule removed", detail: r.kind === "neverFile" ? `Remail may file mail from ${nameOf(r)} again` : `mail from ${nameOf(r)} is sorted by Remail again`, actions: [{ label: "Undo", onClick: undo }] });
    },
    onError: (e) => toast({ title: "Rule not removed", detail: e.message, tone: "destructive" }),
  });

  return (
    <section className="flex flex-col gap-2" aria-label="Sender rules" data-sender-rules>
      <SectionTitle title="Sender rules" hint="What you decided about a sender: where their mail always goes, whose mail Remail never files, and who you unsubscribed from.">
        {!adding && <Button size="sm" icon={<Plus />} onClick={() => setAdding(true)}>Add rule</Button>}
      </SectionTitle>
      {q.isPending ? <ListSkeleton rows={2} />
        : q.isError ? <LoadError what="your sender rules" error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} className="rounded-lg border border-border bg-card py-10" />
        : (
          <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
            {adding && (
              <form className="fade-in flex flex-col gap-1.5 px-3 py-2" onSubmit={(e) => { e.preventDefault(); add(); }}>
                <div className="flex flex-wrap items-center gap-2">
                  <Input autoFocus value={email} onChange={(e) => { setEmail(e.target.value); setError(null); }} placeholder="news@example.com" aria-label="Sender address" className="h-7 min-w-40 flex-1 text-xs max-sm:h-10 max-sm:text-13" />
                  <Select value={choice} onChange={(v) => setChoice(v as RuleChoice)} options={ruleOptions()} label="Rule" className="w-44 max-sm:flex-1" />
                  <Button size="sm" type="submit" variant="primary" loading={set.isPending} disabled={!email.trim()}>Add</Button>
                  <Button size="sm" variant="ghost" onClick={() => { setAdding(false); setError(null); }}>Cancel</Button>
                </div>
                {error && <p role="alert" className="text-xs text-destructive-text">{error}</p>}
              </form>
            )}
            {rules.length === 0 && !adding && (
              <p className="px-4 py-5 text-center text-xs text-muted-foreground">No sender rules yet. Move a thread, or undo a filing, and choose Always to make one.</p>
            )}
            {rules.map((r) => {
              const meta = [r.name ? r.email : null, `${r.threadCount} ${r.threadCount === 1 ? "thread" : "threads"}`, since(r.createdAt)].filter(Boolean).join(" · ");
              return (
                <div key={ruleKey(r)} data-rule={r.email} data-rule-kind={r.kind} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-1.5">
                  <Avatar name={nameOf(r)} size="md" />
                  <span className="flex min-w-0 flex-1 basis-40 flex-col leading-tight">
                    <span className="truncate text-13 font-medium">{nameOf(r)}</span>
                    <span className="truncate text-11 text-muted-foreground">{meta}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-2 max-sm:w-full max-sm:justify-between max-sm:pl-10">
                    {r.kind === "unsubscribed"
                      ? <span className="flex h-7 w-44 items-center px-2 text-xs text-muted-foreground max-sm:px-0" title="You unsubscribed through Remail. Their mail goes to Other, unsorted.">Unsubscribed</span>
                      : <Select value={choiceOf(r)} onChange={(v) => change(r, v as RuleChoice)} options={ruleOptions(choiceOf(r))} label={`Rule for ${nameOf(r)}`} className="w-44" />}
                    <ConfirmButton
                      size="sm" variant="ghost"
                      confirmLabel={r.kind === "unsubscribed" ? "Let them back in?" : "Remove this rule?"}
                      onConfirm={() => drop(r)}
                      aria-label={r.kind === "unsubscribed" ? `Let ${nameOf(r)} back in` : `Remove the rule for ${nameOf(r)}`}
                      title={r.kind === "unsubscribed" ? "Let this sender back in. This does not subscribe you again." : "Remove"}
                    ><Trash2 className="size-3.5" /></ConfirmButton>
                  </span>
                </div>
              );
            })}
          </div>
        )}
      <p className="text-xs text-muted-foreground">A thread you moved by hand stays where you put it, whatever the rule says.</p>
    </section>
  );
}
