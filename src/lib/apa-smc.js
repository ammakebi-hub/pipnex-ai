// Operational SMC confirmation used as an additional gate for APA candidates.
// This is an automation convention, not a claim about the original APA author's rules.

function findMostRecentSweep(candles, start, lastIndex, direction) {
  for (let i = lastIndex - 2; i >= start; i -= 1) {
    const window = candles.slice(Math.max(0, i - 20), i);
    if (window.length < 12) continue;
    const candle = candles[i];
    if (direction === "BUY") {
      const priorLow = Math.min(...window.map(x => x.low));
      if (candle.low < priorLow && candle.close > priorLow && candle.close > candle.open) return i;
    } else {
      const priorHigh = Math.max(...window.map(x => x.high));
      if (candle.high > priorHigh && candle.close < priorHigh && candle.close < candle.open) return i;
    }
  }
  return -1;
}

export function confirmApaWithSmc(candles, direction) {
  if (!Array.isArray(candles) || candles.length < 25) return null;
  if (direction !== "BUY" && direction !== "SELL") return null;
  if (candles.some(c => !c || ![c.open, c.high, c.low, c.close].every(Number.isFinite))) return null;

  const lastIndex = candles.length - 1;
  const last = candles[lastIndex];
  const start = Math.max(2, lastIndex - 12);
  const prior = candles.slice(Math.max(0, lastIndex - 32), lastIndex - 1);
  if (prior.length < 20) return null;

  const sweepIndex = findMostRecentSweep(candles, start, lastIndex, direction);
  if (sweepIndex < 0 || lastIndex - sweepIndex < 2) return null;

  const structure = candles.slice(0, Math.max(0, sweepIndex - 1));
  if (structure.length < 10) return null;
  const range = Math.max(last.high - last.low, Number.EPSILON);
  const bodyRatio = Math.abs(last.close - last.open) / range;
  if (bodyRatio < 0.5) return null;

  if (direction === "BUY") {
    const breakLevel = Math.max(...structure.map(x => x.high));
    if (!(last.close > last.open && last.close > breakLevel)) return null;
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

  const breakLevel = Math.min(...structure.map(x => x.low));
  if (!(last.close < last.open && last.close < breakLevel)) return null;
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
