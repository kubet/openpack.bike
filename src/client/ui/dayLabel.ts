export function startOfDay(at: number) { const d = new Date(at); d.setHours(0, 0, 0, 0); return d.getTime(); }
/** A ride list's day heading: Today, Yesterday, or the date (with its year when not this one). */
export function dayLabel(at: number, now: number) {
  const day = startOfDay(at), today = startOfDay(now);
  if (day === today) return "Today";
  // (The day before by the calendar: after a clock change it was 23 or 25 hours long.)
  if (day === startOfDay(today - 1)) return "Yesterday";
  return new Date(at).toLocaleDateString([], { weekday: "long", month: "short", day: "numeric", ...(new Date(at).getFullYear() !== new Date(now).getFullYear() ? { year: "numeric" } : {}) });
}
