import test from "node:test";
import assert from "node:assert/strict";
import { suppressConflictingDirections } from "../src/lib/signal-selection.js";

test("keeps one-direction signals and suppresses opposite directions for the same pair", () => {
  const candidates = [
    { symbol: "EURUSD", direction: "BUY", strengthScore: 90 },
    { symbol: "EURUSD", direction: "SELL", strengthScore: 70 },
    { symbol: "XAUUSD", direction: "SELL", strengthScore: 60 },
    { symbol: "GBPUSD", direction: "BUY", strengthScore: 80 }
  ];
  assert.deepEqual(
    suppressConflictingDirections(candidates).map(item => item.symbol),
    ["XAUUSD", "GBPUSD"]
  );
});

test("does not suppress separate markets or duplicate same-direction candidates", () => {
  const candidates = [
    { symbol: "EURUSD", direction: "BUY" },
    { symbol: "EURUSD", direction: "BUY" },
    { symbol: "XAUUSD", direction: "SELL" }
  ];
  assert.equal(suppressConflictingDirections(candidates).length, 3);
});

test("ignores WAIT and malformed directions when detecting conflicts", () => {
  const candidates = [
    { symbol: "EURUSD", direction: "BUY" },
    { symbol: "EURUSD", direction: "WAIT" },
    { symbol: "XAUUSD", direction: "HOLD" }
  ];
  assert.equal(suppressConflictingDirections(candidates).length, 3);
});
