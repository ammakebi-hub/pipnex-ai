const MAJOR_FX = /(?:EUR\s*\/?\s*USD|GBP\s*\/?\s*USD|USD\s*\/?\s*JPY|AUD\s*\/?\s*USD|USD\s*\/?\s*CHF|USD\s*\/?\s*CAD|NZD\s*\/?\s*USD|EUR\s*\/?\s*GBP|GBP\s*\/?\s*JPY)/i;

export function normalizeDerivMarkets(activeSymbols) {
  if (!Array.isArray(activeSymbols)) return [];
  const found = new Map();
  for (const item of activeSymbols) {
    if (!item || typeof item !== "object") continue;
    const symbol = item.underlying_symbol || item.symbol;
    if (typeof symbol !== "string" || !symbol.trim()) continue;
    const name = item.underlying_symbol_name || item.display_name || item.symbol_name || symbol;
    const market = String(item.market || "").toLowerCase();
    const submarket = String(item.submarket || "").toLowerCase();
    const category = market + " " + submarket;
    // Include all Deriv commodity instruments, not only gold.
    const isSupported = category.includes("synthetic") ||
      category.includes("forex") ||
      category.includes("commodit");
    if (!isSupported) continue;
    if (!found.has(symbol)) found.set(symbol, [symbol, String(name), category]);
  }
  return [...found.values()].map(([symbol, name]) => [symbol, name]);
}

export function defaultDerivMarkets(markets) {
  if (!Array.isArray(markets)) return [];
  const selected = markets.filter(([symbol, name]) =>
    /^R_(10|25|50|75|100)$/.test(symbol) ||
    /^1HZ(10|25|50|75|100)V$/.test(symbol) ||
    MAJOR_FX.test(String(name)) ||
    (/gold/i.test(String(name)) || /XAUUSD/i.test(String(symbol)))
  ).map(([symbol]) => symbol);
  return selected.length ? selected : markets.slice(0, 18).map(([symbol]) => symbol);
}
