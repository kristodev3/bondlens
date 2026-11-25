// Fixed-rate bond math used by the chat tools. Pure: no config or I/O imports.
//
// Conventions (documented because prospectuses state them and answers depend on them):
// - Coupon dates are generated backward from maturity in steps of 12/frequency months,
//   keeping maturity's day of month (clamped to the month's length).
// - Yield to maturity is the street-convention yield compounded at the coupon frequency:
//   dirty price = sum of cash flows discounted at (1 + y/f)^(periods to each flow).
//   The final period uses the same formula (no money-market simplification).
// - Prices are per 100 of face value; rates are percentages (10.5 means 10.5%).

export type DayCount = "30/360" | "actual/actual" | "actual/365";
export type Frequency = 1 | 2 | 4 | 12;

export class BondMathError extends Error {}

const MS_PER_DAY = 86_400_000;

/** Parses "YYYY-MM-DD" as a UTC date; throws on impossible dates such as 2024-02-30. */
export function parseDate(iso: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) throw new BondMathError(`invalid date "${iso}", expected YYYY-MM-DD`);
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) throw new BondMathError(`invalid date "${iso}"`);
  return date;
}

export function formatDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function daysInMonth(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

/** Moves `months` months from `date`, using `anchorDay` clamped to the target month's length. */
function addMonths(date: Date, months: number, anchorDay: number): Date {
  const total = date.getUTCFullYear() * 12 + date.getUTCMonth() + months;
  const year = Math.floor(total / 12);
  const month = total - year * 12;
  return new Date(Date.UTC(year, month, Math.min(anchorDay, daysInMonth(year, month))));
}

function actualDays(from: Date, to: Date): number {
  return Math.round((to.getTime() - from.getTime()) / MS_PER_DAY);
}

/** 30/360 bond basis: day 31 becomes 30; an end date on the 31st becomes 30 when the start is the 30th or 31st. */
function days30360(from: Date, to: Date): number {
  const d1 = Math.min(from.getUTCDate(), 30);
  const d2 = to.getUTCDate() === 31 && d1 === 30 ? 30 : to.getUTCDate();
  return (
    360 * (to.getUTCFullYear() - from.getUTCFullYear()) + 30 * (to.getUTCMonth() - from.getUTCMonth()) + (d2 - d1)
  );
}

export interface CouponPeriod {
  previousCouponDate: Date;
  nextCouponDate: Date;
  /** Coupons still to be paid, including the one on `nextCouponDate`. */
  remainingCoupons: number;
}

export function couponPeriod(settlement: Date, maturity: Date, frequency: Frequency): CouponPeriod {
  if (settlement >= maturity) throw new BondMathError("settlement date must be before the maturity date");
  const step = 12 / frequency;
  const anchorDay = maturity.getUTCDate();
  let next = maturity;
  for (let k = 1; ; k++) {
    const previous = addMonths(maturity, -k * step, anchorDay);
    if (previous <= settlement) return { previousCouponDate: previous, nextCouponDate: next, remainingCoupons: k };
    next = previous;
  }
}

/**
 * Accrued and remaining parts of the current coupon period, in units of one period.
 * `accrualStart` is the later of the previous coupon date and the issue date.
 */
function periodFractions(
  period: CouponPeriod,
  accrualStart: Date,
  settlement: Date,
  frequency: Frequency,
  dayCount: DayCount,
): { accrued: number; remaining: number; accruedDays: number } {
  const { previousCouponDate: prev, nextCouponDate: next } = period;
  switch (dayCount) {
    case "30/360": {
      const length = 360 / frequency;
      const accruedDays = days30360(accrualStart, settlement);
      return { accrued: accruedDays / length, remaining: days30360(settlement, next) / length, accruedDays };
    }
    case "actual/actual": {
      // ICMA: actual days over the actual length of the regular coupon period.
      const length = actualDays(prev, next);
      const accruedDays = actualDays(accrualStart, settlement);
      return { accrued: accruedDays / length, remaining: actualDays(settlement, next) / length, accruedDays };
    }
    case "actual/365": {
      const length = 365 / frequency;
      const accruedDays = actualDays(accrualStart, settlement);
      return { accrued: accruedDays / length, remaining: actualDays(settlement, next) / length, accruedDays };
    }
  }
}

export interface AccruedInterestInput {
  couponRatePct: number;
  faceValue: number;
  settlementDate: string;
  maturityDate: string;
  frequency: Frequency;
  dayCount: DayCount;
  /** Accrual starts here when it falls after the previous regular coupon date (first coupon period). */
  issueDate?: string | undefined;
}

export interface AccruedInterestResult {
  accruedInterest: number;
  accruedDays: number;
  couponPerPeriod: number;
  previousCouponDate: string;
  nextCouponDate: string;
  accrualStartDate: string;
}

export function accruedInterest(input: AccruedInterestInput): AccruedInterestResult {
  const settlement = parseDate(input.settlementDate);
  const maturity = parseDate(input.maturityDate);
  const period = couponPeriod(settlement, maturity, input.frequency);

  let accrualStart = period.previousCouponDate;
  if (input.issueDate !== undefined) {
    const issue = parseDate(input.issueDate);
    if (issue > settlement) throw new BondMathError("settlement date must not be before the issue date");
    if (issue > accrualStart) accrualStart = issue;
  }

  const { accrued, accruedDays } = periodFractions(period, accrualStart, settlement, input.frequency, input.dayCount);
  const couponPerPeriod = (input.faceValue * input.couponRatePct) / 100 / input.frequency;
  return {
    accruedInterest: couponPerPeriod * accrued,
    accruedDays,
    couponPerPeriod,
    previousCouponDate: formatDate(period.previousCouponDate),
    nextCouponDate: formatDate(period.nextCouponDate),
    accrualStartDate: formatDate(accrualStart),
  };
}

export interface YieldInput {
  couponRatePct: number;
  /** Clean price per 100 of face value. */
  cleanPrice: number;
  settlementDate: string;
  maturityDate: string;
  frequency: Frequency;
  dayCount: DayCount;
}

export interface YieldResult {
  yieldToMaturityPct: number;
  currentYieldPct: number;
  /** Per 100 of face value. */
  accruedInterest: number;
  dirtyPrice: number;
  macaulayDurationYears: number;
  modifiedDuration: number;
  yearsToMaturity: number;
  remainingCoupons: number;
  nextCouponDate: string;
}

export function yieldToMaturity(input: YieldInput): YieldResult {
  if (!(input.cleanPrice > 0)) throw new BondMathError("clean price must be positive");
  const settlement = parseDate(input.settlementDate);
  const maturity = parseDate(input.maturityDate);
  const f = input.frequency;
  const period = couponPeriod(settlement, maturity, f);
  const { accrued, remaining } = periodFractions(period, period.previousCouponDate, settlement, f, input.dayCount);

  const coupon = input.couponRatePct / f;
  const accruedPer100 = coupon * accrued;
  const dirtyPrice = input.cleanPrice + accruedPer100;
  // Periods from settlement to each cash flow: remaining, remaining + 1, ...
  const times = Array.from({ length: period.remainingCoupons }, (_, i) => remaining + i);
  const flows = times.map((_, i) => (i === times.length - 1 ? coupon + 100 : coupon));
  const presentValue = (y: number) => flows.reduce((sum, cf, i) => sum + cf / (1 + y / f) ** times[i]!, 0);

  // Price falls monotonically as yield rises, so bisection always converges.
  let low = -0.99 * f;
  let high = 10;
  if (presentValue(high) > dirtyPrice) throw new BondMathError("price implies a yield above 1000%");
  if (presentValue(low) < dirtyPrice) throw new BondMathError("price is too high to imply a yield");
  for (let i = 0; i < 200 && high - low > 1e-12; i++) {
    const mid = (low + high) / 2;
    if (presentValue(mid) > dirtyPrice) low = mid;
    else high = mid;
  }
  const y = (low + high) / 2;

  const discounted = flows.map((cf, i) => cf / (1 + y / f) ** times[i]!);
  const pv = discounted.reduce((a, b) => a + b, 0);
  const macaulay = discounted.reduce((sum, d, i) => sum + (times[i]! / f) * d, 0) / pv;

  return {
    yieldToMaturityPct: y * 100,
    currentYieldPct: (input.couponRatePct / input.cleanPrice) * 100,
    accruedInterest: accruedPer100,
    dirtyPrice,
    macaulayDurationYears: macaulay,
    modifiedDuration: macaulay / (1 + y / f),
    yearsToMaturity: actualDays(settlement, maturity) / 365,
    remainingCoupons: period.remainingCoupons,
    nextCouponDate: formatDate(period.nextCouponDate),
  };
}
