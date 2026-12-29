// Amounts, counts and dates, written the same way on every page.

const NBSP = "\u00a0";

/** 14200 → "14 200", with spaces wide enough to read. */
export function count(n: number) {
  return n.toLocaleString("fr-FR").replace(/[\u202f\u00a0]/g, NBSP);
}

/** 4500 → "4 500 FCFA". */
export function formatFcfa(amount: number) {
  return `${count(amount)}${NBSP}FCFA`;
}

/** "1 tâche", "3 tâches"; [many] for irregular plurals. */
export function plural(n: number, one: string, many = `${one}s`) {
  return `${count(n)}${NBSP}${n >= 2 ? many : one}`;
}

const DAY = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short" });
const DAY_YEAR = new Intl.DateTimeFormat("fr-FR", {
  day: "numeric",
  month: "short",
  year: "numeric",
});

type When = string | number | Date;

const midnight = (d: Date) =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** Whole days from today in the person's time zone: -1 is yesterday. */
export function daysFromToday(value: When, now = new Date()) {
  return Math.round((midnight(new Date(value)) - midnight(now)) / 86_400_000);
}

/** "23 déc.", with the year when it is another one and not close by. */
export function day(value: When, now = new Date()) {
  const d = new Date(value);
  const same =
    d.getFullYear() === now.getFullYear() ||
    Math.abs(daysFromToday(d, now)) < 90;
  return (same ? DAY : DAY_YEAR).format(d)
    .replace(/^1\s/, "1er ")
    .replace(/\s/g, NBSP);
}

/** "8 h 45", "14 h". */
export function hour(value: When) {
  const d = new Date(value);
  const m = d.getMinutes();
  return `${d.getHours()}${NBSP}h${m ? `${NBSP}${String(m).padStart(2, "0")}` : ""}`;
}

const NEAR: Record<number, string> = {
  [-1]: "hier",
  0: "aujourd’hui",
  1: "demain",
};

/** "aujourd’hui", "hier", "demain", else "23 déc.". */
export function nearDay(value: When, now = new Date()) {
  return NEAR[daysFromToday(value, now)] ?? day(value, now);
}

/** "23 déc., 8 h 45". */
export function dayTime(value: When, now = new Date()) {
  return `${day(value, now)}, ${hour(value)}`;
}

/** "aujourd’hui, 14 h 05", "23 déc., 8 h": alone, never after "le". */
export function nearDayTime(value: When, now = new Date()) {
  return `${nearDay(value, now)}, ${hour(value)}`;
}

/** Ends a sentence, unless it ends with "déc." already. */
export const stop = (s: string) => (s.endsWith(".") ? s : `${s}.`);

export const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
