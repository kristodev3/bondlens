// Claude tool definitions for bond calculations, and the dispatcher that runs them.
// Pure: no config or I/O imports. The Zod schemas are the single source of truth:
// they produce each tool's JSON schema and validate every input Claude sends.
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { accruedInterest, BondMathError, yieldToMaturity, type YieldResult } from "./bond-math.js";

// A short pattern keeps the tool schema small; parseDate rejects impossible dates like 2023-02-29.
const isoDate = (description: string) =>
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .meta({ description: `${description} (YYYY-MM-DD)` });
const couponRatePct = z
  .number()
  .min(0)
  .max(100)
  .meta({ description: "Annual coupon rate in percent, e.g. 10.5 for 10,50% per tahun" });
const frequency = z
  .literal([1, 2, 4, 12])
  .meta({ description: "Coupon payments per year: 4 for quarterly (setiap 3 bulan), 2 for semiannual, 12 for monthly" });
const dayCount = z.enum(["30/360", "actual/actual", "actual/365"]).meta({
  description:
    "Day count convention stated in the prospectus. Indonesian corporate bonds usually use 30/360 (1 bulan = 30 hari, 1 tahun = 360 hari); government bonds (SUN) use actual/actual.",
});
const cleanPrice = z
  .number()
  .positive()
  .max(1000)
  .meta({ description: "Clean price as a percentage of face value, e.g. 101.25" });

const YieldInput = z
  .object({
    couponRatePct,
    cleanPrice,
    settlementDate: isoDate("Purchase/settlement date"),
    maturityDate: isoDate("Maturity date (tanggal jatuh tempo)"),
    frequency,
    dayCount,
  })
  .strict();

const AccruedInterestInput = z
  .object({
    couponRatePct,
    faceValue: z.number().positive().meta({ description: "Face (principal) amount held, e.g. 1000000000 for Rp1 miliar" }),
    settlementDate: isoDate("Date to accrue interest up to"),
    maturityDate: isoDate("Maturity date, used to derive the coupon schedule"),
    frequency,
    dayCount,
    issueDate: isoDate("Issue/allotment date; give it when the settlement date falls in the first coupon period").optional(),
  })
  .strict();

const CompareBondsInput = z
  .object({
    settlementDate: isoDate("Common purchase/settlement date for all bonds"),
    bonds: z
      .array(
        z
          .object({
            name: z.string().min(1).max(100).meta({ description: "Label such as 'Seri A'" }),
            couponRatePct,
            cleanPrice,
            maturityDate: isoDate("Maturity date"),
            frequency,
            dayCount,
          })
          .strict(),
      )
      .min(2)
      .max(5),
  })
  .strict();

const definitions = {
  calculateYield: {
    schema: YieldInput,
    description:
      "Computes yield to maturity, current yield, accrued interest, dirty price and duration of a fixed-rate bond bought at a given clean price on a given date. Use for any yield or return question; never compute yields yourself.",
  },
  calculateAccruedInterest: {
    schema: AccruedInterestInput,
    description:
      "Computes the accrued coupon interest (bunga berjalan) on a face amount from the last coupon date (or issue date) up to a settlement date, plus the previous and next coupon dates.",
  },
  compareBonds: {
    schema: CompareBondsInput,
    description:
      "Compares 2-5 fixed-rate bonds bought on the same date: yield to maturity, current yield, modified duration and years to maturity for each, ranked by yield.",
  },
} as const;

export type ToolName = keyof typeof definitions;

function toInputSchema(schema: z.ZodType): Anthropic.Tool.InputSchema {
  const { $schema: _ignored, ...jsonSchema } = z.toJSONSchema(schema, { io: "input" });
  return jsonSchema as Anthropic.Tool.InputSchema;
}

/** Tool definitions in a fixed order, so the request prefix stays cacheable. */
export const BOND_TOOLS: Anthropic.Tool[] = Object.entries(definitions).map(([name, def]) => ({
  name,
  description: def.description,
  input_schema: toInputSchema(def.schema),
}));

export interface ToolRun {
  tool: string;
  input: unknown;
  /** The calculation result; null when `error` is set. */
  output: unknown;
  /** Why the input was invalid or the calculation failed; null on success. */
  error: string | null;
}

const round = (n: number, digits: number) => Number(n.toFixed(digits));

function roundYield(result: YieldResult) {
  return {
    yieldToMaturityPct: round(result.yieldToMaturityPct, 4),
    currentYieldPct: round(result.currentYieldPct, 4),
    accruedInterestPer100: round(result.accruedInterest, 6),
    dirtyPrice: round(result.dirtyPrice, 6),
    macaulayDurationYears: round(result.macaulayDurationYears, 4),
    modifiedDuration: round(result.modifiedDuration, 4),
    yearsToMaturity: round(result.yearsToMaturity, 4),
    remainingCoupons: result.remainingCoupons,
    nextCouponDate: result.nextCouponDate,
  };
}

function execute(name: ToolName, rawInput: unknown): unknown {
  switch (name) {
    case "calculateYield":
      return roundYield(yieldToMaturity(YieldInput.parse(rawInput)));
    case "calculateAccruedInterest": {
      const result = accruedInterest(AccruedInterestInput.parse(rawInput));
      return {
        ...result,
        accruedInterest: round(result.accruedInterest, 2),
        couponPerPeriod: round(result.couponPerPeriod, 2),
      };
    }
    case "compareBonds": {
      const { settlementDate, bonds } = CompareBondsInput.parse(rawInput);
      const rows = bonds.map(({ name, ...bond }) => ({ name, ...roundYield(yieldToMaturity({ ...bond, settlementDate })) }));
      rows.sort((a, b) => b.yieldToMaturityPct - a.yieldToMaturityPct);
      return { rankedByYield: rows.map((r) => r.name), bonds: rows };
    }
  }
}

function isToolName(name: string): name is ToolName {
  return Object.hasOwn(definitions, name);
}

/** Runs one tool call. Never throws for bad input: errors are returned for Claude to read. */
export function runTool(name: string, input: unknown): ToolRun {
  if (!isToolName(name)) return { tool: name, input, output: null, error: `unknown tool "${name}"` };
  try {
    return { tool: name, input, output: execute(name, input), error: null };
  } catch (err) {
    if (err instanceof z.ZodError) return { tool: name, input, output: null, error: `invalid input: ${z.prettifyError(err)}` };
    if (err instanceof BondMathError) return { tool: name, input, output: null, error: err.message };
    throw err;
  }
}
