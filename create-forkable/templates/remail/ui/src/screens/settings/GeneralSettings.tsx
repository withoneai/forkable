import { useOnboarding, forgetMarks } from "@/lib/onboarding";
import type { MeResponse } from "@remail/core/api-types";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { LogOut, Plus, X } from "lucide-react";
import type { NotifySettings } from "@remail/core/types";
import { CATEGORIES_BY_PROVIDER, type MailCategory } from "@remail/core/categories";
import { api } from "@/lib/api";
import { useMailbox, useMailboxId } from "@/lib/mailbox";
import { keys, useAllowed, useSettings, useSettingsMutation } from "@/lib/queries";
import { ApiError } from "@/lib/api";
import { useTheme, type Theme } from "@/lib/theme";
import { useSize, type UiSize } from "@/lib/scale";
import { toast } from "@/lib/toast";
import { zoneName, zoneOptions } from "@/lib/utils";
import { askToNotify, notifyBlocked, notifySupported } from "@/lib/notify";
import { IconButton } from "@/components/ui/IconButton";
import { Button } from "@/components/ui/Button";
import { Textarea } from "@/components/ui/Input";
import { Switch } from "@/components/ui/Switch";
import { Skeleton } from "@/components/ui/Skeleton";
import { LoadError } from "@/components/ui/EmptyState";
import { Segmented } from "@/components/ui/Segmented";
import { Select } from "@/components/ui/Select";
import { Avatar } from "@/components/ui/Avatar";
import { SectionTitle, SettingCard, SettingRow } from "./SettingsLayout";
import { TimeSelect } from "@/components/ui/TimeSelect";
import { useSignInAgain } from "./useSignInAgain";

const THEMES: { value: Theme; label: string }[] = [{ value: "light", label: "Light" }, { value: "dark", label: "Dark" }, { value: "system", label: "System" }];
const SIZES: { value: UiSize; label: string }[] = [{ value: "small", label: "Small" }, { value: "default", label: "Default" }, { value: "large", label: "Large" }];

export function GeneralSettings() {
  const mailboxId = useMailboxId();
  const { mailbox, me } = useMailbox();
  const q = useSettings(mailboxId);
  const save = useSettingsMutation(mailboxId);
  const [theme, setTheme] = useTheme();
  const [size, setSize] = useSize();
  const nav = useNavigate();
  const qc = useQueryClient();
  const s = q.data;
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const zone = s?.timezone ?? browserZone;
  const zones = useMemo(() => zoneOptions(zone), [zone]);

  const signOut = async () => {
    try {
      await api.signout();
      localStorage.removeItem("remail.mailbox");
      await qc.resetQueries();
      nav("/start");
    } catch (e) {
      toast({ title: "Could not sign out", detail: (e as Error).message, tone: "destructive" });
    }
  };

  const mailName = mailbox?.mailProvider === "outlook-mail" ? "Outlook" : "Gmail";
  const canArchive = useAllowed(mailboxId).archive;
  if (!s && q.isError) return <LoadError what="your settings" error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} className="rounded-lg border border-border bg-card" />;
  if (!s) return <Skeleton className="h-64 w-full rounded-lg" />;
  return (
    <div className="flex flex-col gap-6">
      <SettingCard>
        <SettingRow stack label="Who you are" hint="Remail reads this before it sorts your mail.">
          <CommitTextarea value={s.me ?? ""} onCommit={(v) => save.mutate({ me: v })} aria-label="Who you are" placeholder="Dana Reyes, CEO of Acme Inc" />
        </SettingRow>
        {/* The server names whoever this is: the One account, or the sample's own person when nobody has signed in. */}
        <SettingRow label={me?.connect.connected ? "Signed in as" : "Viewing as"} hint={me?.connect.connected ? undefined : "This is the sample inbox. Sign in with One to use your own mail."}>
          <span className="flex min-w-0 items-center gap-2 text-13">
            <Avatar name={me?.user?.name ?? me?.user?.email ?? mailbox?.address ?? "You"} src={me?.user?.avatarUrl} size="md" />
            <span className="truncate">{me?.user?.name ?? me?.user?.email ?? mailbox?.address ?? "You"}</span>
            {me?.user?.name && <span className="truncate text-muted-foreground">{me.user.email ?? mailbox?.address ?? ""}</span>}
          </span>
        </SettingRow>
        {me?.local && (
          <SettingRow label="Sign in with One" hint="The Connect app this computer signs people in with, made from one.connect.ts. Its secrets stay in your Keychain.">
            <Button size="sm" onClick={() => nav("/setup/connect")}>{me.connect.configured ? "Connect app" : "Set it up"}</Button>
          </SettingRow>
        )}
        <SettingRow label="Time zone">
          <Select value={zone} onChange={(v) => save.mutate({ timezone: v })} options={zones} label="Time zone" searchable searchPlaceholder="Search a city or zone" className="w-60" />
        </SettingRow>
        <SettingRow label="Theme">
          <Segmented value={theme} options={THEMES} onChange={setTheme} label="Theme" />
        </SettingRow>
        <SettingRow label="Size" hint="Scales text, spacing and controls together.">
          <Segmented value={size} options={SIZES} onChange={setSize} label="Size" />
        </SettingRow>
      </SettingCard>

      <GettingStartedSettings />

      <InboxTabs
        provider={mailbox?.mailProvider ?? "gmail"}
        value={s.mailCategories}
        onChange={(v) => save.mutate({ mailCategories: v })}
      />

      <BriefDelivery
        mailboxId={mailboxId}
        times={s.briefTimes?.length ? s.briefTimes : [s.briefTime]}
        notify={s.notify}
        zone={zone}
        address={mailbox?.address ?? null}
        onTimes={(briefTimes) => save.mutate({ briefTimes })}
        onNotify={(notify) => save.mutate({ notify })}
      />

      <div className="flex flex-col gap-2">
        <SectionTitle title="Mail" />
        <SettingCard>
          <SettingRow label={`Archive in ${mailName} when I press Done`} hint={canArchive ? `Off clears the thread here and leaves it in your ${mailName} inbox.` : <>Remail does not have permission to move mail yet, so Done closes a thread here only. <Link to="/access" className="font-medium text-foreground underline underline-offset-2">Update access</Link></>}>
            <Switch label={`Archive in ${mailName} when I press Done`} checked={canArchive && s.archiveOnDone} disabled={!canArchive} onChange={(v) => save.mutate({ archiveOnDone: v })} />
          </SettingRow>
          <SettingRow label="Apply labels" hint={mailbox?.mailProvider === "outlook-mail" ? "Show each lane as a category in Outlook." : "Show each lane as a Remail label in Gmail."}>
            <Switch label="Apply labels" checked={s.applyLabels} onChange={(v) => save.mutate({ applyLabels: v })} />
          </SettingRow>
          <SettingRow label="Show images" hint="Load pictures in emails. Off hides them until you press Show images, so senders cannot tell you opened it.">
            <Switch label="Show images" checked={s.showImages} onChange={(v) => save.mutate({ showImages: v })} />
          </SettingRow>
          <SettingRow label="Auto draft" hint="Write a draft when a reply is needed. Never for a VIP whose rule says no.">
            <Switch label="Auto draft" checked={s.autoDraft} onChange={(v) => save.mutate({ autoDraft: v })} />
          </SettingRow>
        </SettingCard>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">Signing out clears this browser's session. Your data stays.</span>
        <Button size="sm" variant="ghost" icon={<LogOut />} onClick={() => void signOut()}>Sign out</Button>
      </div>
    </div>
  );
}

/**
 * How the brief reaches you: when it is written, and the two things allowed
 * to reach you outside the app. The browser is asked for permission only here,
 * when a switch is turned on.
 */
function BriefDelivery({ mailboxId, times, notify, zone, address, onTimes, onNotify }: {
  mailboxId: string; times: string[]; notify: NotifySettings; zone: string; address: string | null;
  onTimes: (t: string[]) => void; onNotify: (n: NotifySettings) => void;
}) {
  const nav = useNavigate();
  const [blocked, setBlocked] = useState(false);
  // Emailing the brief needs the sign-in to allow sending, and the mailbox to confirm the address is yours.
  const canSend = useAllowed(mailboxId).send;
  const [sending, setSending] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const own = address ?? "your own address";
  const sendNow = async () => {
    setSending(true);
    setUnconfirmed(false);
    try {
      const r = await api.emailBrief(mailboxId);
      toast({ title: "Brief sent", detail: `to ${r.to}` });
    } catch (e) {
      const code = e instanceof ApiError ? e.code : "";
      if (code === "address_unconfirmed") { setUnconfirmed(true); toast({ title: "Not sent", detail: `Remail could not check that ${own} is yours`, tone: "destructive" }); }
      else if (code === "no_brief") toast({ title: "No brief to send yet", detail: "today's brief has not been written" });
      else if (e instanceof ApiError && e.status === 403) toast({ title: "Not sent", detail: "Remail does not have permission to send from this account yet", tone: "destructive" });
      else toast({ title: "Not sent", detail: (e as Error).message, tone: "destructive" });
    } finally { setSending(false); }
  };
  const again = useSignInAgain(mailboxId);
  // When Sign in again cannot run here (sign-in is not set up), the hint says why and where to set it up, as Access does.
  const emailHint: React.ReactNode = !canSend ? "Remail does not have permission to send from this account yet."
    : unconfirmed ? <>Remail could not check that {own} is yours, so it sent nothing. Sign in again, then send it.{!again.ready && again.why && <> {again.why}{again.setupPath && <> <Link to={again.setupPath} className="font-medium underline underline-offset-2">Set it up</Link></>}</>}</>
    : `Sends the brief to ${own} from your own account.`;
  const briefOn = notify.desktop && notify.brief;
  const urgentOn = notify.desktop && notify.urgentVip;
  /** One desktop switch on the server covers both; each row keeps its own flag beside it. */
  const set = async (which: "brief" | "urgentVip", on: boolean) => {
    if (on) {
      if (notifySupported() && !(await askToNotify())) { setBlocked(true); return; }
      setBlocked(false);
      onNotify(notify.desktop ? { ...notify, [which]: true } : { ...notify, desktop: true, brief: which === "brief", urgentVip: which === "urgentVip" });
      return;
    }
    const other = which === "brief" ? urgentOn : briefOn;
    // Both off: nothing leaves the app, and the in-app updates go back to their defaults.
    onNotify(other ? { ...notify, [which]: false } : { ...notify, desktop: false, brief: true, urgentVip: true });
  };
  const blockedHint = blocked || (notifyBlocked() && !notify.desktop && blocked) ? "Notifications are blocked for this site. Allow them in your browser, then try again." : null;
  const second = times[1];
  const addSecond = () => {
    const [h] = (times[0] ?? "07:30").split(":").map(Number);
    const next = h! < 15 ? "16:00" : "20:00";
    onTimes([times[0] ?? "07:30", next === times[0] ? "21:00" : next].sort());
  };
  return (
    <div className="flex flex-col gap-2" data-brief-settings>
      <SectionTitle title="Brief" />
      <SettingCard>
        <SettingRow label="Time" hint={`When the brief is written, in ${zoneName(zone)}.`}>
          <span className="flex flex-wrap items-center justify-end gap-2">
            <TimeSelect value={times[0] ?? "07:30"} onChange={(v) => onTimes(second && second !== v ? [v, second].sort() : [v])} label="Brief time" step={30} className="w-28" />
            {second ? (
              <span className="flex items-center gap-1">
                <span className="text-xs text-muted-foreground">and</span>
                <TimeSelect value={second} onChange={(v) => { if (v !== times[0]) onTimes([times[0]!, v].sort()); }} label="Second brief time" step={30} className="w-28" />
                <IconButton size="sm" label="Remove the second brief" onClick={() => onTimes([times[0]!])}><X /></IconButton>
              </span>
            ) : (
              <Button size="sm" variant="ghost" icon={<Plus />} onClick={addSecond}>Add a second time</Button>
            )}
          </span>
        </SettingRow>
        <SettingRow label="Desktop notification" hint={blockedHint ?? "One notification when the brief is ready."}>
          <Switch label="Desktop notification" checked={briefOn} onChange={(v) => void set("brief", v)} />
        </SettingRow>
        <SettingRow label="Email it to me" hint={emailHint} tone={canSend && unconfirmed ? "warning" : undefined}>
          <span className="flex flex-wrap items-center justify-end gap-2" data-email-brief={canSend ? "on" : "off"}>
            {!canSend && <Button size="sm" onClick={() => nav("/access")}>Update access</Button>}
            {canSend && unconfirmed && (
              <Button size="sm" data-sign-in-again disabled={!again.ready} loading={again.busy} title={again.why ?? undefined} onClick={again.open}>Sign in again</Button>
            )}
            {canSend && notify.emailBrief && <Button size="sm" variant="ghost" loading={sending} onClick={() => void sendNow()}>Send today's brief</Button>}
            <Switch label="Email it to me" checked={canSend && notify.emailBrief} disabled={!canSend} onChange={(v) => { setUnconfirmed(false); onNotify({ ...notify, emailBrief: v }); }} />
          </span>
        </SettingRow>
        <SettingRow label="Interrupt me for urgent mail from a VIP" hint="One notification when a VIP writes and it cannot wait for the next brief. Nothing else interrupts you.">
          <Switch label="Interrupt me for urgent mail from a VIP" checked={urgentOn} onChange={(v) => void set("urgentVip", v)} />
        </SettingRow>
      </SettingCard>
    </div>
  );
}

/** Which inbox tabs Remail reads. Primary (Focused) always stays on. */
function InboxTabs({ provider, value, onChange }: { provider: keyof typeof CATEGORIES_BY_PROVIDER; value: MailCategory[]; onChange: (v: MailCategory[]) => void }) {
  const tabs = CATEGORIES_BY_PROVIDER[provider];
  const toggle = (k: MailCategory, on: boolean) => onChange(on ? [...value, k] : value.filter((c) => c !== k));
  return (
    <div className="flex flex-col gap-2">
      <SectionTitle
        title="Inbox tabs"
        hint={provider === "gmail"
          ? "Remail reads only the tabs that are on. Mail in the others is never fetched or sorted. Turning a tab on reads its last 7 days."
          : "Remail reads only what is on. Turning Other on reads its last 7 days."}
      />
      <SettingCard>
        {tabs.map((t) => (
          <SettingRow key={t.key} label={t.label} hint={t.key === "primary" ? "Always on." : undefined}>
            <Switch label={t.label} checked={t.key === "primary" || value.includes(t.key)} disabled={t.key === "primary"} onChange={(v) => toggle(t.key, v)} />
          </SettingRow>
        ))}
      </SettingCard>
    </div>
  );
}

/** A text area that saves on blur, not on every keystroke. Grows with its text, two rows at rest. */
function CommitTextarea({ value, onCommit, ...rest }: Omit<React.ComponentProps<typeof Textarea>, "value" | "onChange"> & { value: string; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => { setDraft(value); }, [value]);
  const commit = () => { if (draft.trim() !== value) onCommit(draft.trim()); };
  return (
    <Textarea
      {...rest}
      rows={2}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); commit(); }
        if (e.key === "Escape") setDraft(value);
      }}
      className="min-h-[3.75rem] resize-none [field-sizing:content]"
    />
  );
}

/** Tips and the checklist: turn tips on or off, or start the first run over (docs/ONBOARDING.md, section 6). */
function GettingStartedSettings() {
  const { view, mark } = useOnboarding();
  const { mailbox } = useMailbox();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [busy, setBusy] = useState(false);
  const again = async () => {
    if (!mailbox) return;
    setBusy(true);
    try {
      const next = await api.onboardingReset(mailbox.id);
      forgetMarks();
      qc.setQueryData<MeResponse>(keys.me, (old) => (old ? { ...old, onboarding: next } : old));
      await qc.invalidateQueries({ queryKey: keys.me });
      nav(mailbox.source === "sample" ? "/next" : "/start");
    } catch (e) {
      toast({ title: "Could not start over", detail: (e as Error).message, tone: "destructive" });
    } finally { setBusy(false); }
  };
  return (
    <div className="flex flex-col gap-2" data-settings-getting-started>
      <SectionTitle title="Getting started" />
      <SettingCard>
        <SettingRow label="Tips in Next" hint="One line on a card that shows the key for what you can do there. Each goes away once you do it.">
          <Switch label="Tips in Next" checked={!view.tipsOff} onChange={(v) => mark({ tipsOff: !v })} />
        </SettingRow>
        <SettingRow label="Start over" hint={mailbox?.source === "sample" ? "Brings back the tips and the getting started list." : "Brings back the tips, the getting started list and the setup screen for this account."}>
          <Button size="sm" onClick={() => void again()} loading={busy} data-onboarding-reset>Show it again</Button>
        </SettingRow>
      </SettingCard>
    </div>
  );
}
