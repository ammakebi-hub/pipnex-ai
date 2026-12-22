import test from "node:test";
import assert from "node:assert/strict";
import { runWalkForwardBacktest } from "../src/lib/backtest.js";

function rising(count, seconds) {
  const lastOpen = Math.floor(20_000_000 / seconds) * seconds - seconds;
  return Array.from({ length: count }, (_, i) => ({
    epoch: lastOpen - (count - 1 - i) * seconds,
    open: 100 + i * 0.1,
    high: 101 + i * 0.1,
    low: 99 + i * 0.1,
    close: 100.5 + i * 0.1
  }));
}

test("strategy-specific evaluator is called on walk-forward snapshots and mode is retained", () => {
  const histories = {
    1440: rising(40, 86400),
    240: rising(50, 14400),
    60: rising(80, 3600),
    15: rising(100, 900),
    5: rising(80, 300)
  };
  let evaluations = 0;
  const result = runWalkForwardBacktest({
    histories,
    strategyMode: "APA",
    modelId: "apa-shift",
    signalEvaluator: () => { evaluations += 1; return false; },
    symbol: "R_10",
    name: "Volatility 10"
  });
  assert.equal(result.error, undefined);
  assert.equal(result.strategyMode, "APA");
  assert.equal(result.modelId, "apa-shift");
  assert.ok(evaluations > 0);
  assert.equal(result.totalTrades, 0);
});
