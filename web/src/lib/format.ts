// Display formatting shared by the views.

export function formatUsd(value: number | null): string {
  if (value === null) return "n/a";
  if (value === 0) return "$0";
  return value < 0.01 ? `$${value.toFixed(4)}` : `$${value.toFixed(2)}`;
}

export function formatMs(ms: number | null): string {
  if (ms === null) return "n/a";
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

export const formatInt = (n: number) => n.toLocaleString("en-US");

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
}

/** "couponRatePct" -> "Coupon rate (%)" for tool inputs and outputs. */
const LABELS: Record<string, string> = {
  couponRatePct: "Coupon rate (%)",
  cleanPrice: "Clean price",
  settlementDate: "Settlement date",
  maturityDate: "Maturity date",
  issueDate: "Issue date",
  frequency: "Coupons per year",
  dayCount: "Day count",
  faceValue: "Face value",
  yieldToMaturityPct: "Yield to maturity (%)",
  currentYieldPct: "Current yield (%)",
  accruedInterestPer100: "Accrued interest per 100",
  accruedInterest: "Accrued interest",
  accruedDays: "Accrued days",
  couponPerPeriod: "Coupon per period",
  dirtyPrice: "Dirty price",
  macaulayDurationYears: "Macaulay duration (years)",
  modifiedDuration: "Modified duration",
  yearsToMaturity: "Years to maturity",
  remainingCoupons: "Remaining coupons",
  nextCouponDate: "Next coupon date",
  previousCouponDate: "Previous coupon date",
  accrualStartDate: "Accrual start",
  rankedByYield: "Ranked by yield",
};

export function fieldLabel(key: string): string {
  return LABELS[key] ?? key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());
}

export function formatValue(value: unknown): string {
  if (typeof value === "number") return value.toLocaleString("en-US", { maximumFractionDigits: 6 });
  if (Array.isArray(value) && value.every((v) => typeof v !== "object")) return value.join(", ");
  if (value === null || value === undefined) return "-";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export const TOOL_NAMES: Record<string, string> = {
  calculateYield: "Yield calculation",
  calculateAccruedInterest: "Accrued interest",
  compareBonds: "Bond comparison",
};
