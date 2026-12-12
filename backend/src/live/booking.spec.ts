import {
  bookingCancelCost,
  bookingPayout,
  bookingSplit,
  countryZone,
  fitsWindows,
  localTime,
  readMinutes,
  validWindows,
} from './billing';

describe('lives booked by the hour', () => {
  it('keeps Viewzo’s share and pays the creator the rest', () => {
    expect(bookingSplit(10_000, 10)).toEqual({
      cost: 10_000,
      earned: 9_000,
      fee: 1_000,
    });
    // The share is rounded up, the creator never gets a fraction.
    expect(bookingSplit(2_505, 10)).toEqual({
      cost: 2_505,
      earned: 2_254,
      fee: 251,
    });
  });

  it('pays the full price from 80 % of the booked time', () => {
    const base = { price: 20_000, bookedMinutes: 120, commissionPct: 10 };
    expect(bookingPayout({ ...base, readMinutes: 96 }).cost).toBe(20_000);
    expect(bookingPayout({ ...base, readMinutes: 130 }).cost).toBe(20_000);
    // Shorter: the share read, the rest goes back to the shop.
    expect(bookingPayout({ ...base, readMinutes: 60 })).toEqual({
      cost: 10_000,
      earned: 9_000,
      fee: 1_000,
    });
    expect(bookingPayout({ ...base, readMinutes: 10 }).cost).toBe(0);
  });

  it('charges half of a booking cancelled late, nothing otherwise', () => {
    const now = new Date('2026-12-20T10:00:00Z');
    const price = 15_000;
    expect(
      bookingCancelCost({
        price,
        accepted: true,
        startsAt: new Date('2026-12-21T12:00:00Z'),
        now,
      }),
    ).toBe(0);
    expect(
      bookingCancelCost({
        price,
        accepted: true,
        startsAt: new Date('2026-12-21T08:00:00Z'),
        now,
      }),
    ).toBe(7_500);
    // Not accepted yet: the creator did not commit, the shop pays nothing.
    expect(
      bookingCancelCost({
        price,
        accepted: false,
        startsAt: new Date('2026-12-20T12:00:00Z'),
        now,
      }),
    ).toBe(0);
  });

  it('counts the minutes seen on TikTok, not the ones on the button', () => {
    const startedAt = new Date('2026-12-20T18:00:00Z');
    const endedAt = new Date('2026-12-20T20:00:00Z');
    expect(
      readMinutes({
        startedAt,
        endedAt,
        lastSeenAt: new Date('2026-12-20T19:00:00Z'),
      }),
    ).toBe(65);
    expect(
      readMinutes({
        startedAt,
        endedAt,
        lastSeenAt: new Date('2026-12-20T19:58:00Z'),
      }),
    ).toBe(120);
    expect(readMinutes({ startedAt, endedAt, lastSeenAt: null })).toBe(0);
  });

  it('places a live in the creator’s windows, in their local time', () => {
    const windows = [{ day: 5, from: '18:00', to: '22:00' }];
    // Saturday 19 December 2026, 18:00 in Lomé (UTC) and 19:00 in Cotonou.
    const at = new Date('2026-12-19T18:00:00Z');
    expect(localTime(at, countryZone('TG'))).toEqual({ day: 5, minutes: 1080 });
    expect(fitsWindows(windows, at, 2, countryZone('TG'))).toBe(true);
    expect(fitsWindows(windows, at, 5, countryZone('TG'))).toBe(false);
    expect(fitsWindows(windows, at, 3, countryZone('BJ'))).toBe(true);
    expect(fitsWindows(windows, at, 4, countryZone('BJ'))).toBe(false);
  });

  it('checks the windows a creator sends', () => {
    expect(validWindows([{ day: 0, from: '09:00', to: '24:00' }])).toBe(true);
    expect(validWindows([{ day: 7, from: '09:00', to: '12:00' }])).toBe(false);
    expect(validWindows([{ day: 1, from: '12:00', to: '09:00' }])).toBe(false);
    expect(validWindows([{ day: 1, from: '9h', to: '12:00' }])).toBe(false);
    expect(validWindows('lundi')).toBe(false);
  });
});
