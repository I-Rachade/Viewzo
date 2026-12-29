import type { MarketLiveCard } from "@/lib/api";

// "Ajouter à mon agenda": the live in the person's own calendar, with the
// link to its page. No account needed.

const LASTS_MS = 60 * 60 * 1000;
const stamp = (t: number) =>
  new Date(t).toISOString().replace(/[-:]|\.\d{3}/g, "");
const text = (s: string) => s.replace(/([\\;,])/g, "\\$1").replace(/\n/g, "\\n");

type Event = Pick<MarketLiveCard, "id" | "title" | "at"> & { shop: string };

const about = (live: Event) => {
  const start = new Date(live.at).getTime();
  return {
    start: stamp(start),
    end: stamp(start + LASTS_MS),
    title: `Live : ${live.title} · ${live.shop}`,
    url: `${window.location.origin}/marche/lives/${live.id}`,
  };
};

/** An .ics file, which rings 15 minutes before. */
export function icsFile(live: Event) {
  const e = about(live);
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Viewzo//Marche//FR",
    "BEGIN:VEVENT",
    `UID:${live.id}@viewzo.app`,
    `DTSTAMP:${e.start}`,
    `DTSTART:${e.start}`,
    `DTEND:${e.end}`,
    `SUMMARY:${text(e.title)}`,
    `DESCRIPTION:${text(e.url)}`,
    `URL:${e.url}`,
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    `DESCRIPTION:${text(e.title)}`,
    "TRIGGER:-PT15M",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}

/**
 * Apple's calendar opens the file; elsewhere Google's page, which Android
 * gives to its own calendar.
 */
export function addToCalendar(live: Event) {
  const apple = /iPhone|iPad|Macintosh/.test(navigator.userAgent);
  if (!apple) {
    const e = about(live);
    const query = new URLSearchParams({
      action: "TEMPLATE",
      text: e.title,
      dates: `${e.start}/${e.end}`,
      details: e.url,
    });
    window.open(
      `https://calendar.google.com/calendar/render?${query}`,
      "_blank",
      "noopener",
    );
    return;
  }
  const url = URL.createObjectURL(
    new Blob([icsFile(live)], { type: "text/calendar;charset=utf-8" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "live-viewzo.ics";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
