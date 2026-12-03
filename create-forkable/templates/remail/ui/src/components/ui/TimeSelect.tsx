import { useMemo } from "react";
import { Select } from "./Select";

const pad = (n: number) => String(n).padStart(2, "0");

/** "09:30" as "9:30 AM". */
export function clockLabel(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${pad(m)} ${h < 12 ? "AM" : "PM"}`;
}

/**
 * A time of day as a list, in 15-minute steps. `value` and `onChange` speak
 * "HH:MM" on a 24-hour clock, the same as a time field. With `after`, only
 * later times are offered (an end after its start). A value off the
 * 15-minute grid is kept as its own row.
 */
export function TimeSelect({ value, onChange, label, after, step = 15, className }: {
  value: string; onChange: (hhmm: string) => void; label: string; after?: string; step?: number; className?: string;
}) {
  const options = useMemo(() => {
    const toMin = (t: string) => { const [h, m] = t.split(":").map(Number) as [number, number]; return h * 60 + m; };
    const from = after ? toMin(after) : -1;
    const mins = new Set<number>();
    for (let m = 0; m < 24 * 60; m += step) if (m > from) mins.add(m);
    if (value && toMin(value) > from) mins.add(toMin(value));
    return [...mins].sort((a, b) => a - b).map((m) => {
      const hhmm = `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
      const text = clockLabel(hhmm);
      return { value: hhmm, label: text, text: `${text} ${text.replace(":00", "").replace(" ", "")}` };
    });
  }, [after, step, value]);
  return <Select value={value} onChange={onChange} options={options} label={label} searchable searchPlaceholder="Type a time" className={className} />;
}
