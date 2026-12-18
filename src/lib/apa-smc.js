// Operational SMC confirmation used as an additional gate for APA candidates.
// This is an automation convention, not a claim about the original APA author's rules.
export function confirmApaWithSmc(candles, direction) {
  if (!Array.isArray(candles) || candles.length < 25) return null;
  const lastIndex = candles.length - 1;
  const last = candles[lastIndex];
  const start = Math.max(2, lastIndex - 12);
  const prior = candles.slice(Math.max(0, lastIndex - 32), lastIndex - 1);
  if (prior.length < 20) return null;

  if (direction === "BUY") {
    const sweepIndex = candles.findIndex((c, i) => {
      if (i < start || i >= lastIndex - 1) return false;
      const window = candles.slice(Math.max(0, i - 20), i);
      if (window.length < 12) return false;
      const low = Math.min(...window.map(x => x.low));
      return c.low < low && c.close > low && c.close > c.open;
    });
    if (sweepIndex < 0 || lastIndex - sweepIndex < 2) return null;
    const structure = candles.slice(0, Math.max(0, sweepIndex - 1));
    if (structure.length < 10) return null;
    const breakLevel = Math.max(...structure.map(x => x.high));
    const range = Math.max(last.high - last.low, Number.EPSILON);
    const bodyRatio = Math.abs(last.close - last.open) / range;
    if (!(last.close > last.open && last.close > breakLevel && bodyRatio >= 0.5)) return null;
    const gapStart = candles[sweepIndex].high;
    const gapEnd = last.low;
    if (!(gapEnd > gapStart)) return null;
    return {
      label: "SMC liquidity sweep → bullish displacement/MSS → bullish FVG",
      zone: [gapStart, gapEnd],
      extreme: Math.min(...candles.slice(sweepIndex, lastIndex + 1).map(x => x.low)),
      sweepIndex,
      mssIndex: lastIndex
    };
  }

  if (direction === "SELL") {
    const sweepIndex = candles.findIndex((c, i) => {
      if (i < start || i >= lastIndex - 1) return false;
      const window = candles.slice(Math.max(0, i - 20), i);
      if (window.length < 12) return false;
      const high = Math.max(...window.map(x => x.high));
      return c.high > high && c.close < high && c.close < c.open;
    });
    if (sweepIndex < 0 || lastIndex - sweepIndex < 2) return null;
    const structure = candles.slice(0, Math.max(0, sweepIndex - 1));
    if (structure.length < 10) return null;
    const breakLevel = Math.min(...structure.map(x => x.low));
    const range = Math.max(last.high - last.low, Number.EPSILON);
    const bodyRatio = Math.abs(last.close - last.open) / range;
    if (!(last.close < last.open && last.close < breakLevel && bodyRatio >= 0.5)) return null;
    const gapStart = last.high;
    const gapEnd = candles[sweepIndex].low;
    if (!(gapStart < gapEnd)) return null;
    return {
      label: "SMC liquidity sweep → bearish displacement/MSS → bearish FVG",
      zone: [gapStart, gapEnd],
      extreme: Math.max(...candles.slice(sweepIndex, lastIndex + 1).map(x => x.high)),
      sweepIndex,
      mssIndex: lastIndex
    };
  }
  return null;
}
