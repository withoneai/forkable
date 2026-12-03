import { useState } from "react";
import { AlertTriangle, Video } from "lucide-react";
import type { ApiInvite } from "@remail/core/api-types";
import { useRsvp, useSettings } from "@/lib/queries";
import { toast } from "@/lib/toast";
import { useKeys } from "@/lib/keys";
import { fmtDay, fmtRange } from "@/lib/calendarLayout";
import { cn, zoneName } from "@/lib/utils";
import { Button } from "../ui/Button";
import { Segmented } from "../ui/Segmented";
import { OfferTimesPanel } from "./OfferTimesPanel";

type Answer = "accepted" | "declined" | "tentative";
const LABEL: Record<Answer, string> = { accepted: "Going", declined: "Not going", tentative: "Maybe" };

function people(invite: ApiInvite): string {
  const others = invite.event.attendees.filter((a) => !a.self);
  const org = others.find((a) => a.organizer);
  const rest = others.filter((a) => a !== org);
  const first = (a: { name: string | null; email: string }) => (a.name ?? a.email).split(" ")[0];
  const head = [org ? `${first(org)} (organizer)` : null, ...rest.slice(0, 2).map(first)].filter(Boolean).join(", ");
  return rest.length > 2 ? `${head} + ${rest.length - 2}` : head;
}

/**
 * The invite, answered in the thread. Yes, Maybe and No look the same until
 * you pick one, so the card never reads as answered before it is; the one you
 * picked fills and gets a check. Join is a quiet link because most invites are
 * days away. New time is T (P is kept for Pin).
 * Moved invites show the old time struck through; cancelled ones are struck out.
 */
export function InviteCard({ mailboxId, threadId, invite }: { mailboxId: string; threadId: string; invite: ApiInvite }) {
  const settingsQ = useSettings(mailboxId);
  const tz = settingsQ.data?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const zone = zoneName(tz);
  const rsvp = useRsvp(mailboxId);
  const [answered, setAnswered] = useState<Answer | null>(null);
  const [proposeOpen, setProposeOpen] = useState(false);
  const cancelled = invite.event.status === "cancelled";
  const canRsvp = !cancelled && !invite.rsvpByEmail && !!invite.eventId;

  const act = (response: Answer) => {
    if (!canRsvp || rsvp.isPending) return;
    setAnswered(response);
    rsvp.mutate({ eventId: invite.eventId!, action: { response } }, {
      onSuccess: () => toast({ title: LABEL[response], detail: "The organizer sees your answer." }),
      onError: (e) => { setAnswered(null); toast({ title: "RSVP not sent", detail: e.message, tone: "destructive" }); },
    });
  };
  useKeys({
    y: () => { if (canRsvp) act("accepted"); else return false; },
    n: () => { if (canRsvp) act("declined"); else return false; },
    m: () => { if (canRsvp) act("tentative"); else return false; },
    t: () => { if (!cancelled) setProposeOpen(true); else return false; },
  }, { priority: 3 });

  const mine = answered ?? (invite.event.myResponse === "needsAction" ? null : invite.event.myResponse);
  const when = fmtDay(invite.event.start, tz, { weekday: "short", month: "short", day: "numeric" });

  return (
    <>
      <OfferTimesPanel mailboxId={mailboxId} threadId={threadId} open={proposeOpen} onClose={() => setProposeOpen(false)} mode="propose" />
      <section aria-label="Invite" className={cn("fade-in flex gap-3 rounded-lg border border-border bg-card p-3", cancelled && "bg-faint")}>
        <div className={cn("flex size-11 shrink-0 flex-col items-center justify-center rounded-md border border-border bg-faint leading-none", cancelled && "opacity-60")}>
          <span className="text-9 font-medium uppercase tracking-wide text-muted-foreground">{fmtDay(invite.event.start, tz, { month: "short" })}</span>
          <span className="tnum mt-0.5 text-15 font-semibold">{fmtDay(invite.event.start, tz, { day: "numeric" })}</span>
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex flex-col gap-0.5">
            <p className={cn("truncate text-13 font-semibold", cancelled && "text-muted-foreground line-through")}>{invite.event.title}</p>
            {invite.movedFrom && !cancelled ? (
              <p className="tnum text-xs text-muted-foreground">
                <span className="line-through">{fmtRange(invite.movedFrom.start, invite.movedFrom.end, tz)}</span>
                {"  "}<span className="font-medium text-foreground">Moved to {when}, {fmtRange(invite.event.start, invite.event.end, tz)}, {zone}</span>
              </p>
            ) : (
              <p className={cn("tnum text-xs text-muted-foreground", cancelled && "line-through")}>{when} · {fmtRange(invite.event.start, invite.event.end, tz)} · {zone}</p>
            )}
            <p className="truncate text-xs text-muted-foreground">{people(invite)}</p>
            {invite.conflict && !cancelled && (
              <p className="flex items-center gap-1.5 text-xs text-warning-text">
                <AlertTriangle className="size-3 shrink-0" /> Overlaps {invite.conflict.title}, {fmtRange(invite.conflict.start, invite.conflict.end, tz)}
              </p>
            )}
          </div>

          {cancelled ? (
            <p className="text-xs text-muted-foreground">The organizer cancelled this event. Nothing to answer.</p>
          ) : invite.rsvpByEmail ? (
            <p className="text-xs text-muted-foreground">This event is not on your calendar yet. Reply by email for now.</p>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5">
              <Segmented
                label="Your RSVP"
                check
                size="md"
                value={mine}
                onChange={act}
                options={[
                  { value: "accepted", label: mine === "accepted" ? "Going" : "Yes", title: "Yes (Y)" },
                  { value: "tentative", label: "Maybe", title: "Maybe (M)" },
                  { value: "declined", label: mine === "declined" ? "Not going" : "No", title: "No (N)" },
                ]}
              />
              <Button size="sm" variant="ghost" title="Propose a new time (T)" onClick={() => setProposeOpen(true)}>New time</Button>
              {invite.event.joinUrl && (
                <a href={invite.event.joinUrl} target="_blank" rel="noreferrer" className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs sm:ml-auto text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground">
                  <Video className="size-3.5" /> Join
                </a>
              )}
            </div>
          )}
        </div>
      </section>
    </>
  );
}
