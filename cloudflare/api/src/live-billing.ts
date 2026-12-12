// Copied from backend/src/live/billing.ts.
// Money and rules of live selling by creators. Prices per country live in
// LiveRate (back-office); these defaults apply to countries without a row.

export interface LiveRates {
  // What 100 viewers at the peak of a creator's live cost the advertiser.
  advertiserPer100: number;
  // What the creator earns for them; the difference is Viewzo's margin.
  creatorPer100: number;
  // Service fee of an advertiser's own live.
  selfFee: number;
  // Lives booked by the hour: limits of a creator's price of the hour.
  bookingMinRate: number;
  bookingMaxRate: number;
  // Viewzo's share of a booking, in percent of the price.
  bookingCommission: number;
}

// Same margin as campaigns (1,000 FCFA billed, 450 FCFA earned).
export const DEFAULT_LIVE_RATES: LiveRates = {
  advertiserPer100: 1_000,
  creatorPer100: 450,
  selfFee: 2_000,
  bookingMinRate: 2_000,
  bookingMaxRate: 100_000,
  bookingCommission: 10,
};

// A creator's live shorter than this is not paid.
export const MIN_PAID_MINUTES = 15;
// TikTok followers a creator needs to accept a live.
export const MIN_LIVE_FOLLOWERS = 1_000;
// After a withdrawal the creator accepts no live for this long.
export const WITHDRAW_BLOCK_DAYS = 10;
// Withdrawals in a row that ban the creator from lives.
export const BAN_AFTER_WITHDRAWALS = 3;
// Creators may start this long before the offer's period opens.
export const EARLY_START_MS = 30 * 60 * 1000;

/** What the advertiser can pay one creator: an equal share of the budget. */
export function slotCap(budget: number, slots: number) {
  return slots > 0 ? Math.floor(budget / slots) : 0;
}

/**
 * Pay of one creator's live: per started 100 viewers at the peak, nothing
 * under the minimum duration, never more than the slot's share of the budget.
 */
export function livePayout(input: {
  peakViewers: number;
  minutes: number;
  rates: LiveRates;
  cap: number;
}) {
  const { peakViewers, minutes, rates, cap } = input;
  if (minutes < MIN_PAID_MINUTES || peakViewers < 100) {
    return { cost: 0, earned: 0 };
  }
  const hundreds = Math.floor(peakViewers / 100);
  const cost = Math.min(hundreds * rates.advertiserPer100, Math.max(0, cap));
  // The creator keeps the same share of what is billed.
  const earned = Math.floor(
    (cost * rates.creatorPer100) / rates.advertiserPer100,
  );
  return { cost, earned };
}

/** A jump between two viewer counts that bought views would explain. */
export function isViewerSpike(previous: number, next: number) {
  return next - previous >= 500 && next > previous * 4;
}

/** Why an audience needs the team before the creator is paid, if it does. */
export function audienceFlag(input: {
  peakViewers: number;
  followers: number | null;
  spike: boolean;
}) {
  const reasons: string[] = [];
  if (input.spike) reasons.push('Hausse brutale de spectateurs');
  if (input.followers != null && input.peakViewers > input.followers) {
    reasons.push('Plus de spectateurs que d’abonnés');
  }
  return reasons.length ? reasons.join(' · ') : null;
}

/** Link that opens a WhatsApp chat with the shop, the buyer's code typed in. */
export function whatsappLink(whatsapp: string, code: string) {
  const digits = whatsapp.replace(/\D/g, '');
  return `https://wa.me/${digits}?text=${encodeURIComponent(code)}`;
}

/** Line added to the answer read out in the live. */
export function contactLine(whatsapp: string, code: string) {
  return `Écris ${code} à la boutique sur WhatsApp : wa.me/${whatsapp.replace(/\D/g, '')}`;
}

// --- Lives booked by the hour ------------------------------------------------

// A booking lasts 1 to 3 hours and is made at least a day ahead.
export const BOOKING_MIN_HOURS = 1;
export const BOOKING_MAX_HOURS = 3;
export const BOOKING_LEAD_MS = 24 * 3600 * 1000;
export const BOOKING_MAX_AHEAD_DAYS = 60;
// The creator answers within 12 hours, or the booking lapses.
export const BOOKING_ANSWER_MS = 12 * 3600 * 1000;
// Share of the booked time read on TikTok that earns the full price.
export const BOOKING_FULL_SHARE = 0.8;
// Cancelled by the shop less than this before the live: half is due.
export const BOOKING_FREE_CANCEL_MS = 24 * 3600 * 1000;
export const BOOKING_LATE_CANCEL_SHARE = 0.5;
// Without a sign from TikTok for this long, the live counts as stopped.
export const READ_GAP_MS = 5 * 60 * 1000;

/** What the creator earns from what the shop pays, after Viewzo's share. */
export function bookingSplit(cost: number, commissionPct: number) {
  const fee = Math.ceil((cost * commissionPct) / 100);
  return { cost, earned: Math.max(0, cost - fee), fee: Math.min(cost, fee) };
}

/**
 * Pay of a booked live: the full price from 80 % of the booked time read on
 * TikTok, the share actually read below that, nothing under the minimum.
 */
export function bookingPayout(input: {
  price: number;
  bookedMinutes: number;
  readMinutes: number;
  commissionPct: number;
}) {
  const { price, bookedMinutes, readMinutes, commissionPct } = input;
  if (readMinutes < MIN_PAID_MINUTES || bookedMinutes <= 0) {
    return { cost: 0, earned: 0, fee: 0 };
  }
  const share = readMinutes / bookedMinutes;
  const cost =
    share >= BOOKING_FULL_SHARE
      ? price
      : Math.min(price, Math.floor(price * share));
  return bookingSplit(cost, commissionPct);
}

/** What a cancelled booking costs the shop: nothing a day ahead, else half. */
export function bookingCancelCost(input: {
  price: number;
  startsAt: Date;
  accepted: boolean;
  now?: Date;
}) {
  const now = input.now ?? new Date();
  if (!input.accepted) return 0;
  if (input.startsAt.getTime() - now.getTime() >= BOOKING_FREE_CANCEL_MS) {
    return 0;
  }
  return Math.floor(input.price * BOOKING_LATE_CANCEL_SHARE);
}

/**
 * Minutes of a live actually seen on TikTok: from the start to its last
 * sign (viewers, comments), plus a short gap, never past its end.
 */
export function readMinutes(input: {
  startedAt: Date | null;
  endedAt: Date | null;
  lastSeenAt: Date | null;
}) {
  const { startedAt, endedAt, lastSeenAt } = input;
  if (!startedAt || !endedAt || !lastSeenAt) return 0;
  const end = Math.min(endedAt.getTime(), lastSeenAt.getTime() + READ_GAP_MS);
  return Math.max(0, (end - startedAt.getTime()) / 60_000);
}

export interface BookingWindow {
  // Monday = 0 … Sunday = 6, in the creator's local time.
  day: number;
  from: string; // "HH:MM"
  to: string; // "HH:MM", after from, same day ("24:00" for midnight)
}

// Local time of the countries Viewzo serves.
const COUNTRY_ZONES: Record<string, string> = {
  TG: 'Africa/Lome',
  BJ: 'Africa/Porto-Novo',
  CI: 'Africa/Abidjan',
  SN: 'Africa/Dakar',
  BF: 'Africa/Ouagadougou',
  ML: 'Africa/Bamako',
  NE: 'Africa/Niamey',
  GH: 'Africa/Accra',
  NG: 'Africa/Lagos',
  CM: 'Africa/Douala',
  GA: 'Africa/Libreville',
  CD: 'Africa/Kinshasa',
  CG: 'Africa/Brazzaville',
  GN: 'Africa/Conakry',
  FR: 'Europe/Paris',
  DE: 'Europe/Berlin',
  BE: 'Europe/Brussels',
};

export function countryZone(country: string) {
  return COUNTRY_ZONES[country.toUpperCase()] ?? 'UTC';
}

const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/** Weekday (Monday = 0) and minutes since midnight of a moment in a zone. */
export function localTime(at: Date, zone: string) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  return {
    day: days.indexOf(get('weekday')),
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
  };
}

/** Whether the whole live fits one of the creator's windows. */
export function fitsWindows(
  windows: BookingWindow[],
  startsAt: Date,
  hours: number,
  zone: string,
) {
  const start = localTime(startsAt, zone);
  const end = start.minutes + hours * 60;
  return windows.some(
    (w) =>
      w.day === start.day &&
      toMinutes(w.from) <= start.minutes &&
      end <= toMinutes(w.to),
  );
}

/** Checks a creator's windows: valid days and hours, from before to. */
export function validWindows(input: unknown): input is BookingWindow[] {
  if (!Array.isArray(input) || input.length > 21) return false;
  const hhmm = /^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/;
  return input.every((w: unknown) => {
    if (!w || typeof w !== 'object') return false;
    const { day, from, to } = w as Record<string, unknown>;
    return (
      Number.isInteger(day) &&
      (day as number) >= 0 &&
      (day as number) <= 6 &&
      typeof from === 'string' &&
      typeof to === 'string' &&
      hhmm.test(from) &&
      hhmm.test(to) &&
      from !== '24:00' &&
      toMinutes(from) < toMinutes(to)
    );
  });
}
