import { useMemo } from "react";
import { useMailboxId } from "@/lib/mailbox";
import type { ConferencingProvider } from "@remail/core/types";
import { useCalendar, useConferencing, useSettings, useSettingsMutation, useUpdateCalendar } from "@/lib/queries";
import { zoneOptions } from "@/lib/utils";
import { Badge } from "@/components/ui/Badge";
import { Skeleton } from "@/components/ui/Skeleton";
import { EmptyState, LoadError } from "@/components/ui/EmptyState";
import { Switch } from "@/components/ui/Switch";
import { Select } from "@/components/ui/Select";
import { Segmented, SegmentedMulti } from "@/components/ui/Segmented";
import { SectionTitle, SettingCard, SettingRow } from "./SettingsLayout";
import { TimeSelect } from "@/components/ui/TimeSelect";

const CONF_LABEL: Record<ConferencingProvider, string> = { "google-meet": "Google Meet", teams: "Teams", zoom: "Zoom" };

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((label, i) => ({ value: String(i), label }));
const NO_ZONE = "none";

const minutesFromTime = (v: string) => { const [h, m] = v.split(":").map(Number); return (h ?? 0) * 60 + (m ?? 0); };
const timeFromMinutes = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

export function CalendarSettings() {
  const mailboxId = useMailboxId();
  const settingsQ = useSettings(mailboxId);
  const settingsMut = useSettingsMutation(mailboxId);
  const confQ = useConferencing(mailboxId);
  const now = new Date();
  const far = new Date(now.getTime() + 60 * 864e5);
  const calQ = useCalendar(mailboxId, now.toISOString(), far.toISOString());
  const updateCal = useUpdateCalendar(mailboxId);
  const s = settingsQ.data;
  const second = s?.secondaryTimezone ?? null;
  const zones = useMemo(() => [{ value: NO_ZONE, label: "None", text: "none" }, ...zoneOptions(second)], [second]);

  if (calQ.isError) return <LoadError what="your calendars" error={calQ.error} onRetry={() => void calQ.refetch()} retrying={calQ.isFetching} className="rounded-lg border border-border bg-card" />;
  if (!calQ.data || !s) return <Skeleton className="h-64 w-full rounded-lg" />;

  type Conf = ConferencingProvider | "none";
  const confOptions: { value: Conf; label: string }[] = [...(confQ.data?.available ?? []).map((p) => ({ value: p as Conf, label: CONF_LABEL[p] })), { value: "none", label: "None" }];
  const confValue: Conf = s.defaultConferencing && confQ.data?.available.includes(s.defaultConferencing) ? s.defaultConferencing : "none";

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <SectionTitle hint="Pick which calendars show, and which ones count when Remail checks if you are free. New events go to the default one." />
        {calQ.data.calendars.length === 0 ? (
          <EmptyState title="No calendar connected." detail="Connect Google Calendar or Outlook Calendar in One to see it here." className="rounded-lg border border-border bg-card py-10" />
        ) : (
          <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
            {calQ.data.calendars.map((c) => (
              <div key={c.id} className="flex min-h-9 flex-wrap items-center gap-x-4 gap-y-1.5 px-3 py-1.5">
                <span className="flex min-w-0 flex-1 basis-40 items-center gap-2">
                  <span className="truncate text-13 font-medium">{c.name}</span>
                  {c.isDefault && <Badge>Default</Badge>}
                </span>
                <span className="flex items-center gap-x-4 max-sm:w-full max-sm:justify-between">
                  {!c.isDefault && (
                    <button type="button" onClick={() => updateCal.mutate({ calendarId: c.id, patch: { isDefault: true } })} className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline max-sm:py-2">
                      Make default
                    </button>
                  )}
                  <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    Counts as busy
                    <Switch label={`${c.name} counts as busy`} checked={c.countsForAvailability} onChange={(v) => updateCal.mutate({ calendarId: c.id, patch: { countsForAvailability: v } })} />
                  </span>
                  <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    Show
                    <Switch label={`Show ${c.name}`} checked={c.shown} onChange={(v) => updateCal.mutate({ calendarId: c.id, patch: { shown: v } })} />
                  </span>
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <SettingCard>
        <SettingRow label="Today beside your inbox" hint="Show today's meetings beside your inbox.">
          <Switch label="Today beside your inbox" checked={s.todayRail} onChange={(v) => settingsMut.mutate({ todayRail: v })} />
        </SettingRow>
        {confQ.data && confQ.data.available.length > 0 && (
          <SettingRow label="Meeting link" hint="Used for new events.">
            <Segmented label="Meeting link" value={confValue} options={confOptions} onChange={(v) => settingsMut.mutate({ defaultConferencing: v === "none" ? null : v })} />
          </SettingRow>
        )}
        <SettingRow label="Second time zone" hint="Shown next to your own on events and invites.">
          <Select
            label="Second time zone"
            value={second ?? NO_ZONE}
            onChange={(v) => settingsMut.mutate({ secondaryTimezone: v === NO_ZONE ? null : v })}
            options={zones}
            searchable
            searchPlaceholder="Search a city or zone"
            className="w-60"
          />
        </SettingRow>
        <SettingRow label="Working hours" hint="Used to spot conflicts and to offer times.">
          <div className="flex items-center gap-1.5">
            <TimeSelect step={30} className="w-28" label="Working hours start" value={timeFromMinutes(s.workingHours.startMinute)} onChange={(v) => settingsMut.mutate({ workingHours: { ...s.workingHours, startMinute: minutesFromTime(v) } })} />
            <span className="text-xs text-muted-foreground">to</span>
            <TimeSelect step={30} className="w-28" label="Working hours end" value={timeFromMinutes(s.workingHours.endMinute)} onChange={(v) => settingsMut.mutate({ workingHours: { ...s.workingHours, endMinute: minutesFromTime(v) } })} />
          </div>
        </SettingRow>
        <SettingRow label="Working days">
          <SegmentedMulti
            label="Working days"
            value={s.workingHours.days.map(String)}
            options={DAYS}
            onChange={(v) => settingsMut.mutate({ workingHours: { ...s.workingHours, days: v.map(Number).sort((a, b) => a - b) } })}
          />
        </SettingRow>
      </SettingCard>
    </div>
  );
}
