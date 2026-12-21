// Lead Desk runs on the India calendar: the daily summary covers yesterday in
// IST and the dashboard counter is "leads today" in IST.
//
// Build those boundaries from an explicit offset, never from the process clock's
// local time. The API runs on AWS Lambda, where the process timezone is UTC no
// matter which region the function is deployed in, so `new Date('2026-12-21T00:00:00')`
// there means midnight UTC, which is 05:30 IST.
export const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;

// The IST calendar date (YYYY-MM-DD) that `date` falls on.
export function istDateKey(date = new Date()) {
  return new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

// Half-open window [start, end) covering the whole IST day that `date` falls in.
// `end` is the next IST midnight, so a lead at 23:59:59.999 is inside the day and
// a lead at 00:00:00.000 belongs to the next one, with no gap and no overlap.
export function istDayWindow(date = new Date()) {
  const ymd = istDateKey(date);
  const start = new Date(`${ymd}T00:00:00.000+05:30`);
  return { ymd, start, end: new Date(start.getTime() + DAY_MS) };
}
