// Comptes marque, phase 8, step 79: the brand's report. Pure: the route loads
// the posts of the order, this file adds them up, writes the CSV and the
// Monday summary.

export interface ReportPost {
  accountHandle: string;
  network: string;
  city: string;
  publishedAt: Date;
  /** Verified views kept for pay (30-day window). */
  views: number;
  /** WhatsApp messages brought by the account's VZ code (phase 9), 0 until then. */
  messages: number;
  /** What the brand paid for the post: its share of the plan plus views beyond it. */
  cost: number;
}

export interface ReportLine {
  key: string;
  posts: number;
  views: number;
  messages: number;
  cost: number;
  /** Cost for 1 000 verified views, null without views. */
  costPer1000: number | null;
}

function line(key: string, posts: ReportPost[]): ReportLine {
  const views = posts.reduce((s, p) => s + p.views, 0);
  const cost = posts.reduce((s, p) => s + p.cost, 0);
  return {
    key,
    posts: posts.length,
    views,
    messages: posts.reduce((s, p) => s + p.messages, 0),
    cost,
    costPer1000: views > 0 ? Math.round((cost * 1000) / views) : null,
  };
}

function groupBy(posts: ReportPost[], keyOf: (p: ReportPost) => string) {
  const groups = new Map<string, ReportPost[]>();
  for (const p of posts) groups.set(keyOf(p), [...(groups.get(keyOf(p)) ?? []), p]);
  return [...groups].map(([k, ps]) => line(k, ps)).sort((a, b) => b.views - a.views || a.key.localeCompare(b.key));
}

export function brandReport(posts: ReportPost[], from: Date, to: Date) {
  const inPeriod = posts.filter((p) => p.publishedAt >= from && p.publishedAt < to);
  return {
    from,
    to,
    total: line("total", inPeriod),
    byAccount: groupBy(inPeriod, (p) => `@${p.accountHandle.replace(/^@/, "")} · ${p.network}`),
    byCity: groupBy(inPeriod, (p) => p.city),
    byNetwork: groupBy(inPeriod, (p) => p.network),
  };
}

const cell = (v: string | number) => {
  const s = String(v);
  // Quotes and formula characters, so a spreadsheet never runs a cell.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[;"\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** One row per post, semicolons as French spreadsheets expect. */
export function reportCsv(posts: ReportPost[]) {
  const head = ["Date", "Compte", "Réseau", "Ville", "Vues vérifiées", "Messages", "Coût (FCFA)"];
  const rows = [...posts]
    .sort((a, b) => a.publishedAt.getTime() - b.publishedAt.getTime())
    .map((p) => [p.publishedAt.toISOString().slice(0, 16).replace("T", " "), p.accountHandle.replace(/^@/, ""), p.network, p.city, p.views, p.messages, p.cost]);
  return "\uFEFF" + [head, ...rows].map((r) => r.map(cell).join(";")).join("\r\n") + "\r\n";
}

const fr = (n: number) => n.toLocaleString("fr-FR").replace(/\u202f|\u00a0/g, " ");

/** The Monday summary, short enough for a WhatsApp message. */
export function mondaySummary(brand: string, report: ReturnType<typeof brandReport>, healthRed: string[]) {
  const t = report.total;
  const best = report.byAccount[0];
  const lines = [
    `Viewzo · ${brand} · semaine du ${report.from.toISOString().slice(0, 10).split("-").reverse().join("/")}`,
    `${fr(t.posts)} publications, ${fr(t.views)} vues vérifiées, ${fr(t.messages)} messages.`,
    t.costPer1000 === null ? "Pas encore de vues vérifiées." : `Coût pour 1 000 vues : ${fr(t.costPer1000)} FCFA.`,
  ];
  if (best && best.views > 0) lines.push(`Meilleur compte : ${best.key} (${fr(best.views)} vues).`);
  if (healthRed.length) lines.push(`À surveiller : ${healthRed.join(", ")}.`);
  return lines.join("\n");
}

/**
 * The next Monday 08:00 in a time zone (e.g. "Africa/Lome"), as a UTC date.
 * West and Central Africa have no daylight saving, but the offset is read
 * from Intl so any zone works.
 */
export function nextMondayEight(timeZone: string, now = new Date()) {
  const offsetMs = (d: Date) => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).formatToParts(d);
    const n = (t: string) => Number(parts.find((p) => p.type === t)!.value);
    return Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second")) - Math.floor(d.getTime() / 1000) * 1000;
  };
  const local = new Date(now.getTime() + offsetMs(now));
  const daysAhead = (8 - local.getUTCDay()) % 7;
  let target = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + daysAhead, 8);
  if (target <= local.getTime()) target += 7 * 24 * 3600 * 1000;
  return new Date(target - offsetMs(new Date(target)));
}
