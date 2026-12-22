import test from "node:test";
import assert from "node:assert/strict";
import { APA_MODULES, apaPivots, apaShift, apaZoneTouched, apaLE, apaFlip, apaModuleSignal, aggregateCandles, directionalBias } from "../src/lib/apa.js";

const flat = (n = 50) => Array.from({ length: n }, (_, i) => ({
  epoch: i * 60, open: 100, high: 101, low: 99, close: 100
}));

test("all five APA modules fail closed when required timeframe data is absent", () => {
  assert.equal(APA_MODULES.length, 5);
  for (const module of APA_MODULES) assert.equal(apaModuleSignal(module.id, {}), null, module.id);
});

test("pivot detection ignores incomplete edge candles and identifies confirmed swing points", () => {
  const candles = flat(9);
  candles[4] = { epoch: 4, open: 100, high: 110, low: 98, close: 105 };
  const pivots = apaPivots(candles);
  assert.ok(pivots.highs.some(point => point.i === 4 && point.p === 110));
  assert.equal(pivots.highs.some(point => point.i === 0 || point.i === 8), false);
});

test("shift detector requires a completed bullish close through a confirmed swing high", () => {
  const candles = flat(16);
  candles[6] = { epoch: 6, open: 100, high: 110, low: 98, close: 105 };
  candles[15] = { epoch: 15, open: 106, high: 113, low: 105, close: 112 };
  const result = apaShift(candles);
  assert.ok(result);
  assert.equal(result.direction, "BUY");
  candles[15] = { epoch: 15, open: 106, high: 113, low: 105, close: 109 };
  assert.equal(apaShift(candles), null);
});

test("zone retest requires an actual candle range overlap", () => {
  const candles = flat(10);
  assert.equal(apaZoneTouched(candles, [105, 108]), false);
  candles[9] = { epoch: 9, open: 100, high: 106, low: 99, close: 104 };
  assert.equal(apaZoneTouched(candles, [105, 108]), true);
});

test("liquidity engineering rejects insufficient history and requires sweep/reclaim structure", () => {
  assert.equal(apaLE(flat(19)), null);
  assert.equal(apaLE(flat(30)), null);
});

test("flip detector rejects flat, unbroken structure", () => {
  assert.equal(apaFlip(flat(50), false), null);
  assert.equal(apaFlip(flat(50), true), null);
});

test("each module remains independently callable without a shared SMC gate", () => {
  const missing = { constant: [], context: [], mid: [], entry: [], final: [], fta: [], higher: [] };
  for (const module of APA_MODULES) {
    assert.equal(apaModuleSignal(module.id, missing), null, module.id);
  }
});


test("scanner timeframe helpers are exported and usable", () => {
  const rising = Array.from({ length: 12 }, (_, i) => ({
    epoch: i * 86400, open: 100 + i, high: 102 + i, low: 99 + i, close: 101 + i
  }));
  assert.equal(directionalBias(rising), "BUY");
  const weekly = aggregateCandles(rising, 10080);
  assert.ok(weekly.length > 0);
  assert.ok(weekly.every(candle => Number.isFinite(candle.open) && Number.isFinite(candle.close)));
  const monthly = aggregateCandles(rising, 43200);
  assert.ok(monthly.length > 0);
});
