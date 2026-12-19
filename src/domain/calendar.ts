// src/domain/calendar.ts

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;
const QATAR_UTC_OFFSET_MS = 3 * 60 * 60 * 1000; // AST is UTC+3 year-round (no DST)

/** Frozen anchor for the bundled Doha sandbox so seed batches never expire before review. */
export const SANDBOX_ANCHOR_DATE = '2026-12-20';

/**
 * Parses a strict YYYY-MM-DD calendar string into an integer UTC day index.
 * Throws if the date string is malformed or represents a rolled-over date (e.g. 2026-02-30).
 */
export function isoDateToEpochDay(isoDate: string): number {
  const match = ISO_DATE_RE.exec(isoDate.trim());
  if (!match) {
    throw new Error(`Invalid ISO calendar date (expected YYYY-MM-DD): "${isoDate}"`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  const utcMs = Date.UTC(year, month - 1, day);
  const check = new Date(utcMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new Error(`Non-existent calendar date: "${isoDate}"`);
  }

  return Math.floor(utcMs / MS_PER_DAY);
}

/** Converts an integer UTC epoch day back to a strict YYYY-MM-DD string. */
export function epochDayToIsoDate(epochDay: number): string {
  const d = new Date(Math.trunc(epochDay) * MS_PER_DAY);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Returns signed integer days from `fromIso` to `toIso` (positive if `toIso` is later). */
export function diffCalendarDays(fromIso: string, toIso: string): number {
  return isoDateToEpochDay(toIso) - isoDateToEpochDay(fromIso);
}

/** Adds an integer number of days to a YYYY-MM-DD string with zero local-timezone drift. */
export function addCalendarDays(isoDate: string, deltaDays: number): string {
  return epochDayToIsoDate(isoDateToEpochDay(isoDate) + Math.trunc(deltaDays));
}

/** Returns today's calendar date in Doha (Qatar AST, UTC+3) as YYYY-MM-DD. */
export function todayQatarAST(nowMs: number = Date.now()): string {
  const astDate = new Date(nowMs + QATAR_UTC_OFFSET_MS);
  const y = astDate.getUTCFullYear();
  const m = String(astDate.getUTCMonth() + 1).padStart(2, '0');
  const d = String(astDate.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isValidIsoDate(value: string): boolean {
  try {
    isoDateToEpochDay(value);
    return true;
  } catch {
    return false;
  }
}
