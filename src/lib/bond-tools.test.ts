import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BOND_TOOLS, runTool } from "./bond-tools.js";

describe("BOND_TOOLS", () => {
  it("exposes object schemas without a $schema key", () => {
    assert.deepEqual(
      BOND_TOOLS.map((t) => t.name),
      ["calculateYield", "calculateAccruedInterest", "compareBonds"],
    );
    for (const tool of BOND_TOOLS) {
      assert.equal(tool.input_schema.type, "object");
      assert.ok(!("$schema" in tool.input_schema));
      assert.ok(Array.isArray(tool.input_schema.required) && tool.input_schema.required.length > 0);
    }
  });

  it("leaves issueDate optional", () => {
    const accrued = BOND_TOOLS.find((t) => t.name === "calculateAccruedInterest")!;
    assert.ok(!accrued.input_schema.required!.includes("issueDate"));
  });
});

describe("runTool", () => {
  const seriB = {
    couponRatePct: 11,
    cleanPrice: 100,
    settlementDate: "2022-05-20",
    maturityDate: "2024-05-20",
    frequency: 4,
    dayCount: "30/360",
  };

  it("returns rounded results for valid input", () => {
    const run = runTool("calculateYield", seriB);
    assert.equal(run.error, null);
    assert.equal((run.output as { yieldToMaturityPct: number }).yieldToMaturityPct, 11);
  });

  it("returns validation errors instead of throwing", () => {
    const run = runTool("calculateYield", { ...seriB, frequency: 3 });
    assert.equal(run.output, null);
    assert.match(run.error!, /invalid input/);
    assert.match(runTool("calculateYield", { ...seriB, extra: 1 }).error!, /invalid input/);
    assert.match(runTool("calculateYield", { ...seriB, settlementDate: "2023-02-29" }).error!, /invalid date/);
  });

  it("returns calculation errors instead of throwing", () => {
    const run = runTool("calculateYield", { ...seriB, settlementDate: "2025-01-01" });
    assert.match(run.error!, /before the maturity date/);
  });

  it("rejects unknown tools", () => {
    assert.match(runTool("toString", {}).error!, /unknown tool/);
  });

  it("ranks compared bonds by yield", () => {
    const { settlementDate, ...bond } = seriB;
    const run = runTool("compareBonds", {
      settlementDate,
      bonds: [
        { name: "Seri A", ...bond, couponRatePct: 10.5, maturityDate: "2023-05-20" },
        { name: "Seri B", ...bond },
      ],
    });
    assert.equal(run.error, null);
    assert.deepEqual((run.output as { rankedByYield: string[] }).rankedByYield, ["Seri B", "Seri A"]);
  });
});
