import { directionalBias } from "./apa.js";

const FRAMES = [
  { tf: 1440, seconds: 86400, label: "D1" },
  { tf: 240, seconds: 14400, label: "H4" },
  { tf: 60, seconds: 3600, label: "H1" },
  { tf: 15, seconds: 900, label: "M15" },
  { tf: 5, seconds: 300, label: "M5" }
];

function completedAt(candles, epoch, seconds) {
  let low = 0, high = candles.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (candles[mid].epoch + seconds <= epoch) low = mid + 1;
    else high = mid;
  }
  return candles.slice(0, low);
}

function validDirection(result, direction) {
  return result && result.status === "SETUP FOUND" && result.direction === direction;
}

function selectBacktestPoi(h4Bars, h1Bars, direction, price) {
  const zones = [];
  for (const frame of [{ bars: h4Bars, label: "H4", weight: 3 }, { bars: h1Bars, label: "H1", weight: 2 }]) {
    const bars = frame.bars;
    for (let i = Math.max(2, bars.length - 35); i < bars.length - 2; i++) {
      const bar = bars[i], next = bars[i + 1], after = bars[i + 2];
      if (direction === "BUY") {
        if (bar.close < bar.open && next.close > next.open && after.close > after.open && after.close > bar.high)
          zones.push({ low: bar.low, high: bar.high, epoch: bar.epoch, type: "OB", weight: 2, tf: frame.label, tfWeight: frame.weight });
        if (after.low > bar.high)
          zones.push({ low: bar.high, high: after.low, epoch: after.epoch, type: "FVG", weight: 1, tf: frame.label, tfWeight: frame.weight });
      } else {
        if (bar.close > bar.open && next.close < next.open && after.close < after.open && after.close < bar.low)
          zones.push({ low: bar.low, high: bar.high, epoch: bar.epoch, type: "OB", weight: 2, tf: frame.label, tfWeight: frame.weight });
        if (after.high < bar.low)
          zones.push({ low: after.high, high: bar.low, epoch: after.epoch, type: "FVG", weight: 1, tf: frame.label, tfWeight: frame.weight });
      }
    }
  }
  return zones.map(zone => {
    const distance = price < zone.low ? zone.low - price : price > zone.high ? price - zone.high : 0;
    const width = Math.max(zone.high - zone.low, Number.EPSILON);
    return { ...zone, distance, score: zone.tfWeight + zone.weight + 3 / (1 + distance / Math.max(Math.abs(price) * 0.0005, width)) };
  }).filter(zone => zone.distance <= Math.max(Math.abs(price) * 0.002, 1e-10))
    .sort((a, b) => b.score - a.score || a.distance - b.distance)[0] || null;
}

function findPostPoiMss(m5Bars, direction, poi) {
  if (!poi || m5Bars.length < 12) return null;
  const firstAfterPoi = m5Bars.findIndex(bar => bar.epoch > poi.epoch);
  if (firstAfterPoi < 8) return null;
  const last = m5Bars.length - 1;
  for (let i = last; i >= Math.max(firstAfterPoi + 1, last - 2); i--) {
    const candle = m5Bars[i], prior = m5Bars.slice(i - 10, i);
    if (prior.length < 8) continue;
    const structure = prior.slice(0, -2);
    const swingHigh = Math.max(...structure.map(bar => bar.high));
    const swingLow = Math.min(...structure.map(bar => bar.low));
    const body = Math.abs(candle.close - candle.open);
    const range = Math.max(candle.high - candle.low, Number.EPSILON);
    const averageRange = prior.reduce((sum, bar) => sum + Math.max(0, bar.high - bar.low), 0) / prior.length;
    const displacement = body / range >= 0.5 && range >= averageRange * 1.05;
    const breaks = direction === "BUY"
      ? candle.close > swingHigh && candle.close > candle.open
      : candle.close < swingLow && candle.close < candle.open;
    const retested = m5Bars.slice(firstAfterPoi, i + 1).some(bar => bar.low <= poi.high && bar.high >= poi.low);
    if (breaks && displacement && retested) return {
      index: i, epoch: candle.epoch,
      invalidation: direction === "BUY" ? candle.low : candle.high
    };
  }
  return null;
}

export function runWalkForwardBacktest({ histories, detector, signalEvaluator, modelId, strategyMode = "SMC", symbol, name, rewardRisk = 2.5 }) {
  const d1 = histories[1440] || [], h4 = histories[240] || [], h1 = histories[60] || [];
  const m15 = histories[15] || [], m5 = histories[5] || [];
  const minimums = [[1440,d1,30],[240,h4,35],[60,h1,40],[15,m15,40],[5,m5,60]];
  const missing = minimums.filter(([,bars,min]) => bars.length < min);
  if (missing.length) return { error: "Not enough historical candles: " + missing.map(([tf,bars,min]) => FRAMES.find(f=>f.tf===tf).label + " has " + bars.length + "/" + min).join(", ") + "." };

  const trades = [];
  let activeUntil = -1;
  let lastSignalEpoch = -1;
  for (let i = 60; i < m5.length - 2; i++) {
    const signalBar = m5[i];
    if (i <= activeUntil || signalBar.epoch <= lastSignalEpoch) continue;
    // Evaluate only after this M5 candle has closed. Its OHLC values are
    // not available at its opening timestamp; using them earlier creates look-ahead bias.
    const signalCloseEpoch = signalBar.epoch + 300;
    const d1Bars = completedAt(d1, signalCloseEpoch, 86400);
    const h4Bars = completedAt(h4, signalCloseEpoch, 14400);
    const h1Bars = completedAt(h1, signalCloseEpoch, 3600);
    const m15Bars = completedAt(m15, signalCloseEpoch, 900);
    const m5Bars = m5.slice(0, i + 1);
    const bias = directionalBias(d1Bars);
    if (!bias || directionalBias(h4Bars) !== bias) continue;
    const price = Number(m5Bars.at(-1)?.close);
    const strategyConfirmed = signalEvaluator
      ? signalEvaluator({ d1Bars, h4Bars, h1Bars, m15Bars, m5Bars, bias, price, signalCloseEpoch })
      : validDirection(detector?.(h1Bars), bias) && validDirection(detector?.(m15Bars), bias);
    if (!strategyConfirmed) continue;
    const poi = selectBacktestPoi(h4Bars, h1Bars, bias, price);
    if (!poi) continue;
    const mss = findPostPoiMss(m5Bars, bias, poi);
    if (!mss || mss.index !== i) continue;

    const entryBar = m5[i + 1];
    const entry = Number(entryBar.open);
    const stop = Number(mss.invalidation);
    if (!Number.isFinite(entry) || !Number.isFinite(stop)) continue;
    const risk = Math.abs(entry - stop);
    if (!risk || (bias === "BUY" && stop >= entry) || (bias === "SELL" && stop <= entry)) continue;
    const target = bias === "BUY" ? entry + risk * rewardRisk : entry - risk * rewardRisk;
    let exit = null, outcome = "OPEN", exitIndex = i + 1;
    for (let j = i + 1; j < m5.length; j++) {
      const bar = m5[j];
      const hitStop = bias === "BUY" ? bar.low <= stop : bar.high >= stop;
      const hitTarget = bias === "BUY" ? bar.high >= target : bar.low <= target;
      // Conservative fill rule: if both levels occur in one OHLC candle, count the stop first.
      if (hitStop) { exit = stop; outcome = "LOSS"; exitIndex = j; break; }
      if (hitTarget) { exit = target; outcome = "WIN"; exitIndex = j; break; }
    }
    if (exit === null) {
      const last = m5.at(-1);
      exit = last.close;
      outcome = "OPEN";
      exitIndex = m5.length - 1;
    }
    const pnlR = bias === "BUY" ? (exit - entry) / risk : (entry - exit) / risk;
    trades.push({
      id: trades.length + 1, symbol, name, direction: bias,
      signalTime: new Date(signalCloseEpoch * 1000).toISOString(),
      poiTimeframe: poi.tf, poiType: poi.type, mssTime: new Date(mss.epoch * 1000).toISOString(),
      entryTime: new Date(entryBar.epoch * 1000).toISOString(),
      exitTime: new Date(m5[exitIndex].epoch * 1000).toISOString(),
      entry, stopLoss: stop, takeProfit: target, exit,
      outcome, pnlR: Number(pnlR.toFixed(2)), modelId
    });
    lastSignalEpoch = signalCloseEpoch;
    activeUntil = exitIndex;
    i = Math.max(i, exitIndex - 1);
  }

  const closed = trades.filter(t => t.outcome !== "OPEN");
  const wins = closed.filter(t => t.pnlR > 0).length;
  const losses = closed.length - wins;
  const netR = closed.reduce((sum,t)=>sum+t.pnlR,0);
  let equity = 0, peak = 0, maxDrawdown = 0;
  for (const trade of closed) {
    equity += trade.pnlR;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, peak - equity);
  }
  return {
    symbol, name, modelId, strategyMode, rewardRisk,
    candles: m5.length,
    periodStart: new Date(m5[0].epoch * 1000).toISOString(),
    periodEnd: new Date(m5.at(-1).epoch * 1000).toISOString(),
    totalTrades: trades.length, wins, losses,
    openTrades: trades.length - closed.length,
    winRate: closed.length ? Number((wins / closed.length * 100).toFixed(1)) : 0,
    netR: Number(netR.toFixed(2)),
    profitFactor: losses ? Number((closed.filter(t=>t.pnlR>0).reduce((s,t)=>s+t.pnlR,0) / Math.abs(closed.filter(t=>t.pnlR<0).reduce((s,t)=>s+t.pnlR,0))).toFixed(2)) : wins ? "∞" : 0,
    maxDrawdownR: Number(maxDrawdown.toFixed(2)),
    trades: trades.slice().reverse()
  };
}

export const BACKTEST_FRAMES = FRAMES;
