const WAIT = (model, reason) => ({ model, status: "WAIT", direction: "WAIT", reason });

function range(c, from, to) {
  const bars = c.slice(from, to);
  return {
    high: Math.max(...bars.map(x => x.high)),
    low: Math.min(...bars.map(x => x.low))
  };
}

function bullishFvgs(c) {
  const out = [];
  for (let i = 2; i < c.length; i++) {
    if (c[i].low > c[i - 2].high) out.push({ i, low: c[i - 2].high, high: c[i].low, direction: "BUY" });
  }
  return out;
}
function bearishFvgs(c) {
  const out = [];
  for (let i = 2; i < c.length; i++) {
    if (c[i].high < c[i - 2].low) out.push({ i, low: c[i].high, high: c[i - 2].low, direction: "SELL" });
  }
  return out;
}
function findSweepAndMss(c) {
  if (c.length < 35) return null;
  const start = Math.max(22, c.length - 12);
  for (let i = c.length - 1; i >= start; i--) {
    const prior = c.slice(Math.max(0, i - 20), i);
    if (prior.length < 15) continue;
    const hi = Math.max(...prior.map(x => x.high));
    const lo = Math.min(...prior.map(x => x.low));
    const bar = c[i];
    if (bar.low < lo && bar.close > lo && bar.close > bar.open) {
      const structureHigh = Math.max(...c.slice(Math.max(0, i - 12), i).map(x => x.high));
      const mss = c.slice(i + 1).findIndex(x => x.close > structureHigh);
      if (mss >= 0) return { direction: "BUY", sweepIndex: i, mssIndex: i + 1 + mss, sweepExtreme: bar.low, brokenLevel: structureHigh };
    }
    if (bar.high > hi && bar.close < hi && bar.close < bar.open) {
      const structureLow = Math.min(...c.slice(Math.max(0, i - 12), i).map(x => x.low));
      const mss = c.slice(i + 1).findIndex(x => x.close < structureLow);
      if (mss >= 0) return { direction: "SELL", sweepIndex: i, mssIndex: i + 1 + mss, sweepExtreme: bar.high, brokenLevel: structureLow };
    }
  }
  return null;
}
function qml(c) {
  if (c.length < 30) return WAIT("QML reversal", "Need at least 30 completed candles to assess the reversal structure.");
  const window = c.slice(-24);
  const last = c.at(-1);
  const mid = Math.floor(window.length / 2);
  const first = window.slice(0, mid), second = window.slice(mid, -1);
  const firstHigh = Math.max(...first.map(x => x.high));
  const firstLow = Math.min(...first.map(x => x.low));
  const secondHigh = Math.max(...second.map(x => x.high));
  const secondLow = Math.min(...second.map(x => x.low));
  if (secondHigh > firstHigh && last.close < secondLow && last.close < last.open) {
    const retest = c.slice(-5, -1).some(x => x.high >= secondLow && x.close < secondLow);
    return { model: "QML reversal", status: retest ? "SETUP FOUND" : "WAIT", direction: "SELL", reason: "Possible bearish QML: a higher high formed, then price broke below the intervening support. The video describes a trend change, break and retest; this automated swing approximation is provisional.", trigger: retest ? "Bearish retest of the broken support has appeared; confirm the next candle before entry." : "Wait for a retest of the broken support from below.", invalidation: secondHigh };
  }
  if (secondLow < firstLow && last.close > secondHigh && last.close > last.open) {
    const retest = c.slice(-5, -1).some(x => x.low <= secondHigh && x.close > secondHigh);
    return { model: "QML reversal", status: retest ? "SETUP FOUND" : "WAIT", direction: "BUY", reason: "Possible bullish QML: a lower low formed, then price broke above the intervening resistance. The video describes a trend change, break and retest; this automated swing approximation is provisional.", trigger: retest ? "Bullish retest of the broken resistance has appeared; confirm the next candle before entry." : "Wait for a retest of the broken resistance from above.", invalidation: secondLow };
  }
  return WAIT("QML reversal", "No completed lower-low/higher-high reversal followed by a structure break was detected.");
}
export function advancedSmcSignal(id, candles) {
  const modelNames = {
    sweep_mss_fvg: "Liquidity Sweep + MSS + FVG",
    sweep_bpr: "Liquidity Sweep + BPR",
    smt_mss_ifvg: "SMT + MSS + IFVG",
    smt_mss_bb: "SMT + MSS + Breaker Block",
    sweep_mss_bb_fvg: "Liquidity Sweep + MSS + Breaker Block + FVG"
  };
  const model = modelNames[id] || "Advanced SMC";
  if (!Array.isArray(candles) || candles.length < 35) return WAIT(model, "Need at least 35 completed candles.");
  if (id === "qml") return qml(candles);
  if (id === "smt_mss_ifvg" || id === "smt_mss_bb") {
    return WAIT(model, "SMT cannot be confirmed from this chart alone. A paired comparison market and synchronized candle history are required; no SMT signal is being fabricated.");
  }
  const sequence = findSweepAndMss(candles);
  if (!sequence) return WAIT(model, "No completed liquidity sweep followed by a market-structure shift was found.");
  const { direction, sweepIndex, mssIndex, sweepExtreme, brokenLevel } = sequence;
  const afterMss = candles.slice(mssIndex);
  const offset = mssIndex;
  const bullish = bullishFvgs(candles).filter(x => x.i >= mssIndex);
  const bearish = bearishFvgs(candles).filter(x => x.i >= mssIndex);
  const gaps = direction === "BUY" ? bullish : bearish;
  if (id === "sweep_mss_fvg" || id === "sweep_mss_bb_fvg") {
    const gap = gaps.at(-1);
    if (!gap) return WAIT(model, "Sweep and MSS detected, but no post-shift fair value gap is present yet.");
    const latest = candles.at(-1);
    const touched = latest.low <= gap.high && latest.high >= gap.low;
    if (!touched) return { model, status: "WAIT", direction, reason: "Liquidity sweep, MSS and FVG were detected. Price has not returned to the FVG yet.", trigger: "Wait for a retest and directional rejection.", invalidation: sweepExtreme, zone: [gap.low, gap.high] };
    if (id === "sweep_mss_bb_fvg") {
      const origin = candles.slice(Math.max(sweepIndex, mssIndex - 6), mssIndex).reverse().find(x => direction === "BUY" ? x.close < x.open : x.close > x.open);
      if (!origin) return WAIT(model, "Sweep, MSS and FVG are present, but no opposing candle suitable for a breaker-block check was found before the shift.");
      const breakerHeld = direction === "BUY" ? latest.close > origin.high : latest.close < origin.low;
      if (!breakerHeld) return { model, status: "WAIT", direction, reason: "The FVG retest is present, but breaker-block confirmation has not held.", trigger: "Wait for price to close through the breaker zone in the setup direction.", invalidation: sweepExtreme, zone: [gap.low, gap.high] };
    }
    return { model, status: "SETUP FOUND", direction, reason: "A liquidity sweep was followed by a structure shift and a post-shift FVG retest. This is a rule-based candidate, not a guarantee.", trigger: "Wait for a completed directional confirmation candle and verify the higher-timeframe context.", invalidation: sweepExtreme, zone: [gap.low, gap.high], entryCandle: latest };
  }
  if (id === "sweep_bpr") {
    const bulls = bullishFvgs(candles).filter(x => x.i > sweepIndex);
    const bears = bearishFvgs(candles).filter(x => x.i > sweepIndex);
    let overlap = null;
    for (const b of bulls) for (const s of bears) {
      const low = Math.max(b.low, s.low), high = Math.min(b.high, s.high);
      if (low < high) overlap = { low, high, i: Math.max(b.i, s.i) };
    }
    if (!overlap) return WAIT(model, "Liquidity sweep detected, but no overlapping bullish and bearish FVGs (BPR) were found afterward.");
    const latest = candles.at(-1);
    const touched = latest.low <= overlap.high && latest.high >= overlap.low;
    return { model, status: touched ? "SETUP FOUND" : "WAIT", direction, reason: "Liquidity sweep and overlapping bullish/bearish fair value gaps formed a BPR.", trigger: "Wait for price to revisit the BPR and reject in the sweep direction.", invalidation: sweepExtreme, zone: [overlap.low, overlap.high], entryCandle: latest };
  }
  return WAIT(model, "This advanced model is not available.");
}
