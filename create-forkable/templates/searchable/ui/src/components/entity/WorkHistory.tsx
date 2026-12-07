// Where a person worked, newest first, by when they were active there (consolidation phase 7):
// one person who moved companies is one person with this history, not two people.
import { Link } from "react-router-dom";
import type { EntityDetail } from "@/contract/api-types";

const month = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", year: "numeric" }) : null);

export function WorkHistory({ detail }: { detail: EntityDetail }) {
  const h = detail.companyHistory ?? [];
  if (h.length < 2) return null;
  return (
    <section aria-label="Where they worked" data-testid="work-history" className="flex flex-col gap-1.5">
      <p className="label-caps">Where they worked</p>
      {h.map((s, i) => {
        // one month says itself once ("Nov 2026", never "Nov 2026 to Nov 2026"); the person's own locale writes the month
        const a = month(s.from), z = s.current ? "now" : month(s.to);
        const span = a && z && a !== z ? `${a} to ${z}` : a ?? z ?? "";
        const name = s.companyId ? <Link to={`/companies/${s.companyId}`} className="hover:underline">{s.name}</Link> : s.name;
        return (
          <div key={`${s.companyId ?? s.name}-${i}`} className="flex min-w-0 items-baseline gap-2 text-xs">
            <span className="min-w-0 truncate text-13 text-foreground">{name}</span>
            {s.current && <span className="rounded-sm bg-muted px-1 text-11 text-muted-foreground">Now</span>}
            <span className="tnum shrink-0 text-muted-foreground">{span}</span>
            <span className="min-w-0 flex-1 truncate text-right text-11 text-muted-foreground">{s.evidence}</span>
          </div>
        );
      })}
    </section>
  );
}
