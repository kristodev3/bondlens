import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { accruedInterest, BondMathError, couponPeriod, parseDate, yieldToMaturity } from "./bond-math.js";

const close = (actual: number, expected: number, tolerance: number) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `expected ${expected} ± ${tolerance}, got ${actual}`);

describe("parseDate", () => {
  it("rejects malformed and impossible dates", () => {
    assert.throws(() => parseDate("2024-2-1"), BondMathError);
    assert.throws(() => parseDate("2023-02-29"), BondMathError);
    assert.equal(parseDate("2024-02-29").toISOString(), "2024-02-29T00:00:00.000Z");
  });
});

describe("couponPeriod", () => {
  it("steps back from maturity and clamps to month end", () => {
    const period = couponPeriod(parseDate("2025-03-10"), parseDate("2025-08-31"), 4);
    assert.equal(period.previousCouponDate.toISOString().slice(0, 10), "2025-02-28");
    assert.equal(period.nextCouponDate.toISOString().slice(0, 10), "2025-05-31");
    assert.equal(period.remainingCoupons, 2);
  });

  it("treats a settlement on a coupon date as the start of the next period", () => {
    const period = couponPeriod(parseDate("2023-05-20"), parseDate("2024-05-20"), 4);
    assert.equal(period.previousCouponDate.toISOString().slice(0, 10), "2023-05-20");
    assert.equal(period.remainingCoupons, 4);
  });

  it("rejects settlement on or after maturity", () => {
    assert.throws(() => couponPeriod(parseDate("2024-05-20"), parseDate("2024-05-20"), 4), BondMathError);
  });
});

describe("accruedInterest", () => {
  it("uses 30-day months under 30/360", () => {
    const result = accruedInterest({
      couponRatePct: 12,
      faceValue: 1_000_000,
      settlementDate: "2023-06-20",
      maturityDate: "2024-05-20",
      frequency: 4,
      dayCount: "30/360",
    });
    assert.equal(result.accruedDays, 30);
    close(result.couponPerPeriod, 30_000, 1e-9);
    close(result.accruedInterest, 10_000, 1e-9);
    assert.equal(result.nextCouponDate, "2023-08-20");
  });

  it("divides by the actual period length under actual/actual", () => {
    const result = accruedInterest({
      couponRatePct: 6,
      faceValue: 100,
      settlementDate: "2024-04-15",
      maturityDate: "2030-07-15",
      frequency: 2,
      dayCount: "actual/actual",
    });
    assert.equal(result.accruedDays, 91);
    close(result.accruedInterest, 1.5, 1e-9);
  });

  it("starts accruing at the issue date in the first period", () => {
    const result = accruedInterest({
      couponRatePct: 12,
      faceValue: 1_000_000,
      settlementDate: "2023-06-20",
      maturityDate: "2024-08-20",
      frequency: 4,
      dayCount: "30/360",
      issueDate: "2023-06-05",
    });
    assert.equal(result.accrualStartDate, "2023-06-05");
    assert.equal(result.accruedDays, 15);
    close(result.accruedInterest, 5_000, 1e-9);
  });

  it("rejects a settlement before the issue date", () => {
    assert.throws(
      () =>
        accruedInterest({
          couponRatePct: 10,
          faceValue: 100,
          settlementDate: "2023-06-01",
          maturityDate: "2024-08-20",
          frequency: 4,
          dayCount: "30/360",
          issueDate: "2023-06-05",
        }),
      BondMathError,
    );
  });
});

describe("yieldToMaturity", () => {
  it("matches the spreadsheet YIELD reference example (30/360, semiannual)", () => {
    // YIELD("2008-02-15", "2016-11-15", 5.75%, 95.04287, 100, 2, 0) = 6.5%
    const result = yieldToMaturity({
      couponRatePct: 5.75,
      cleanPrice: 95.04287,
      settlementDate: "2008-02-15",
      maturityDate: "2016-11-15",
      frequency: 2,
      dayCount: "30/360",
    });
    close(result.yieldToMaturityPct, 6.5, 1e-4);
  });

  it("matches the spreadsheet PRICE reference example in reverse", () => {
    // PRICE("2008-02-15", "2017-11-15", 5.75%, 6.5%, 100, 2, 0) = 94.63436
    const result = yieldToMaturity({
      couponRatePct: 5.75,
      cleanPrice: 94.63436,
      settlementDate: "2008-02-15",
      maturityDate: "2017-11-15",
      frequency: 2,
      dayCount: "30/360",
    });
    close(result.yieldToMaturityPct, 6.5, 1e-4);
  });

  it("equals the coupon rate at par on a coupon date", () => {
    const result = yieldToMaturity({
      couponRatePct: 11,
      cleanPrice: 100,
      settlementDate: "2022-05-20",
      maturityDate: "2024-05-20",
      frequency: 4,
      dayCount: "30/360",
    });
    close(result.yieldToMaturityPct, 11, 1e-8);
    close(result.accruedInterest, 0, 1e-12);
    close(result.currentYieldPct, 11, 1e-12);
    assert.equal(result.remainingCoupons, 8);
    assert.ok(result.modifiedDuration < result.macaulayDurationYears);
    assert.ok(result.macaulayDurationYears < 2);
  });

  it("moves yield opposite to price", () => {
    const base = {
      couponRatePct: 10.5,
      settlementDate: "2021-09-01",
      maturityDate: "2022-05-27",
      frequency: 4,
      dayCount: "30/360",
    } as const;
    const premium = yieldToMaturity({ ...base, cleanPrice: 101 });
    const discount = yieldToMaturity({ ...base, cleanPrice: 99 });
    assert.ok(premium.yieldToMaturityPct < 10.5);
    assert.ok(discount.yieldToMaturityPct > 10.5);
    close(premium.dirtyPrice - 101, premium.accruedInterest, 1e-12);
  });

  it("rejects non-positive prices", () => {
    assert.throws(
      () =>
        yieldToMaturity({
          couponRatePct: 10,
          cleanPrice: 0,
          settlementDate: "2022-01-01",
          maturityDate: "2024-01-01",
          frequency: 2,
          dayCount: "30/360",
        }),
      BondMathError,
    );
  });
});
