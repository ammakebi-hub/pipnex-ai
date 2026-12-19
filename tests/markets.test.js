import test from "node:test";
import assert from "node:assert/strict";
import { normalizeDerivMarkets, defaultDerivMarkets } from "../src/lib/markets.js";

test("normalizes current Deriv active_symbols fields", () => {
  const markets = normalizeDerivMarkets([
    { underlying_symbol: "R_100", underlying_symbol_name: "Volatility 100 Index", market: "synthetic_index" },
    { underlying_symbol: "frxEURUSD", underlying_symbol_name: "EUR/USD", market: "forex" },
    { underlying_symbol: "XAUUSD", underlying_symbol_name: "Gold/USD", market: "commodities" },
    { underlying_symbol: "AAPL", underlying_symbol_name: "Apple", market: "stock" }
  ]);
  assert.deepEqual(markets, [
    ["R_100", "Volatility 100 Index"],
    ["frxEURUSD", "EUR/USD"],
    ["XAUUSD", "Gold/USD"]
  ]);
});

test("supports legacy Deriv symbol and display_name fields", () => {
  assert.deepEqual(normalizeDerivMarkets([
    { symbol: "R_50", display_name: "Volatility 50 Index", market: "synthetic_index" },
    { symbol: "frxGBPUSD", display_name: "GBP/USD", market: "forex" }
  ]), [
    ["R_50", "Volatility 50 Index"],
    ["frxGBPUSD", "GBP/USD"]
  ]);
});

test("deduplicates symbols and ignores malformed entries", () => {
  assert.deepEqual(normalizeDerivMarkets([
    null,
    {},
    { underlying_symbol: "R_25", underlying_symbol_name: "Volatility 25", market: "synthetic_index" },
    { underlying_symbol: "R_25", underlying_symbol_name: "Duplicate", market: "synthetic_index" }
  ]), [["R_25", "Volatility 25"]]);
});

test("selects core synthetic indices, major FX and gold by default", () => {
  const markets = [
    ["R_100", "Volatility 100 Index"],
    ["frxEURUSD", "EUR/USD"],
    ["frxGBPJPY", "GBP/JPY"],
    ["frxAUDNZD", "AUD/NZD"],
    ["XAUUSD", "Gold/USD"]
  ];
  assert.deepEqual(defaultDerivMarkets(markets), ["R_100", "frxEURUSD", "frxGBPJPY", "XAUUSD"]);
});

test("falls back to a bounded selection when no preferred market exists", () => {
  const markets = Array.from({ length: 25 }, (_, i) => ["FX" + i, "Minor pair " + i]);
  assert.deepEqual(defaultDerivMarkets(markets), markets.slice(0, 18).map(([symbol]) => symbol));
});

test("fails closed for missing or malformed market lists", () => {
  assert.deepEqual(normalizeDerivMarkets(null), []);
  assert.deepEqual(defaultDerivMarkets(null), []);
});
