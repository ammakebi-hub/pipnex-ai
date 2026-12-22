import React, { useEffect, useRef, useState } from "react";
import { createClient } from "@supabase/supabase-js";
import { Wifi, WifiOff, Search, RefreshCw, Upload, Radar, ShieldCheck } from "lucide-react";
import { normalizeDerivMarkets, defaultDerivMarkets } from "./lib/markets.js";
import { suppressConflictingDirections } from "./lib/signal-selection.js";

// Publishable key only. Never place a Supabase secret/service-role key in browser code.
const supabase = createClient("https://bqzrpsrnbtryjotzqshh.supabase.co", "sb_publishable_Tl4E7qicTMSbT2tdCcBBdw_0CnM754l");

const MARKETS = [
  ["R_10", "Volatility 10"], ["R_25", "Volatility 25"], ["R_50", "Volatility 50"],
  ["R_75", "Volatility 75"], ["R_100", "Volatility 100"], ["1HZ10V", "Volatility 10 (1s)"],
  ["1HZ25V", "Volatility 25 (1s)"], ["1HZ50V", "Volatility 50 (1s)"],
  ["1HZ75V", "Volatility 75 (1s)"], ["1HZ100V", "Volatility 100 (1s)"]
];

// Deriv's documented unauthenticated public market-data WebSocket.
const ENDPOINTS = [
  // Official unauthenticated Deriv public market-data WebSocket.
  "wss://api.derivws.com/trading/v1/options/ws/public"
];

const SMC_MODELS = [
  { id: "sweep_mss_fvg", label: "Sweep → MSS → FVG" },
  { id: "sweep_bpr", label: "Sweep → Balanced Price Range" },
  { id: "sweep_mss_bb_fvg", label: "Sweep → MSS → Breaker Block → FVG" },
  { id: "qml", label: "Quasimodo (QML) Reversal" }
];
const ICT_MODELS = [
  { id: "ict_raid_mss_fvg_ote", label: "ICT Liquidity Raid → MSS → FVG → OTE" }
];
const STRATEGY_MODELS = { SMC: SMC_MODELS, ICT: ICT_MODELS, APA: APA_MODULES };
const WAIT = (model, reason) => ({ model, status: "WAIT", direction: "WAIT", reason });

const TF_LABEL = { 43200: "MN1", 10080: "W1", 1440: "D1", 240: "H4", 60: "H1", 30: "M30", 15: "M15", 5: "M5", 3: "M3" };
import { APA_MODULES, apaModuleSignal, aggregateCandles, directionalBias } from "./lib/apa.js";
import { advancedSmcSignal } from "./lib/advanced-smc.js";
import { ictSignal } from "./lib/ict.js";
import { runWalkForwardBacktest } from "./lib/backtest.js";
import StrategyBuilder from "./components/StrategyBuilder.jsx";
import PositionSizeCalculator from "./components/PositionSizeCalculator.jsx";
import MarketHeatmap from "./components/MarketHeatmap.jsx";
import PropPass from "./components/PropPass.jsx";
import NewsIQ from "./components/NewsIQ.jsx";

function evaluateApaCycles(candleMap,symbol,name,selectedModel){
  const out=[], cycles=[
    {label:"APA Weekly Cycle",biasTf:10080,contextTf:240,midTf:30,entryTf:5,finalTf:3,ftaTf:1440,higherTf:1440,fta:[1440,60]},
    {label:"APA Monthly Cycle",biasTf:43200,contextTf:1440,midTf:60,entryTf:15,finalTf:3,ftaTf:10080,higherTf:10080,fta:[10080,240]}
  ];
  for(const cycle of cycles){
    const bias=directionalBias(candleMap[cycle.biasTf]);
    if(!bias||directionalBias(candleMap[cycle.contextTf])!==bias||directionalBias(candleMap[cycle.midTf])!==bias)continue;
    if(cycle.fta.some(tf=>{const b=directionalBias(candleMap[tf]);return b&&b!==bias;}))continue;
    const data={constant:candleMap[cycle.biasTf],context:candleMap[cycle.contextTf],mid:candleMap[cycle.midTf],entry:candleMap[cycle.entryTf],final:candleMap[cycle.finalTf],fta:candleMap[cycle.ftaTf],higher:candleMap[cycle.higherTf]};
    if(!data.entry||!data.final)continue;
    for(const module of APA_MODULES.filter(item=>!selectedModel||item.id===selectedModel)){
      const sig=apaModuleSignal(module.id,data);
      if(!sig||sig.direction!==bias||!Number.isFinite(sig.invalidation))continue;
      // APA modules retain their own module-specific confirmations.
      // SMC models are evaluated independently and must not silently gate every APA module.
      out.push({symbol,name,model:module.label,modelId:module.id,cycle:cycle.label,timeframeLabel:TF_LABEL[cycle.finalTf],timeframe:cycle.finalTf,direction:bias,status:"STRONG CANDIDATE",reason:sig.reason+" Cycle bias is aligned and no opposing FTA bias was detected. APA pattern geometry remains a provisional automated interpretation.",trigger:"This APA module passed its own automated confirmation path. Visually verify the original APA formation and wait for the entry trigger before execution.",price:data.final.at(-1).close,entryCandle:data.final.at(-1),invalidation:sig.invalidation,invalidationLabel:"STRUCTURAL INVALIDATION X",invalidationReason:"The setup is invalid if price breaches the marked APA formation boundary or its module-defined sweep extreme.",zone:sig.zone});
    }
  }
  return out;
}

function detectLiquiditySweep(c) {
  if (c.length < 25) return WAIT("Liquidity sweep", "Need at least 25 candles.");
  const last = c.at(-1), prior = c.slice(-21, -1);
  const high = Math.max(...prior.map(x => x.high)), low = Math.min(...prior.map(x => x.low));
  if (last.low < low && last.close > low && last.close > last.open)
    return { model: "Liquidity sweep", status: "SETUP FOUND", direction: "BUY", reason: "Latest candle swept the prior 20-candle low and closed back above it with a bullish body.", trigger: "Wait for bullish structure shift and retest.", invalidation: last.low };
  if (last.high > high && last.close < high && last.close < last.open)
    return { model: "Liquidity sweep", status: "SETUP FOUND", direction: "SELL", reason: "Latest candle swept the prior 20-candle high and closed back below it with a bearish body.", trigger: "Wait for bearish structure shift and retest.", invalidation: last.high };
  return WAIT("Liquidity sweep", "No completed sweep-and-reclaim of the prior 20-candle range.");
}


function detectTrendlineLiquidity(c) {
  if (c.length < 30) return WAIT("Trendline liquidity", "Need at least 30 candles to confirm swing points and liquidity context.");
  const end = c.length - 2; // pivot confirmation excludes the newest two bars
  const start = Math.max(2, end - 70);
  const lows = [], highs = [];
  for (let i = start; i <= end; i++) {
    const left = c.slice(i - 2, i), right = c.slice(i + 1, i + 3);
    if (left.length !== 2 || right.length !== 2) continue;
    if (left.every(x => c[i].low < x.low) && right.every(x => c[i].low <= x.low)) lows.push({ index: i, price: c[i].low });
    if (left.every(x => c[i].high > x.high) && right.every(x => c[i].high >= x.high)) highs.push({ index: i, price: c[i].high });
  }
  const last = c.at(-1), previous = c.at(-2);
  const avgRange = c.slice(-20).reduce((sum, x) => sum + Math.max(0, x.high - x.low), 0) / 20;
  const tolerance = Math.max(avgRange * 0.12, Math.abs(last.close) * 0.00008);
  const body = Math.abs(last.close - last.open);
  const candleRange = Math.max(last.high - last.low, Number.EPSILON);
  const displacement = body / candleRange >= 0.45;

  // A trendline is only considered after two confirmed pivots establish its slope.
  const supports = lows.filter(p => p.index < end - 1).slice(-8);
  const resistances = highs.filter(p => p.index < end - 1).slice(-8);

  for (let a = supports.length - 1; a >= 1; a--) {
    const p1 = supports[a - 1], p2 = supports[a];
    if (p2.price <= p1.price || p2.index <= p1.index) continue;
    const slope = (p2.price - p1.price) / (p2.index - p1.index);
    const lineNow = p2.price + slope * (c.length - 1 - p2.index);
    const linePrev = p2.price + slope * (c.length - 2 - p2.index);
    const internal = lows.filter(p => p.index > p2.index && p.index < c.length - 2);
    const inducement = internal.at(-1);
    const inducementSwept = Boolean(inducement && last.low < inducement.price && last.close > inducement.price);
    const equalLowTouches = lows.filter(p => p.index >= p2.index && Math.abs(p.price - lineNow) <= tolerance * 2).length;
    const equalLowPool = equalLowTouches >= 2;
    const liquidityConfluence = inducementSwept || equalLowPool;
    const sweptLine = last.low < lineNow - tolerance * 0.15 && last.close > lineNow;
    if (sweptLine && last.close > last.open && displacement && previous.close >= linePrev - tolerance && liquidityConfluence) {
      const source = inducementSwept ? "inducement low was raided" : "multiple trendline lows formed a liquidity pool";
      return { model: "Trendline liquidity", status: "SETUP FOUND", direction: "BUY", reason: "Rising support was swept and reclaimed with bullish displacement; " + source + ". The line is anchored by two confirmed higher swing lows.", trigger: "Wait for bullish MSS/BOS on the entry timeframe, then a retest that holds above the reclaimed level. Do not enter on the sweep candle alone.", invalidation: Math.min(last.low, lineNow - tolerance), trendline: "Rising support", trendlinePrice: lineNow, anchorPoints: [p1, p2], liquidityConfluence: inducementSwept ? "Inducement sweep" : "Trendline equal-low pool", liquidityTouches: equalLowTouches, displacementRatio: Number((body / candleRange).toFixed(2)) };
    }
  }

  for (let a = resistances.length - 1; a >= 1; a--) {
    const p1 = resistances[a - 1], p2 = resistances[a];
    if (p2.price >= p1.price || p2.index <= p1.index) continue;
    const slope = (p2.price - p1.price) / (p2.index - p1.index);
    const lineNow = p2.price + slope * (c.length - 1 - p2.index);
    const linePrev = p2.price + slope * (c.length - 2 - p2.index);
    const internal = highs.filter(p => p.index > p2.index && p.index < c.length - 2);
    const inducement = internal.at(-1);
    const inducementSwept = Boolean(inducement && last.high > inducement.price && last.close < inducement.price);
    const equalHighTouches = highs.filter(p => p.index >= p2.index && Math.abs(p.price - lineNow) <= tolerance * 2).length;
    const equalHighPool = equalHighTouches >= 2;
    const liquidityConfluence = inducementSwept || equalHighPool;
    const sweptLine = last.high > lineNow + tolerance * 0.15 && last.close < lineNow;
    if (sweptLine && last.close < last.open && displacement && previous.close <= linePrev + tolerance && liquidityConfluence) {
      const source = inducementSwept ? "inducement high was raided" : "multiple trendline highs formed a liquidity pool";
      return { model: "Trendline liquidity", status: "SETUP FOUND", direction: "SELL", reason: "Falling resistance was swept and rejected with bearish displacement; " + source + ". The line is anchored by two confirmed lower swing highs.", trigger: "Wait for bearish MSS/BOS on the entry timeframe, then a retest that holds below the rejected level. Do not enter on the sweep candle alone.", invalidation: Math.max(last.high, lineNow + tolerance), trendline: "Falling resistance", trendlinePrice: lineNow, anchorPoints: [p1, p2], liquidityConfluence: inducementSwept ? "Inducement sweep" : "Trendline equal-high pool", liquidityTouches: equalHighTouches, displacementRatio: Number((body / candleRange).toFixed(2)) };
    }
  }
  return WAIT("Trendline liquidity", "No trendline raid with a reclaim/rejection, displacement, and inducement or equal-high/low liquidity confluence.");
}

function detectStructure(c) {
  if (c.length < 25) return WAIT("BOS / MSS", "Need at least 25 candles.");
  const last = c.at(-1), prior = c.slice(-10, -1);
  const swingHigh = Math.max(...prior.map(x => x.high)), swingLow = Math.min(...prior.map(x => x.low));
  if (last.close > swingHigh) return { model: "BOS / MSS", status: "SETUP FOUND", direction: "BUY", reason: "A candle closed above the recent 9-candle swing high (bullish structure break).", trigger: "Wait for a retest of the broken swing high.", invalidation: swingLow };
  if (last.close < swingLow) return { model: "BOS / MSS", status: "SETUP FOUND", direction: "SELL", reason: "A candle closed below the recent 9-candle swing low (bearish structure break).", trigger: "Wait for a retest of the broken swing low.", invalidation: swingHigh };
  return WAIT("BOS / MSS", "No candle close beyond the recent swing range.");
}

function detectFVG(c) {
  if (c.length < 10) return WAIT("Fair value gap", "Need at least 10 candles.");
  const recent = c.slice(-8);
  for (let i = recent.length - 1; i >= 2; i--) {
    const first = recent[i - 2], third = recent[i];
    if (third.low > first.high) return { model: "Fair value gap", status: "SETUP FOUND", direction: "BUY", reason: "Bullish three-candle imbalance detected.", zone: [first.high, third.low], trigger: "Wait for price to return to the gap and show bullish rejection.", invalidation: first.high };
    if (third.high < first.low) return { model: "Fair value gap", status: "SETUP FOUND", direction: "SELL", reason: "Bearish three-candle imbalance detected.", zone: [third.high, first.low], trigger: "Wait for price to return to the gap and show bearish rejection.", invalidation: first.low };
  }
  return WAIT("Fair value gap", "No recent three-candle imbalance detected.");
}

function detectOrderBlock(c) {
  if (c.length < 15) return WAIT("Order block", "Need at least 15 candles.");
  const recent = c.slice(-12);
  for (let i = recent.length - 1; i >= 2; i--) {
    const impulse = recent[i], base = recent.slice(Math.max(0, i - 5), i);
    if (!base.length) continue;
    const priorHigh = Math.max(...base.map(x => x.high)), priorLow = Math.min(...base.map(x => x.low));
    if (impulse.close > priorHigh && impulse.close > impulse.open) {
      const origin = [...base].reverse().find(x => x.close < x.open);
      if (origin) return { model: "Order block", status: "SETUP FOUND", direction: "BUY", reason: "Bullish displacement broke the local range; the last bearish candle is a candidate order block.", zone: [origin.low, origin.high], trigger: "Wait for revisit and bullish rejection.", invalidation: origin.low };
    }
    if (impulse.close < priorLow && impulse.close < impulse.open) {
      const origin = [...base].reverse().find(x => x.close > x.open);
      if (origin) return { model: "Order block", status: "SETUP FOUND", direction: "SELL", reason: "Bearish displacement broke the local range; the last bullish candle is a candidate order block.", zone: [origin.low, origin.high], trigger: "Wait for revisit and bearish rejection.", invalidation: origin.high };
    }
  }
  return WAIT("Order block", "No opposite candle followed by range-breaking displacement was found.");
}

function detectRetest(c) {
  if (c.length < 25) return WAIT("Break & retest", "Need at least 25 candles.");
  const end = c.length - 1, retest = c[end];
  for (let i = end - 1; i >= Math.max(12, end - 6); i--) {
    const base = c.slice(Math.max(0, i - 8), i);
    if (base.length < 5) continue;
    const high = Math.max(...base.map(x => x.high)), low = Math.min(...base.map(x => x.low)), breakout = c[i];
    if (breakout.close > high && retest.low <= high && retest.close > high && retest.close > retest.open)
      return { model: "Break & retest", status: "SETUP FOUND", direction: "BUY", reason: "A prior candle broke above a local range; the latest candle retested and closed back above it.", trigger: "Confirm continuation on the next candle; avoid chasing.", invalidation: retest.low };
    if (breakout.close < low && retest.high >= low && retest.close < low && retest.close < retest.open)
      return { model: "Break & retest", status: "SETUP FOUND", direction: "SELL", reason: "A prior candle broke below a local range; the latest candle retested and closed back below it.", trigger: "Confirm continuation on the next candle; avoid chasing.", invalidation: retest.high };
  }
  return WAIT("Break & retest", "No recent breakout followed by a confirmed retest close.");
}

const MODEL_DETECTORS = { sweep: detectLiquiditySweep, trendline: detectTrendlineLiquidity, structure: detectStructure, fvg: detectFVG, orderblock: detectOrderBlock, retest: detectRetest, sweep_mss_fvg: c => advancedSmcSignal("sweep_mss_fvg", c), sweep_bpr: c => advancedSmcSignal("sweep_bpr", c), smt_mss_ifvg: c => advancedSmcSignal("smt_mss_ifvg", c), smt_mss_bb: c => advancedSmcSignal("smt_mss_bb", c), sweep_mss_bb_fvg: c => advancedSmcSignal("sweep_mss_bb_fvg", c), qml: c => advancedSmcSignal("qml", c) };
function inspectModels(candles, enabledModels) {
  return enabledModels.map(id => {
    const definition = SMC_MODELS.find(item => item.id === id);
    const detector = MODEL_DETECTORS[id];
    const result = detector ? detector(candles) : WAIT(definition?.label || id, "Detector unavailable.");
    return { ...result, modelId: id };
  });
}

function describeDailyPath(candles, direction, livePrice) {
  if (!Array.isArray(candles) || candles.length < 24 || !Number.isFinite(Number(livePrice))) return { from: "Insufficient daily history", to: "Waiting for daily liquidity map", location: "Unknown" };
  const bars = candles.slice(-80), pivots = [];
  for (let i = 2; i < bars.length - 2; i++) {
    const c = bars[i], left = bars.slice(i - 2, i), right = bars.slice(i + 1, i + 3);
    if (left.every(x => c.high >= x.high) && right.every(x => c.high >= x.high)) pivots.push({ price: c.high, side: "HIGH" });
    if (left.every(x => c.low <= x.low) && right.every(x => c.low <= x.low)) pivots.push({ price: c.low, side: "LOW" });
  }
  const price = Number(livePrice), highs = pivots.filter(p => p.side === "HIGH"), lows = pivots.filter(p => p.side === "LOW");
  const origin = direction === "BUY" ? [...lows].reverse().find(p => p.price <= price) : [...highs].reverse().find(p => p.price >= price);
  const destination = direction === "BUY" ? highs.filter(p => p.price > price).sort((a,b) => a.price-b.price)[0] : lows.filter(p => p.price < price).sort((a,b) => b.price-a.price)[0];
  const rangeHigh = Math.max(...bars.map(x => x.high)), rangeLow = Math.min(...bars.map(x => x.low)), midpoint = (rangeHigh + rangeLow) / 2;
  return {
    from: origin ? `Last daily ${origin.side.toLowerCase()} swing near ${origin.price}` : "Daily origin swing not confirmed",
    to: destination ? `Next ${direction === "BUY" ? "buy-side" : "sell-side"} liquidity near ${destination.price}` : "No clear untouched daily liquidity pool ahead",
    location: price > midpoint ? "Premium half of recent daily range" : "Discount half of recent daily range"
  };
}

function findRetracementPOI(candleCache, symbol, bias, livePrice) {
  const price = Number(livePrice);
  if (!bias || !Number.isFinite(price)) return { status: "WAIT", reason: "Daily bias or live price is unavailable." };
  const zones = [];
  for (const frame of [{ tf: 240, label: "H4" }, { tf: 60, label: "H1" }]) {
    const bars = candleCache[symbol]?.[frame.tf] || [];
    if (bars.length < 25) continue;
    const sample = bars.slice(-45);
    const avgRange = sample.reduce((sum, bar) => sum + Math.max(0, bar.high - bar.low), 0) / sample.length;
    const tolerance = Math.max(avgRange * 0.18, Math.abs(price) * 0.0001);
    for (let i = Math.max(2, bars.length - 35); i < bars.length - 2; i++) {
      const bar = bars[i], next = bars[i + 1], after = bars[i + 2];
      if (bias === "BUY") {
        if (bar.close < bar.open && next.close > next.open && after.close > after.open && after.close > bar.high) zones.push({ timeframe: frame.label, type: "Demand order block", low: bar.low, high: bar.high, index: i, epoch: bar.epoch });
        if (after.low > bar.high) zones.push({ timeframe: frame.label, type: "Bullish FVG", low: bar.high, high: after.low, index: i + 2, epoch: after.epoch });
      } else {
        if (bar.close > bar.open && next.close < next.open && after.close < after.open && after.close < bar.low) zones.push({ timeframe: frame.label, type: "Supply order block", low: bar.low, high: bar.high, index: i, epoch: bar.epoch });
        if (after.high < bar.low) zones.push({ timeframe: frame.label, type: "Bearish FVG", low: after.high, high: bar.low, index: i + 2, epoch: after.epoch });
      }
    }
  }
  const valid = zones.map(zone => {
      const distance = price < zone.low ? zone.low - price : price > zone.high ? price - zone.high : 0;
      const width = Math.max(zone.high - zone.low, Number.EPSILON);
      const freshness = barsAgeScore(zone.index, (candleCache[symbol]?.[zone.timeframe === "H4" ? 240 : 60] || []).length);
      const htfWeight = zone.timeframe === "H4" ? 3 : 2;
      const typeWeight = zone.type.includes("order block") ? 2 : 1;
      const proximity = 1 / (1 + distance / Math.max(Math.abs(price) * 0.0005, width));
      return { ...zone, distance, score: htfWeight + typeWeight + freshness * 2 + proximity * 3 };
    })
    .filter(zone => zone.distance <= Math.max(Math.abs(price) * 0.002, 0.0000001))
    .sort((a,b) => b.score - a.score || a.distance - b.distance || b.index - a.index);
  const poi = valid[0];
  if (!poi) return { status: "WAIT", reason: "No nearby H4/H1 order block or fair value gap has been confirmed as a pullback point of interest." };
  const avg = (poi.low + poi.high) / 2;
  const near = Math.abs(price - avg) <= Math.max(Math.abs(price) * 0.0003, (poi.high - poi.low) * 0.75);
  return { status: near ? "AT POI" : "WAITING FOR POI", timeframe: poi.timeframe, type: poi.type, low: poi.low, high: poi.high, epoch: poi.epoch, score: Number(poi.score.toFixed(2)), reason: near ? "Best-ranked single H4/H1 POI reached. Now wait for a confirmed M5 market structure shift (MSS) in the daily-bias direction." : "Best-ranked single H4/H1 POI selected. Wait for price to reach it; do not enter early." };
}

function barsAgeScore(index, length) {
  const age = Math.max(0, length - 1 - index);
  return Math.max(0, 1 - age / 35);
}

function detectM5MSS(candles, direction, poi) {
  if (!Array.isArray(candles) || candles.length < 12 || !direction || !poi) {
    return { confirmed: false, reason: "Waiting for a valid M5 history and selected higher-timeframe POI." };
  }
  // The WebSocket handler already removes Deriv's forming candle. Keep the
  // latest completed M5 bar here instead of discarding it a second time.
  const bars = candles;
  if (bars.length < 10) return { confirmed: false, reason: "Waiting for completed M5 candles." };
  const poiEpoch = Number(poi.epoch);
  const poiIndex = Number.isFinite(poiEpoch) ? bars.findIndex(bar => bar.epoch > poiEpoch) : 0;
  // The selected H4/H1 POI can be older than the 150-bar M5 history window.
  // Search the available M5 window for a fresh POI revisit instead of
  // rejecting the setup because its origin candle is outside that window.
  const firstAfterPoi = poiIndex >= 0 ? poiIndex : 0;
  if (bars.length - firstAfterPoi < 2) {
    return { confirmed: false, reason: "Waiting for price to revisit the selected POI after it formed." };
  }
  for (let index = bars.length - 1; index >= Math.max(firstAfterPoi + 1, bars.length - 3); index--) {
    const last = bars[index], prior = bars.slice(index - 10, index);
    if (prior.length < 8) continue;
    const structureBars = prior.slice(0, -2);
    const swingHigh = Math.max(...structureBars.map(bar => bar.high));
    const swingLow = Math.min(...structureBars.map(bar => bar.low));
    const body = Math.abs(last.close - last.open);
    const range = Math.max(last.high - last.low, Number.EPSILON);
    const averageRange = prior.reduce((sum, bar) => sum + Math.max(0, bar.high - bar.low), 0) / prior.length;
    const bullish = direction === "BUY" && last.close > swingHigh && last.close > last.open;
    const bearish = direction === "SELL" && last.close < swingLow && last.close < last.open;
    const displacement = body / range >= 0.5 && range >= averageRange * 1.05;
    const poiRevisited = bars.slice(firstAfterPoi, index + 1).some(bar => bar.low <= poi.high && bar.high >= poi.low);
    const stillHeld = direction === "BUY" ? bars.at(-1).close > swingHigh : bars.at(-1).close < swingLow;
    if ((bullish || bearish) && displacement && poiRevisited && stillHeld) {
      return { confirmed: true, direction, epoch: last.epoch,
        breakLevel: direction === "BUY" ? swingHigh : swingLow,
        reason: "Completed M5 displacement broke structure after price revisited the selected POI; the break remains held." };
    }
  }
  return { confirmed: false,
    reason: "No recent qualifying M5 MSS yet. Price must revisit the selected POI, then close with displacement beyond structure in the daily-bias direction." };
}


function applyTopDownValidation(results, candleCache, liveQuotes = {}) {
  return results.map(item => {
    const entryTimeframe = item.timeframe || (item.timeframeLabel === "M3" ? 3 : item.timeframeLabel === "M5" ? 5 : item.timeframeLabel === "M15" ? 15 : null);
    if (![60, 15, 5].includes(entryTimeframe)) return item;
    const candles = candleCache[item.symbol] || {};
    const d1 = directionalBias(candles[1440]);
    const h4 = directionalBias(candles[240]);
    const h1 = directionalBias(candles[60]);
    const livePrice = Number(liveQuotes[item.symbol]);
    const validationPrice = Number.isFinite(livePrice) ? livePrice : item.price;
    const dailyPath = describeDailyPath(candles[1440], d1 || item.direction, validationPrice);
    const retracementPOI = d1 && item.direction === d1 ? findRetracementPOI(candleCache, item.symbol, d1, validationPrice) : { status: "WAIT", reason: "Candidate direction does not match the daily bias." };
    const m5MSS = d1 && item.direction === d1 && retracementPOI.status === "AT POI"
      ? detectM5MSS(candles[5], d1, retracementPOI)
      : { confirmed: false, reason: "Wait until price reaches the selected H4/H1 POI before looking for M5 MSS." };
    // H4/H1 retracements are acceptable only at the selected POI. Every entry waits
    // for a completed M5 displacement close through structure in the D1 direction.
    const aligned = Boolean(d1 && h4 === d1 && d1 === item.direction);
    return { ...item, timeframe: entryTimeframe, topDownAligned: aligned, topDownBias: d1, topDownSummary: `D1 ${d1 || "NEUTRAL"} → H4 ${h4 || "NEUTRAL"} → H1 ${h1 || "NEUTRAL"}`, dailyPath, retracementPOI, m5MSS };
  });
}

function findHigherTimeframeLiquidity(item, candleCache) {
  const frames = [
    { timeframe: 60, label: "H1" },
    { timeframe: 240, label: "H4" },
    { timeframe: 1440, label: "D1" }
  ];
  const pools = [];
  const entry = Number(item.price);

  for (const frame of frames) {
    const candles = candleCache[item.symbol]?.[frame.timeframe] || [];
    if (candles.length < 9 || !Number.isFinite(entry)) continue;
    const start = Math.max(2, candles.length - 82);
    const end = candles.length - 3;
    const recent = candles.slice(-21);
    const averageRange = recent.reduce((sum, candle) => sum + Math.max(0, candle.high - candle.low), 0) / Math.max(1, recent.length);
    // Cluster tolerance adapts to the instrument's recent volatility.
    const tolerance = Math.max(Math.abs(entry) * 0.00015, averageRange * 0.12);
    const pivots = [];

    for (let i = start; i <= end; i++) {
      const candle = candles[i];
      const left = candles.slice(i - 2, i);
      const right = candles.slice(i + 1, i + 3);
      if (left.length !== 2 || right.length !== 2) continue;

      if (item.direction === "BUY" && candle.high > entry &&
          left.every(x => candle.high >= x.high) && right.every(x => candle.high >= x.high)) {
        pivots.push({ price: candle.high, index: i });
      }
      if (item.direction === "SELL" && candle.low < entry &&
          left.every(x => candle.low <= x.low) && right.every(x => candle.low <= x.low)) {
        pivots.push({ price: candle.low, index: i });
      }
    }

    const used = new Set();
    for (let p = 0; p < pivots.length; p++) {
      if (used.has(p)) continue;
      const anchor = pivots[p];
      const cluster = [];
      for (let q = p; q < pivots.length; q++) {
        if (!used.has(q) && Math.abs(pivots[q].price - anchor.price) <= tolerance) {
          cluster.push({ ...pivots[q], pivotIndex: q });
          used.add(q);
        }
      }

      const lastIndex = Math.max(...cluster.map(point => point.index));
      const level = cluster.reduce((sum, point) => sum + point.price, 0) / cluster.length;
      const later = candles.slice(lastIndex + 1);
      const swept = item.direction === "BUY"
        ? later.some(candle => candle.high > level + tolerance)
        : later.some(candle => candle.low < level - tolerance);
      if (swept) continue;

      pools.push({
        price: level,
        timeframe: frame.label,
        side: item.direction === "BUY" ? "buy-side" : "sell-side",
        touches: cluster.length,
        poolType: cluster.length >= 2 ? (item.direction === "BUY" ? "equal highs" : "equal lows") : "swing liquidity",
        tolerance
      });
    }
  }

  // Nearest valid untouched liquidity is the target; cluster labels expose stronger confluence.
  pools.sort((a, b) => {
    const distanceA = Math.abs(a.price - entry);
    const distanceB = Math.abs(b.price - entry);
    if (Math.abs(distanceA - distanceB) < Math.max(a.tolerance, b.tolerance) * 0.25) {
      return b.touches - a.touches;
    }
    return distanceA - distanceB;
  });
  return pools[0] || null;
}

function findConfirmedReentry(item, candles, liveQuote, originalRisk) {
  if (!Array.isArray(candles) || candles.length < 5) return null;

  // Deriv's newest candle can still be forming. Use only completed bars.
  const closed = candles; // scanner cache contains completed candles only
  if (closed.length < 4) return null;
  const pullback = closed.at(-2);
  const confirmation = closed.at(-1);
  const direction = item.direction;
  const entry = Number(item.price);
  const invalidation = Number(item.invalidation);
  const stop = Number.isFinite(invalidation)
    ? invalidation
    : direction === "BUY" ? Number(item.entryCandle?.low) : Number(item.entryCandle?.high);
  if (![entry, stop, liveQuote, originalRisk].every(Number.isFinite)) return null;

  const recent = closed.slice(-20);
  const averageRange = recent.reduce((sum, candle) => sum + Math.max(0, candle.high - candle.low), 0) / Math.max(1, recent.length);
  const tolerance = Math.max(averageRange * 0.12, Math.abs(entry) * 0.00008);
  const rawZone = Array.isArray(item.zone) && item.zone.length === 2
    ? item.zone.map(Number)
    : [entry - tolerance, entry + tolerance];
  const zoneLow = Math.min(...rawZone), zoneHigh = Math.max(...rawZone);
  const touchedZone = pullback.low <= zoneHigh + tolerance && pullback.high >= zoneLow - tolerance;
  if (!touchedZone) return null;

  if (direction === "BUY") {
    if (pullback.low <= stop || confirmation.close <= confirmation.open) return null;
    if (confirmation.close <= pullback.high || liveQuote < confirmation.close) return null;
    if (liveQuote - confirmation.close > originalRisk * 0.25) return null;
  } else if (direction === "SELL") {
    if (pullback.high >= stop || confirmation.close >= confirmation.open) return null;
    if (confirmation.close >= pullback.low || liveQuote > confirmation.close) return null;
    if (confirmation.close - liveQuote > originalRisk * 0.25) return null;
  } else return null;

  return {
    entry: liveQuote,
    stop,
    reason: "Price extended more than 0.5R, returned to the original entry zone, then a completed candle confirmed continuation. Re-entry is priced from the fresh live quote."
  };
}

function withRiskTargets(item, candleCache, liveQuotes = {}, quoteTimes = {}) {
  const entry = Number(item.price);
  let stop = Number(item.invalidation);
  if (!Number.isFinite(stop) && item.entryCandle) {
    stop = item.direction === "BUY" ? Number(item.entryCandle.low) : Number(item.entryCandle.high);
  }
  if (!Number.isFinite(entry) || !Number.isFinite(stop)) return null;
  const risk = Math.abs(entry - stop);
  if (!Number.isFinite(risk) || risk <= 0) return null;
  if ((item.direction === "BUY" && stop >= entry) || (item.direction === "SELL" && stop <= entry)) return null;

  // Never publish a historical candle close as a live entry. Require a fresh
  // Deriv quote and invalidate the candidate if price has moved too far from
  // the setup's planned entry or has already crossed its structural stop.
  const liveQuote = Number(liveQuotes[item.symbol]);
  const quoteTime = Number(quoteTimes[item.symbol]);
  // Never validate against a cached quote from an earlier scan or disconnected feed.
  if (!Number.isFinite(liveQuote) || !Number.isFinite(quoteTime) || Date.now() - quoteTime > 15000) return null;
  const liveDrift = Math.abs(liveQuote - entry);
  if (item.direction === "BUY" && liveQuote <= stop) return null;
  if (item.direction === "SELL" && liveQuote >= stop) return null;

  let liveEntry = liveQuote;
  let entryMode = "ORIGINAL ENTRY";
  let reentryReason = "";
  if (liveDrift > risk * 0.5) {
    // Only a favourable extension can qualify for a re-entry. An adverse move
    // greater than 0.5R is not averaged into; it is treated as a failed setup.
    const favourableMove = item.direction === "BUY" ? liveQuote - entry : entry - liveQuote;
    if (favourableMove <= risk * 0.5) return null;
    const entryTimeframe = item.timeframe || ({ M15: 15, M5: 5, M3: 3 }[item.timeframeLabel] || null);
    const entryCandles = candleCache[item.symbol]?.[entryTimeframe] || [];
    const reentry = findConfirmedReentry(item, entryCandles, liveQuote, risk);
    if (!reentry) return null;
    liveEntry = reentry.entry;
    stop = reentry.stop;
    entryMode = "CONFIRMED RE-ENTRY";
    reentryReason = reentry.reason;
  }

  // Recalculate risk and reward from the executable live quote, never the old candle close.
  const liveRisk = Math.abs(liveEntry - stop);
  if (!Number.isFinite(liveRisk) || liveRisk <= 0) return null;
  if ((item.direction === "BUY" && stop >= liveEntry) || (item.direction === "SELL" && stop <= liveEntry)) return null;

  const liquidity = findHigherTimeframeLiquidity({ ...item, price: liveEntry }, candleCache);
  if (!liquidity) return null;
  const reward = item.direction === "BUY" ? liquidity.price - liveEntry : liveEntry - liquidity.price;
  const rr = reward / liveRisk;
  // Only keep trades with at least 2.5R of clear room to the nearest HTF liquidity pool.
  if (!Number.isFinite(rr) || rr < 2.5) return null;
  return {
    ...item,
    entryPrice: liveEntry,
    entryMode,
    reentryReason,
    stopLoss: stop,
    takeProfit: liquidity.price,
    riskReward: `1:${Number(rr.toFixed(2))}`,
    targetLiquidity: liquidity.side,
    targetTimeframe: liquidity.timeframe,
    targetPoolType: liquidity.poolType,
    targetTouches: liquidity.touches,
    targetReason: `Target is the nearest confirmed, still-untouched ${liquidity.poolType} (${liquidity.side}) on ${liquidity.timeframe}; ${liquidity.touches} pivot touch(es), available room ${rr.toFixed(2)}R from the live quote.`
  };
}

function selectStrongResults(results, candleCache, liveQuotes = {}, quoteTimes = {}) {
  const candidates = [];
  const scoreCandidate = item => {
    const rrText = String(item.riskReward ?? "");
    const rrValue = rrText.includes(":") ? rrText.split(":").at(-1) : rrText;
    const rr = Number(rrValue) || 0;
    const touches = Number(item.targetTouches) || 0;
    const confluence = item.liquidityConfluence ? 1 : 0;
    const displacement = Number(item.displacementRatio) || 0;
    return item.modelCount * 12 + Math.min(rr, 6) * 5 + Math.min(touches, 4) * 2 + confluence * 5 + displacement * 4;
  };

  // APA modules remain independent. Try every qualifying candidate because the
  // first model in a group may have stale/invalid risk geometry while another
  // module in the same cycle has a valid entry and liquidity target.
  const apa = results.filter(item => item.status === "STRONG CANDIDATE" && item.topDownAligned && item.direction === item.topDownBias && item.retracementPOI?.status === "AT POI" && item.m5MSS?.confirmed);
  const apaGroups = new Map();
  for (const item of apa) {
    const key = [item.symbol, item.cycle, item.direction].join("|");
    if (!apaGroups.has(key)) apaGroups.set(key, []);
    apaGroups.get(key).push(item);
  }
  for (const group of apaGroups.values()) {
    const modelNames = [...new Set(group.map(item => item.model || item.modelId).filter(Boolean))];
    const modelCount = new Set(group.map(item => item.modelId || item.model).filter(Boolean)).size;
    const reason = group.map(item => item.reason).filter(Boolean).join(" ");
    const targetedOptions = group
      .map(base => withRiskTargets(base, candleCache, liveQuotes, quoteTimes))
      .filter(Boolean)
      .map(targeted => ({
        ...targeted,
        status: "STRONG SIGNAL",
        confirmationModels: modelNames,
        modelCount,
        reason: reason + (modelCount > 1
          ? " Multiple APA modules independently agree within the same top-down cycle."
          : " One APA module independently passed within the aligned top-down cycle; no multi-module consensus is claimed.")
      }));
    targetedOptions.sort((a, b) => scoreCandidate(b) - scoreCandidate(a));
    if (targetedOptions.length) candidates.push(targetedOptions[0]);
  }

  const smc = results.filter(item => item.status === "SETUP FOUND" && item.timeframe === 5 && item.topDownAligned && item.direction === item.topDownBias && item.retracementPOI?.status === "AT POI" && item.m5MSS?.confirmed &&
    results.some(stage => stage.symbol === item.symbol && stage.timeframe === 60 && stage.status === "SETUP FOUND" && stage.direction === item.direction && stage.topDownAligned) &&
    results.some(stage => stage.symbol === item.symbol && stage.timeframe === 15 && stage.status === "SETUP FOUND" && stage.direction === item.direction && stage.topDownAligned));
  const groups = new Map();
  for (const item of smc) {
    const key = [item.symbol, item.direction].join("|");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  for (const group of groups.values()) {
    const directions = new Set(group.map(item => item.direction));
    const uniqueModels = [...new Set(group.map(item => item.modelId || item.model).filter(Boolean))];
    // Require at least two independent SMC models to agree on the same symbol,
    // timeframe and direction. Try every member as the risk/entry base.
    if (directions.size !== 1 || uniqueModels.length < 2) continue;
    const reason = group.map(item => item.reason).filter(Boolean).join(" ");
    const targetedOptions = group
      .map(base => withRiskTargets(base, candleCache, liveQuotes, quoteTimes))
      .filter(Boolean)
      .map(targeted => ({
        ...targeted,
        status: "ONE STRONG SIGNAL",
        confirmationModels: uniqueModels,
        modelCount: uniqueModels.length,
        reason: reason + " Independent SMC models agree on direction and entry timeframe."
      }));
    targetedOptions.sort((a, b) => scoreCandidate(b) - scoreCandidate(a));
    if (targetedOptions.length) candidates.push(targetedOptions[0]);
  }

  const ranked = candidates.map(item => {
    const score = scoreCandidate(item);
    return { ...item, strengthScore: Math.round(score), strengthLabel: score >= 65 ? "VERY STRONG" : score >= 45 ? "STRONG" : "QUALIFIED" };
  });
  ranked.sort((a, b) => b.strengthScore - a.strengthScore);
  // Publish only genuinely strong candidates: one highest-scoring signal per market symbol.
  // Never fill the list with weaker alternatives just to reach the display limit.
  const conflictSafe = suppressConflictingDirections(ranked);
  const uniqueSymbols = new Set();
  return conflictSafe.filter(item => {
    if (item.strengthScore < 45 || uniqueSymbols.has(item.symbol)) return false;
    uniqueSymbols.add(item.symbol);
    return true;
  }).slice(0, 5);
}

function findUpcomingNewsRisk(symbol, events, now = Date.now()) {
  const code = String(symbol || "").toUpperCase().replace(/[^A-Z]/g, "");
  if (!code || /^(R_?\d+|1HZ\d+V)$/i.test(symbol || "")) return null;
  const currencies = ["USD","EUR","GBP","JPY","CHF","CAD","AUD","NZD","CNY"];
  const matches = currencies.filter(currency => code.includes(currency));
  if (!matches.length) return null;
  const windowMs = 30 * 60 * 1000;
  return (events || []).find(event => {
    if (String(event.impact || "").toLowerCase() !== "high") return false;
    const currency = String(event.currency || "").toUpperCase();
    if (!matches.includes(currency)) return false;
    const eventTime = new Date(event.date).getTime();
    return Number.isFinite(eventTime) && Math.abs(eventTime - now) <= windowMs;
  }) || null;
}

export default function App() {
  const [page, setPage] = useState("Dashboard");
  const [session, setSession] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authEmail, setAuthEmail] = useState("");
  const [authCode, setAuthCode] = useState("");
  const [authStep, setAuthStep] = useState("email");
  const [authMode, setAuthMode] = useState("signin");
  const [authMessage, setAuthMessage] = useState("");
  const [mt5Terminals, setMt5Terminals] = useState([]);
  const [mt5Commands, setMt5Commands] = useState([]);
  const [mt5Volume, setMt5Volume] = useState("0.01");
  const [tradeActionMessage, setTradeActionMessage] = useState("");
  const [bridgeToken, setBridgeToken] = useState("");
  const [mt5Busy, setMt5Busy] = useState(false);
  const [connected, setConnected] = useState(false);
  const [connectionLabel, setConnectionLabel] = useState("CONNECTING");
  const [selected, setSelected] = useState(MARKETS.slice(0, 3).map(([symbol]) => symbol));
  const [showMarketPicker, setShowMarketPicker] = useState(false);
  const [marketList, setMarketList] = useState(MARKETS);
  const [strategyMode, setStrategyMode] = useState("SMC");
  const [selectedEntryModel, setSelectedEntryModel] = useState(SMC_MODELS[0].id);
  const enabledModels = strategyMode === "SMC" ? [selectedEntryModel] : [];
  const [timeframes, setTimeframes] = useState([60, 15, 5]);
  const strategyModeRef = useRef(strategyMode);
  strategyModeRef.current = strategyMode;
  const selectedEntryModelRef = useRef(selectedEntryModel);
  selectedEntryModelRef.current = selectedEntryModel;
  const [results, setResults] = useState([]);
  const [newsRiskEvents, setNewsRiskEvents] = useState([]);
  const [newsRiskUpdated, setNewsRiskUpdated] = useState("");
  const [ticks, setTicks] = useState({});
  const [tickTimes, setTickTimes] = useState({});
  const [busy, setBusy] = useState(false);
  const [scanIncomplete, setScanIncomplete] = useState(false);
  const [stamp, setStamp] = useState("");
  const [apiWarning, setApiWarning] = useState("");
  const [lastTickAt, setLastTickAt] = useState("");
  const [pics, setPics] = useState([]);
  const [backtestSymbol, setBacktestSymbol] = useState("R_10");
  const [backtestStrategy, setBacktestStrategy] = useState("SMC");
  const [backtestModel, setBacktestModel] = useState("sweep_mss_fvg");
  const [backtestDepth, setBacktestDepth] = useState("2000");
  const [backtestBusy, setBacktestBusy] = useState(false);
  const [backtestError, setBacktestError] = useState("");
  const [backtestResult, setBacktestResult] = useState(null);
  const socketRef = useRef(null);
  const pendingRef = useRef({});
  const requestIdRef = useRef(10);
  const reconnectTimerRef = useRef(null);
  const connectionTimerRef = useRef(null);
  const endpointIndexRef = useRef(0);
  const heartbeatRef = useRef(null);
  const retryDelayRef = useRef(1500);
  const scanTimeoutRef = useRef(null);
  const candleCacheRef = useRef({});
  const scanSymbolsRef = useRef([]);
  const tickSubscriptionsRef = useRef(new Set());

  useEffect(() => {
    let active = true;
    const loadNewsRisk = async () => {
      try {
        const response = await fetch("https://nfs.faireconomy.media/ff_calendar_thisweek.json", { cache: "no-store" });
        if (!response.ok) throw new Error("Calendar unavailable");
        const payload = await response.json();
        if (!Array.isArray(payload)) throw new Error("Unexpected calendar data");
        if (active) {
          setNewsRiskEvents(payload.map(event => ({
            title: event.title || "High-impact event",
            currency: String(event.country || event.currency || "").toUpperCase(),
            impact: event.impact || "Unknown",
            date: event.date
          })));
          setNewsRiskUpdated(new Date().toLocaleTimeString());
        }
      } catch {
        if (active) { setNewsRiskEvents([]); setNewsRiskUpdated("Unavailable"); }
      }
    };
    loadNewsRisk();
    const timer = setInterval(loadNewsRisk, 15 * 60 * 1000);
    return () => { active = false; clearInterval(timer); };
  }, []);

  useEffect(() => {
    let active = true;
    const startGuestSession = async () => {
      const { data: current } = await supabase.auth.getSession();
      let nextSession = current.session;
      if (!nextSession) {
        // Give every browser its own private Supabase identity without asking for email/password.
        const { data: guest, error } = await supabase.auth.signInAnonymously();
        if (error) {
          if (active) {
            setAuthMessage("Secure guest connection is not enabled yet. In Supabase Dashboard, open Authentication → Sign In / Providers → Anonymous Sign-Ins and enable it.");
            setAuthLoading(false);
          }
          return;
        }
        nextSession = guest.session;
      }
      if (active) {
        setSession(nextSession);
        setAuthLoading(false);
      }
    };
    startGuestSession();
    const { data: authListener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      setAuthLoading(false);
      if (!nextSession) setMt5Terminals([]);
    });
    return () => {
      active = false;
      authListener.subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!session?.user) return;
    let active = true;
    const load = async () => {
      const { data, error } = await supabase.from("pipnex_mt5_terminals")
        .select("id,label,status,broker_server,login_masked,account_currency,is_demo,last_seen_at,account_snapshot")
        .order("created_at", { ascending: false });
      const { data: commands } = await supabase.from("pipnex_mt5_commands")
        .select("id,terminal_id,symbol,side,volume,stop_loss,take_profit,status,broker_ticket,execution_result,created_at")
        .order("created_at", { ascending: false }).limit(30);
      if (active && !error) setMt5Terminals(data || []);
      if (active && commands) setMt5Commands(commands);
    };
    load();
    const timer = setInterval(load, 10000);
    return () => { active = false; clearInterval(timer); };
  }, [session?.user?.id]);

  const handleAuth = async (event) => {
    event.preventDefault();
    setAuthMessage("");
    setAuthLoading(true);
    const { error } = await supabase.auth.signInWithOtp({
      email: authEmail.trim(),
      options: {
        shouldCreateUser: true,
        emailRedirectTo: window.location.origin + "/"
      }
    });
    setAuthLoading(false);
    if (error) setAuthMessage(error.message);
    else {
      setAuthStep("code");
      setAuthMessage("Check your email inbox or Spam/Junk for your free sign-in code. New users are registered automatically.");
    }
  };

  const verifyEmailCode = async (event) => {
    event.preventDefault();
    setAuthLoading(true);
    setAuthMessage("");
    const { error } = await supabase.auth.verifyOtp({
      email: authEmail.trim(),
      token: authCode.trim(),
      type: "email"
    });
    setAuthLoading(false);
    if (error) setAuthMessage(error.message);
    else setAuthMessage("Email verified. Signing you in…");
  };

  const signInWithGoogle = async () => {
    setAuthLoading(true);
    setAuthMessage("");
    const { error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: window.location.origin + "/" }
    });
    if (error) {
      setAuthLoading(false);
      setAuthMessage(error.message);
    }
  };

  const resendEmailCode = async () => {
    if (!authEmail.trim()) {
      setAuthMessage("Enter your email address first.");
      setAuthStep("email");
      return;
    }
    setAuthLoading(true);
    setAuthMessage("");
    const { error } = await supabase.auth.signInWithOtp({
      email: authEmail.trim(),
      options: {
        shouldCreateUser: true,
        emailRedirectTo: window.location.origin + "/"
      }
    });
    setAuthLoading(false);
    setAuthMessage(error ? error.message : "A new sign-in code has been requested. Check your inbox.");
  };

  const queueSignalForMt5 = async (signal) => {
    if (signal.newsRisk || findUpcomingNewsRisk(signal.symbol, newsRiskEvents)) { setTradeActionMessage("MT5 queue blocked: a matching high-impact news event is within the 30-minute risk window."); return; }
    if (!session?.user) { setTradeActionMessage("Your private guest connection is still starting. Wait a moment, then try again."); return; }
    const terminal = mt5Terminals.find(item => item.status === "online");
    if (!terminal) { setTradeActionMessage("Connect an online MT5 terminal first."); return; }
    if (!terminal.is_demo) { setTradeActionMessage("Live-account execution is locked in this beta. Connect a demo account for the first execution test."); return; }
    const volume = Number(mt5Volume);
    if (!Number.isFinite(volume) || volume <= 0 || volume > 0.01) { setTradeActionMessage("For the first demo test, volume must be 0.01 lots or less."); return; }
    const { error } = await supabase.from("pipnex_mt5_commands").insert({
      user_id: session.user.id, terminal_id: terminal.id, symbol: signal.symbol,
      side: signal.direction, volume, stop_loss: signal.stopLoss, take_profit: signal.takeProfit,
      status: "awaiting_approval"
    });
    if (error) setTradeActionMessage(error.message);
    else setTradeActionMessage("Signal queued. Review it below, then approve it for the MT5 EA.");
  };

  const approveMt5Command = async (id) => {
    if (!session?.user) { setTradeActionMessage("Your private guest connection is unavailable. Reopen the app and retry."); return; }
    const { error } = await supabase.from("pipnex_mt5_commands")
      .update({ status: "approved", approved_at: new Date().toISOString() })
      .eq("id", id).eq("status", "awaiting_approval");
    setTradeActionMessage(error ? error.message : "Approved. The VPS EA will receive the order on its next poll.");
  };

  const rejectMt5Command = async (id) => {
    if (!session?.user) { setTradeActionMessage("Your private guest connection is unavailable. Reopen the app and retry."); return; }
    const { error } = await supabase.from("pipnex_mt5_commands")
      .update({ status: "rejected" }).eq("id", id).eq("status", "awaiting_approval");
    setTradeActionMessage(error ? error.message : "Trade command rejected.");
  };

  const connectMt5Terminal = async () => {
    if (!session?.user) { setAuthMessage("Your private guest connection is still starting. Wait a moment and try again."); return; }
    setMt5Busy(true);
    setAuthMessage("");
    const { data, error } = await supabase.functions.invoke("mt5-bridge", {
      body: { action: "register", label: "VPS MT5 terminal", is_demo: true }
    });
    setMt5Busy(false);
    if (error || data?.error) {
      setAuthMessage(error?.message || data?.error || "Could not create the MT5 bridge token.");
      return;
    }
    setBridgeToken(data.bridge_token);
    const { data: terminals } = await supabase.from("pipnex_mt5_terminals")
      .select("id,label,status,broker_server,login_masked,account_currency,is_demo,last_seen_at,account_snapshot")
      .order("created_at", { ascending: false });
    setMt5Terminals(terminals || []);
  };

  useEffect(() => {
    let stopped = false;

    const connect = () => {
      if (stopped) return;
      setConnectionLabel("CONNECTING · DERIV PUBLIC FEED " + (endpointIndexRef.current + 1) + "/" + ENDPOINTS.length);
      let socket;
      let didOpen = false;
      try {
        socket = new WebSocket(ENDPOINTS[endpointIndexRef.current]);
        socketRef.current = socket;
      } catch (error) {
        setConnected(false);
        setConnectionLabel("CONNECTION ERROR");
        scheduleReconnect();
        return;
      }

      connectionTimerRef.current = setTimeout(() => {
        if (socket.readyState !== WebSocket.OPEN) {
          setConnectionLabel("SWITCHING DERIV FEED · TIMEOUT");
          socket.close();
        }
      }, 10000);

      socket.onopen = () => {
        if (connectionTimerRef.current) clearTimeout(connectionTimerRef.current);
        connectionTimerRef.current = null;
        didOpen = true;
        if (stopped) return socket.close();
        retryDelayRef.current = 1500;
        setConnected(false);
        setConnectionLabel("VERIFYING DERIV MARKET DATA");
        // A successful WebSocket handshake is not enough: require a valid Deriv API reply.
        connectionTimerRef.current = setTimeout(() => {
          if (socket.readyState === WebSocket.OPEN && socket === socketRef.current) {
            setConnected(false);
            setConnectionLabel("NO API RESPONSE · SWITCHING FEED");
            socket.close();
          }
        }, 8000);
        socket.send(JSON.stringify({ ping: 1, req_id: 1 }));
        socket.send(JSON.stringify({ active_symbols: "brief", req_id: 2 }));
        // Market symbols are discovered from the official active_symbols response below.
        tickSubscriptionsRef.current = new Set();
        if (heartbeatRef.current) clearInterval(heartbeatRef.current);
        heartbeatRef.current = setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ ping: 1 }));
        }, 30000);
      };

      socket.onmessage = event => {
        let data;
        try { data = JSON.parse(event.data); } catch {
          setApiWarning("Deriv returned a message that was not valid JSON.");
          return;
        }

        if (data.error) {
          const reqId = data.req_id;
          const pending = pendingRef.current[reqId];
          if (pending) {
            setScanIncomplete(true);
            delete pendingRef.current[reqId];
            setResults(old => [
              ...old.filter(item => !(item.symbol === pending.symbol && item.timeframe === pending.timeframe)),
              { ...pending, timeframeLabel: ({1440:"D1",240:"H4",60:"H1",30:"M30",15:"M15",5:"M5",3:"M3"}[pending.timeframe] || "—"), status: "FEED ERROR", direction: "WAIT", model: "Deriv data request", reason: data.error.message || "Deriv rejected the market-data request." }
            ]);
            const symbolStillPending = Object.values(pendingRef.current).some(item => item.symbol === pending.symbol);
            if (!symbolStillPending && strategyModeRef.current === "APA") {
              const apaResults = evaluateApaCycles(candleCacheRef.current[pending.symbol] || {}, pending.symbol, pending.name, selectedEntryModelRef.current);
              if (apaResults.length) setResults(old => applyTopDownValidation([...old, ...apaResults], candleCacheRef.current));
            }
            if (Object.keys(pendingRef.current).length === 0) {
              if (scanTimeoutRef.current) clearTimeout(scanTimeoutRef.current);
              scanTimeoutRef.current = null;
              setBusy(false);
            }
          } else {
            const message = data.error.message || "A Deriv public-data request was rejected.";
            setApiWarning(message);
            if (!connected) setConnectionLabel("DERIV API REJECTED REQUEST");
          }
          return;
        }

        // Only a recognised, successful API response proves that the feed is usable.
        if (["ping", "active_symbols", "tick", "candles", "history"].includes(data.msg_type)) {
          if (connectionTimerRef.current) clearTimeout(connectionTimerRef.current);
          connectionTimerRef.current = null;
          setConnected(true);
          if (data.msg_type !== "tick") setConnectionLabel("CONNECTED · DERIV PUBLIC DATA");
        }

        if (data.msg_type === "active_symbols" && Array.isArray(data.active_symbols)) {
          const discovered = normalizeDerivMarkets(data.active_symbols);
          if (discovered.length) {
            setMarketList(discovered);
            const defaults = defaultDerivMarkets(discovered).slice(0, 5);
            setSelected(defaults);
            defaults.forEach((symbol, index) => {
              socket.send(JSON.stringify({ ticks: symbol, subscribe: 1, req_id: 6000 + index }));
              tickSubscriptionsRef.current.add(symbol);
            });
            setApiWarning("");
          } else {
            setApiWarning("Deriv responded, but no supported synthetic, forex or gold markets were found in active_symbols.");
          }
        }

        if (data.msg_type === "tick" && data.tick) {
          setConnected(true);
          setConnectionLabel("LIVE DATA CONNECTED");
          const tickSymbol = data.tick.symbol || data.echo_req?.ticks;
          if (tickSymbol && Number.isFinite(Number(data.tick.quote))) {
            setTicks(old => ({ ...old, [tickSymbol]: Number(data.tick.quote) }));
            setTickTimes(old => ({ ...old, [tickSymbol]: Date.now() }));
          }
          setLastTickAt(new Date().toLocaleTimeString());
        }

        if ((data.msg_type === "candles" || data.msg_type === "history") && Array.isArray(data.candles)) {
          setApiWarning("");
          const pending = pendingRef.current[data.req_id];
          if (!pending) return;
          delete pendingRef.current[data.req_id];
          // Exclude the newest candle: Deriv may still be building it. Entry models only use closed bars.
          const parsed = data.candles.slice(0, -1).map(c => ({
            epoch: Number(c.epoch), open: Number(c.open), high: Number(c.high), low: Number(c.low), close: Number(c.close)
          }));
          const normalized = pending.aggregatePeriod ? aggregateCandles(parsed, pending.aggregatePeriod) : parsed;
          if (!candleCacheRef.current[pending.symbol]) candleCacheRef.current[pending.symbol] = {};
          candleCacheRef.current[pending.symbol][pending.timeframe] = normalized;
          const analyses = pending.runSmc ? inspectModels(normalized, pending.models) : pending.runIct ? [{ ...ictSignal(normalized), modelId: pending.selectedModel }] : [];
          setResults(old => applyTopDownValidation([
            ...old.filter(item => !(item.symbol === pending.symbol && item.timeframe === pending.timeframe)),
            ...analyses.map(analysis => ({ ...pending, ...analysis, timeframe: pending.timeframe, timeframeLabel: TF_LABEL[pending.timeframe] || "—", price: normalized.at(-1)?.close }))
          ], candleCacheRef.current));
          // Publish each symbol's APA cycle as soon as its own timeframe data is complete.
          // Other markets continue loading in the background; results already on screen remain visible.
          const symbolStillPending = Object.values(pendingRef.current).some(item => item.symbol === pending.symbol);
          if (!symbolStillPending && strategyModeRef.current === "APA") {
            const apaResults = evaluateApaCycles(candleCacheRef.current[pending.symbol] || {}, pending.symbol, pending.name, selectedEntryModelRef.current);
            if (apaResults.length) setResults(old => applyTopDownValidation([...old, ...apaResults], candleCacheRef.current));
          }
          if (Object.keys(pendingRef.current).length === 0) {
            if (scanTimeoutRef.current) clearTimeout(scanTimeoutRef.current);
            scanTimeoutRef.current = null;
            setBusy(false);
          }
        }
      };

      socket.onerror = () => {
        if (!stopped) {
          setConnected(false);
          setConnectionLabel("RETRYING DERIV FEED");
        }
      };

      socket.onclose = event => {
        // Rotate after every close: an open handshake alone does not prove the feed works.
        endpointIndexRef.current = (endpointIndexRef.current + 1) % ENDPOINTS.length;
        if (connectionTimerRef.current) clearTimeout(connectionTimerRef.current);
        connectionTimerRef.current = null;
        if (heartbeatRef.current) clearInterval(heartbeatRef.current);
        heartbeatRef.current = null;
        if (!stopped) {
          const interrupted = Object.values(pendingRef.current);
          if (interrupted.length) setResults(old => [...old, ...interrupted.map(item => ({ ...item, timeframeLabel: ({1440:"D1",240:"H4",60:"H1",30:"M30",15:"M15",5:"M5",3:"M3"}[item.timeframe] || "—"), status: "CONNECTION LOST", direction: "WAIT", model: "Deriv feed", reason: "The live connection closed before candle history arrived. Reconnect and scan again." }))]);
          pendingRef.current = {};
          if (scanTimeoutRef.current) clearTimeout(scanTimeoutRef.current);
          scanTimeoutRef.current = null;
          setBusy(false);
          setConnected(false);
          setConnectionLabel("RECONNECTING · CODE " + (event.code || "—"));
          scheduleReconnect();
        }
      };
    };

    const scheduleReconnect = () => {
      if (stopped || reconnectTimerRef.current) return;
      const delay = retryDelayRef.current;
      reconnectTimerRef.current = setTimeout(() => {
        reconnectTimerRef.current = null;
        retryDelayRef.current = Math.min(retryDelayRef.current * 2, 20000);
        connect();
      }, delay);
    };

    connect();

    return () => {
      stopped = true;
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      if (heartbeatRef.current) clearInterval(heartbeatRef.current);
      if (scanTimeoutRef.current) clearTimeout(scanTimeoutRef.current);
      if (connectionTimerRef.current) clearTimeout(connectionTimerRef.current);
      reconnectTimerRef.current = null;
      connectionTimerRef.current = null;
      heartbeatRef.current = null;
      if (socketRef.current) {
        socketRef.current.onclose = null;
        socketRef.current.close();
        socketRef.current = null;
      }
    };
  }, []);

  const runBacktest = async () => {
    const market = marketList.find(item => item[0] === backtestSymbol);
    const detector = backtestStrategy === "SMC" ? MODEL_DETECTORS[backtestModel] : backtestStrategy === "ICT" ? ictSignal : null;
    const apaIds = APA_MODULES.map(item => item.id);
    if (backtestStrategy === "SMC" && !detector) { setBacktestError("Selected SMC model is not available for backtesting."); return; }
    if (backtestStrategy === "APA" && !apaIds.includes(backtestModel)) { setBacktestError("Selected APA module is not available for backtesting."); return; }
    const signalEvaluator = backtestStrategy === "APA" ? ({ d1Bars, h4Bars, h1Bars, m15Bars }) => {
      const data = {
        constant: d1Bars, context: h4Bars, mid: h1Bars, entry: h1Bars,
        final: m15Bars, fta: m15Bars, higher: d1Bars
      };
      const signal = apaModuleSignal(backtestModel, data);
      return Boolean(signal && signal.direction === directionalBias(d1Bars));
    } : null;
    setBacktestBusy(true);
    setBacktestError("");
    setBacktestResult(null);
    const counts = { 1440: 180, 240: 360, 60: 700, 15: 1200, 5: Number(backtestDepth) };
    let historySocket;
    try {
      const histories = await new Promise((resolve, reject) => {
        const pending = new Map();
        const collected = {};
        let finished = false;
        const timeout = setTimeout(() => {
          if (!finished) { finished = true; try { historySocket?.close(); } catch {} reject(new Error("Historical data request timed out. Please retry.")); }
        }, 35000);
        const finish = () => {
          if (pending.size || finished) return;
          finished = true; clearTimeout(timeout);
          try { historySocket.close(); } catch {}
          resolve(collected);
        };
        historySocket = new WebSocket(ENDPOINTS[0]);
        historySocket.onerror = () => {
          if (!finished) { finished = true; clearTimeout(timeout); reject(new Error("Could not connect to Deriv historical market data.")); }
        };
        historySocket.onmessage = event => {
          let message;
          try { message = JSON.parse(event.data); } catch { return; }
          const reqId = Number(message.req_id);
          if (!pending.has(reqId)) return;
          const timeframe = pending.get(reqId);
          pending.delete(reqId);
          if (message.error) {
            finished = true; clearTimeout(timeout);
            try { historySocket.close(); } catch {}
            reject(new Error(message.error.message || "Deriv rejected historical candle request."));
            return;
          }
          const raw = message.candles || message.history?.candles;
          if (!Array.isArray(raw)) {
            finished = true; clearTimeout(timeout);
            try { historySocket.close(); } catch {}
            reject(new Error("Deriv returned no candle history for " + TF_LABEL[timeframe] + "."));
            return;
          }
          collected[timeframe] = raw.slice(0, -1).map(c => ({
            epoch: Number(c.epoch), open: Number(c.open), high: Number(c.high), low: Number(c.low), close: Number(c.close)
          })).filter(c => [c.epoch,c.open,c.high,c.low,c.close].every(Number.isFinite)).sort((a,b)=>a.epoch-b.epoch);
          finish();
        };
        historySocket.onopen = () => {
          [1440,240,60,15,5].forEach((timeframe,index) => {
            const reqId = 81000 + index;
            pending.set(reqId,timeframe);
            historySocket.send(JSON.stringify({
              ticks_history: backtestSymbol, adjust_start_time: 1,
              count: counts[timeframe], end: "latest",
              granularity: timeframe * 60, style: "candles", req_id: reqId
            }));
          });
        };
      });
      const result = runWalkForwardBacktest({
        histories, detector, signalEvaluator, strategyMode: backtestStrategy, modelId: backtestModel,
        symbol: backtestSymbol, name: market?.[1] || backtestSymbol, rewardRisk: 2.5
      });
      if (result.error) setBacktestError(result.error);
      else setBacktestResult(result);
    } catch (error) {
      setBacktestError(error.message || "Backtest failed.");
    } finally {
      setBacktestBusy(false);
    }
  };

  const scan = () => {
    const socket = socketRef.current;
    if (!timeframes.length) {
      setResults([{ symbol: "Timeframes", name: "Timeframe selection", status: "WAIT", direction: "WAIT", reason: "Select one or more analysis timeframes before scanning." }]);
      return;
    }
    if (strategyMode === "SMC" && !enabledModels.length) {
      setResults([{ symbol: "Models", name: "Entry model selection", status: "WAIT", direction: "WAIT", reason: "Enable at least one entry model before scanning." }]);
      return;
    }
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      setResults([{ symbol: "Feed", name: "Deriv public data", status: "WAIT", direction: "WAIT", reason: "Live feed is not connected yet. The scanner will reconnect automatically; try again when the status says LIVE DATA CONNECTED." }]);
      return;
    }
    if (scanTimeoutRef.current) clearTimeout(scanTimeoutRef.current);
    pendingRef.current = {};
    candleCacheRef.current = {};
    scanSymbolsRef.current = selected.map(symbol => ({ symbol, name: marketList.find(item => item[0] === symbol)?.[1] || symbol }));
    setBusy(true);
    setScanIncomplete(false);
    setResults([]);
    setApiWarning("");
    setStamp(new Date().toLocaleTimeString());

    const requests = [];
    const requiredApaTimeframes = strategyMode === "APA"
      ? [43200, 10080, 1440, 240, 60, 30, 15, 5, 3]
      : [];
    const requestedTimeframes = [...new Set([1440, 240, 60, 15, 5, ...requiredApaTimeframes])];
    selected.forEach(symbol => {
      const market = marketList.find(item => item[0] === symbol);
      requestedTimeframes.forEach(timeframe => {
        const reqId = ++requestIdRef.current;
        const synthetic = timeframe === 10080 || timeframe === 43200;
        const sourceTimeframe = synthetic ? 1440 : timeframe;
        const request = {
          symbol, name: market ? market[1] : symbol, models: [...enabledModels],
          timeframe, sourceTimeframe, aggregatePeriod: synthetic ? timeframe : null,
          runSmc: strategyMode === "SMC" && !synthetic && [60, 15, 5].includes(timeframe),
          runIct: strategyMode === "ICT" && !synthetic && [60, 15, 5].includes(timeframe), reqId,
          selectedModel: selectedEntryModel
        };
        pendingRef.current[reqId] = request;
        requests.push(request);
      });
    });
    requests.forEach((request, index) => setTimeout(() => {
      if (socket.readyState !== WebSocket.OPEN || !pendingRef.current[request.reqId]) return;
      socket.send(JSON.stringify({
        ticks_history: request.symbol,
        adjust_start_time: 1,
        count: request.sourceTimeframe === 1440 ? 600 : 150,
        end: "latest",
        granularity: request.sourceTimeframe * 60,
        style: "candles",
        req_id: request.reqId
      }));
    }, index * 120));

    scanTimeoutRef.current = setTimeout(() => {
      const remaining = Object.values(pendingRef.current);
      if (remaining.length) {
        setScanIncomplete(true);
        setResults(old => [
          ...old,
          ...remaining.map(item => ({ ...item, timeframeLabel: ({1440:"D1",240:"H4",60:"H1",30:"M30",15:"M15",5:"M5",3:"M3"}[item.timeframe] || "—"), status: "NO RESPONSE", direction: "WAIT", model: "Candle history", reason: "Deriv did not return candle history before the scan timeout. Check the feed and try again." }))
        ]);
        pendingRef.current = {};
      }
      setBusy(false);
      scanTimeoutRef.current = null;
    }, Math.max(45000, requests.length * 120 + 15000));
  };

  const subscribeSelectedTicks = symbols => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    symbols.forEach(symbol => {
      if (tickSubscriptionsRef.current.has(symbol)) return;
      tickSubscriptionsRef.current.add(symbol);
      socket.send(JSON.stringify({ ticks: symbol, subscribe: 1, req_id: ++requestIdRef.current }));
    });
  };

  const toggle = symbol => setSelected(old => {
    if (old.includes(symbol)) return old.filter(item => item !== symbol);
    if (old.length >= 5) return old;
    subscribeSelectedTicks([symbol]);
    return [...old, symbol];
  });

  // Re-evaluate top-down alignment as soon as the D1/H4/H1 histories arrive.
  // SMC results previously bypassed this step and therefore could never qualify.
  const validatedResults = applyTopDownValidation(results, candleCacheRef.current, ticks);
  const strongResults = selectStrongResults(validatedResults, candleCacheRef.current, ticks, tickTimes);
  const visibleResults = strongResults.map(result => {
    const event = findUpcomingNewsRisk(result.symbol, newsRiskEvents);
    return event ? {
      ...result,
      status: "NEWS RISK · WAIT",
      direction: "WAIT",
      reason: `High-impact ${event.currency} event “${event.title}” is within 30 minutes. The setup is held for event risk; reassess after release.`,
      newsRisk: true
    } : result;
  });

  const upload = event => setPics(Array.from(event.target.files || []).slice(0, 2).map(file => ({
    name: file.name, url: URL.createObjectURL(file)
  })));


  return (
    <main className="shell">
      <header>
        <div className="brand"><Radar /><div><b>KYNTRA <i>AI</i></b><small>MARKET INTELLIGENCE</small></div></div>
        <span className={connected ? "online" : "offline"}>
          {connected ? <Wifi size={14} /> : <WifiOff size={14} />} {connectionLabel}
        </span>
      </header>

      <nav className="appNav" aria-label="Main navigation">
        {["Dashboard", "NewsIQ", "Strategy Builder", "Position Size", "Market Heatmap", "PropPass", "Backtest", "Trades", "MT5", "Settings"].map(item => <button key={item} type="button" className={page === item ? "active" : ""} onClick={() => setPage(item)}>{item}</button>)}
      </nav>

      {page === "Dashboard" && <>
      <section className="hero">
        <div><small>SMART MARKET SCANNER</small><h1>Find the setup.<br /><em>Validate the reason.</em></h1>
          <p>Scan Deriv synthetic markets for liquidity sweeps, structure shifts and retest opportunities.</p></div>
        <Radar className="bigRadar" />
      </section>

      <section className="panel">
        <div className="head"><div><h2>Live opportunity scanner</h2><p>Select markets only when needed. AI follows D1 → H4 → H1 → M15 → M5 and publishes at most one strong signal per pair.</p></div><span className="feed">● DERIV PUBLIC DATA</span></div>
        {apiWarning && <div className="notice" role="status"><WifiOff /><span><b>Deriv request warning:</b> {apiWarning} Live tick streaming is active; candle history may need attention.</span></div>}
        <div className="modelPicker">
          <div className="pickerTitle"><b>STRATEGY MODE</b><small>One active strategy</small></div>
          <div className="modelOptions">{["SMC","ICT","APA"].map(mode => <button type="button" key={mode} className={strategyMode===mode ? "modelChip active" : "modelChip"} aria-pressed={strategyMode===mode} onClick={() => {setStrategyMode(mode);setSelectedEntryModel(STRATEGY_MODELS[mode][0].id);setResults([]);}}>{strategyMode===mode ? "✓ " : ""}{mode}</button>)}</div>
          <label className="entryModelSelect"><span>{strategyMode} ENTRY MODEL</span><select value={selectedEntryModel} onChange={event=>{setSelectedEntryModel(event.target.value);setResults([]);}}>{STRATEGY_MODELS[strategyMode].map(model=><option key={model.id} value={model.id}>{model.label}</option>)}</select></label>
          <p>Each strategy runs only its own selected entry model. Switching strategy changes the available model list.</p>
        </div>
        <div className="marketSelectBar">
          <button type="button" className="marketSelectButton" aria-expanded={showMarketPicker} onClick={() => setShowMarketPicker(value => !value)}>
            <span><b>MARKET SELECT</b><small>{selected.length} selected · choose up to 5 markets</small></span><strong>{showMarketPicker ? "CLOSE −" : "SELECT +"}</strong>
          </button>
          <div className="selectedMarkets">
            {selected.length ? selected.map(symbol => <span key={symbol}>{marketList.find(item => item[0] === symbol)?.[1] || symbol}</span>) : <small>No markets selected — tap Market Select.</small>}
          </div>
          {showMarketPicker && <div className="marketPickerPanel">
            <div className="marketTools"><span>Choose up to 5 markets ({selected.length}/5)</span><button type="button" onClick={() => setSelected([])}>Clear selection</button></div>
            <div className="markets">
              {marketList.map(market => <button type="button" className={selected.includes(market[0]) ? "market chosen" : "market"} key={market[0]} aria-pressed={selected.includes(market[0])} disabled={!selected.includes(market[0]) && selected.length >= 5} onClick={() => toggle(market[0])}>
                <span>{market[1]}</span><b>{ticks[market[0]] ?? "—"}</b>
              </button>)}
            </div>
          </div>}
        </div>
        <div className="feedMeta"><span><i className={connected ? "pulseDot" : "pulseDot muted"} /> {connected ? "Streaming live quotes" : "Waiting for feed"}</span><span>{lastTickAt ? "Last tick " + lastTickAt : "No tick received yet"}</span></div>
        <div className="timeframePicker">
          <span>SELECTED STRATEGY</span>
          <div className="timeChip active">{strategyMode} ONLY</div>
          <small>{strategyMode==="APA" ? "APA weekly and monthly cycles are evaluated independently." : strategyMode==="ICT" ? "ICT liquidity raid → displacement MSS → FVG and OTE retracement." : "SMC liquidity and structure models are evaluated independently."}</small>
        </div>
        <div className="timeframePicker">
          <span>MULTI-TIMEFRAME EXECUTION · FIXED SEQUENCE</span>
          <div className="timeChip active">D1 BIAS → H4 STRUCTURE → H1 MODEL → M15 CONFIRM → M5 ENTRY</div>
          <small>Fixed sequence: D1 bias → H4 structure → H1 model → M15 refinement → select the strongest single H4/H1 POI → wait for a completed M5 MSS in the same direction → entry. No M5 MSS, no entry signal.</small>
        </div>
        <div className="controls">
          <button className="scan" disabled={busy || !selected.length || !timeframes.length} onClick={scan}>
            {busy ? <RefreshCw className="spin" /> : <Search />}{busy ? "AI SCANNING…" : "AI SCAN"}
          </button>
        </div>
        <div className="notice"><ShieldCheck /><span><b>News event guard:</b> high-impact scheduled releases within 30 minutes place matching FX and USD-linked markets on NEWS RISK · WAIT. Synthetic indices are not currency-matched. Calendar status: {newsRiskUpdated || "Loading"}.</span></div>
        <div className="resultHead"><b>ONE STRONG SIGNAL PER PAIR · {visibleResults.length}</b><small>{stamp ? "Last scan " + stamp : "Not scanned yet"}</small></div>
        {!visibleResults.length ? <div className="empty"><Radar /><b>{busy ? "Scanning selected markets…" : scanIncomplete ? "SCAN INCOMPLETE" : "NO STRONG SETUP FOUND"}</b><span>{busy ? "Waiting for the required candle histories and confirmations." : scanIncomplete ? "Some candle-history requests failed or timed out. Results shown may be partial; reconnect and scan again." : "Only one strongest signal per pair is shown. D1 bias, H4 structure, H1 entry model, M15 refinement and M5 entry must all agree. The final signal must also pass independent model confirmation, fresh live-price validation, strength score of at least 45/100 and minimum 1:2.5 risk-to-reward."}</span></div> :
          <div className="results">{visibleResults.map((result, index) => <article className="result" key={result.symbol + "-" + result.timeframe + "-" + (result.cycle || "smc") + "-" + (result.modelId || index)}>
            <div className="resultHead"><b>{result.name || result.symbol}</b><strong className={result.status.includes("STRONG SIGNAL") || result.status === "STRONG CANDIDATE" || result.status === "SETUP FOUND" ? "good" : "wait"}>{result.status}</strong></div>
            <small>{result.symbol} · {result.topDownSummary || "Higher-timeframe alignment pending"} · {result.timeframeLabel || "—"} · {result.model || "Market feed"}</small>
            <h3>{result.direction} · Entry {result.entryPrice ?? result.price ?? "—"}</h3>{result.entryMode === "CONFIRMED RE-ENTRY" && <div className="resultMeta"><b>CONFIRMED RE-ENTRY</b> · {result.reentryReason}</div>}<p>{result.reason}</p>
            {result.dailyPath && <div className="resultMeta"><b>Daily path:</b> From {result.dailyPath.from} → To {result.dailyPath.to}. <small>{result.dailyPath.location}</small></div>}
            {result.retracementPOI && <div className="resultMeta"><b>Retracement POI:</b> {result.retracementPOI.timeframe || "H4/H1"} · {result.retracementPOI.type || "Awaiting zone"} · {result.retracementPOI.status}. {result.retracementPOI.reason}</div>}
            {result.confirmationModels && <div className="resultMeta"><b>Confirmations:</b> {result.confirmationModels.join(" + ")}</div>}
            {result.strengthScore !== undefined && <div className="resultMeta"><b>Strength score:</b> {result.strengthScore}/100 · {result.strengthLabel}</div>}
            {result.stopLoss !== undefined && <div className="resultMeta"><b>Stop loss:</b> {result.stopLoss}</div>}
            {result.takeProfit !== undefined && <div className="resultMeta"><b>{result.targetPoolType || "Swing liquidity"} · {result.targetLiquidity === "buy-side" ? "Buy-side" : "Sell-side"} ({result.targetTimeframe}):</b> {result.takeProfit}</div>}
            {result.riskReward && <div className="resultMeta"><b>Risk : Reward</b> {result.riskReward}</div>}{result.targetReason && <div className="resultMeta"><small>{result.targetReason}</small></div>}
            {result.trigger && <aside><b>Next confirmation:</b> {result.trigger}</aside>}
            {result.zone && <div className="resultMeta"><small>Model zone: {result.zone[0]} – {result.zone[1]}</small></div>}
            {result.trendline && <div className="resultMeta"><b>{result.trendline}:</b> {result.trendlinePrice}</div>}
            {result.liquidityConfluence && <div className="resultMeta"><b>Liquidity confluence:</b> {result.liquidityConfluence}{result.liquidityTouches ? ` · ${result.liquidityTouches} touches` : ""}</div>}
            {result.invalidation !== undefined && <div className="resultMeta invalidationX"><b>✕ {result.invalidationLabel || "INVALIDATION X"}:</b> {result.invalidation}<small>{result.invalidationReason || "A completed candle crossing this structural level invalidates the setup."}</small></div>}
          </article>)}</div>}
        <div className="notice"><ShieldCheck /><span><b>Strict validation:</b> this scanner does not call a pattern VALID. Individual APA/SMC pattern detections are diagnostics only, never entry signals. Every published signal must pass D1 bias, H4 structure, H1 model, M15 refinement, the strongest single H4/H1 POI retest, and a completed same-direction M5 MSS. One strongest signal maximum per market; otherwise WAIT.</span></div>
      </section>



      </>}

      {page === "Strategy Builder" && <StrategyBuilder />}
      {page === "Position Size" && <PositionSizeCalculator />}
      {page === "Market Heatmap" && <MarketHeatmap markets={selected.map(symbol => marketList.find(item => item[0] === symbol)).filter(Boolean)} ticks={ticks} results={results} connected={connected} />}
      {page === "PropPass" && <PropPass />}
      {page === "NewsIQ" && <NewsIQ />}

      {page === "Backtest" && <section className="panel pagePanel">
        <div className="head"><div><h2>Historical backtesting engine</h2><p>Strategy-specific walk-forward testing with Deriv historical candles. Each run is isolated to the selected SMC, ICT or APA mode. No live orders are placed.</p></div><Search /></div>
        <div className="controls backtestControls">
          <label>Market<select value={backtestSymbol} onChange={e=>setBacktestSymbol(e.target.value)}>{marketList.map(item=><option key={item[0]} value={item[0]}>{item[1]} · {item[0]}</option>)}</select></label>
          <label>Strategy<select value={backtestStrategy} onChange={e=>{setBacktestStrategy(e.target.value);setBacktestModel(e.target.value==="SMC"?"sweep_mss_fvg":e.target.value==="ICT"?"ict_raid_mss_fvg_ote":"apa-shift");setBacktestResult(null);setBacktestError("");}}><option value="SMC">SMC</option><option value="ICT">ICT</option><option value="APA">APA</option></select></label>
          <label>{backtestStrategy} model<select value={backtestModel} onChange={e=>setBacktestModel(e.target.value)}>{(backtestStrategy==="SMC"?SMC_MODELS:backtestStrategy==="APA"?APA_MODULES:[{id:"ict_raid_mss_fvg_ote",label:"Liquidity Raid + MSS + FVG + OTE"}]).map(item=><option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
          <label>M5 history<select value={backtestDepth} onChange={e=>setBacktestDepth(e.target.value)}><option value="1000">1,000 candles</option><option value="2000">2,000 candles</option><option value="3000">3,000 candles</option></select></label>
        </div>
        <div className="notice"><ShieldCheck /><span><b>Test rules:</b> D1 bias → H4 structure → H1 model → M15 confirmation → strongest single H4/H1 POI → POI retest → completed M5 MSS → next M5 open entry. Stop uses the MSS candle invalidation; target is 1:2.5. If stop and target touch in the same candle, the test counts the stop first.</span></div>
        <button className="scan" type="button" disabled={backtestBusy} onClick={runBacktest}>{backtestBusy ? <RefreshCw className="spin"/> : <Search/>}{backtestBusy ? "LOADING HISTORY & TESTING…" : "RUN BACKTEST"}</button>
        {backtestError && <div className="notice" role="alert">{backtestError}</div>}
        {backtestResult && <>
          <div className="resultHead"><b>BACKTEST RESULTS · {backtestResult.symbol}</b><small>{backtestResult.candles} M5 candles</small></div>
          <div className="backtestStats">
            <div><small>Win rate</small><b>{backtestResult.winRate}%</b></div>
            <div><small>Net result</small><b>{backtestResult.netR}R</b></div>
            <div><small>Total trades</small><b>{backtestResult.totalTrades}</b></div>
            <div><small>Profit factor</small><b>{backtestResult.profitFactor}</b></div>
            <div><small>Max drawdown</small><b>{backtestResult.maxDrawdownR}R</b></div>
            <div><small>Wins / losses</small><b>{backtestResult.wins} / {backtestResult.losses}</b></div>
          </div>
          <p className="analysisHint">Model: {(backtestResult.strategyMode==="SMC"?SMC_MODELS:backtestResult.strategyMode==="APA"?APA_MODULES:[{id:"ict_raid_mss_fvg_ote",label:"Liquidity Raid + MSS + FVG + OTE"}]).find(item=>item.id===backtestResult.modelId)?.label || backtestResult.modelId} · Period: {new Date(backtestResult.periodStart).toLocaleDateString()} – {new Date(backtestResult.periodEnd).toLocaleDateString()} · Fixed 1:{backtestResult.rewardRisk} target. Open trades: {backtestResult.openTrades}. Historical results do not predict future performance.</p>
          <div className="resultHead"><b>TRADE LOG</b><small>{backtestResult.trades.length} records</small></div>
          {backtestResult.trades.length ? <div className="results">{backtestResult.trades.map(trade=><article className="result" key={trade.id}>
            <div className="resultHead"><b>#{trade.id} · {trade.direction}</b><strong className={trade.outcome==="WIN"?"good":trade.outcome==="LOSS"?"bad":"wait"}>{trade.outcome} · {trade.pnlR}R</strong></div>
            <small>{trade.poiTimeframe} {trade.poiType} · M5 MSS {new Date(trade.mssTime).toLocaleTimeString()} · Entry {trade.entry} · SL {trade.stopLoss} · TP {trade.takeProfit} · Exit {trade.exit}</small>
            <p>{new Date(trade.entryTime).toLocaleString()} → {new Date(trade.exitTime).toLocaleString()}</p>
          </article>)}</div> : <div className="empty"><b>No qualifying trades found</b><span>Try another model or a larger history window.</span></div>}
        </>}
      </section>}

      {page === "Trades" && <section className="panel pagePanel">
        <div className="head"><div><h2>Trades & approvals</h2><p>Review a strong scanner setup before sending it to MT5.</p></div><ShieldCheck /></div>
        {!session?.user && <div className="notice">Preparing your private guest session. Trade approvals unlock when the secure connection is ready.</div>}
        {authMessage && <div className="notice" role="status">{authMessage}</div>}
        {tradeActionMessage && <div className="notice">{tradeActionMessage}</div>}
        <div className="result">
          <b>Demo execution limit</b>
          <p>Only an ONLINE demo terminal can receive commands in this beta. Every order requires your approval. Maximum volume is 0.01 lots.</p>
          <label>Order volume (lots)</label>
          <input type="number" min="0.001" max="0.01" step="0.001" value={mt5Volume} onChange={e => setMt5Volume(e.target.value)} />
        </div>
        {visibleResults.length ? visibleResults.map((result, index) => <article className="result" key={result.symbol + index}>
          <b>{result.name || result.symbol} · {result.direction}</b>
          <p>{result.status} · {result.riskReward || "Risk targets not available"}</p>
          <small>Entry {result.entryPrice} · SL {result.stopLoss} · TP {result.takeProfit}</small>
          <button className="scan" type="button" disabled={result.newsRisk || !result.stopLoss || !result.takeProfit} onClick={() => queueSignalForMt5(result)}>QUEUE FOR MT5 APPROVAL</button>
        </article>) : <div className="empty"><Radar /><b>No strong signal available</b><span>Run a scan on Dashboard. Only validated signals with stop loss and take profit can be queued.</span></div>}
        <div className="resultHead"><b>MT5 COMMANDS</b><small>{mt5Commands.length} recent</small></div>
        {mt5Commands.length ? mt5Commands.map(command => <article className="result" key={command.id}>
          <b>{command.symbol} · {command.side} · {command.volume} lots</b>
          <p>SL {command.stop_loss} · TP {command.take_profit} · <strong>{command.status.toUpperCase()}</strong></p>
          {command.broker_ticket && <small>Broker ticket: {command.broker_ticket}</small>}
          {command.execution_result?.message && <small>{command.execution_result.message}</small>}
          {command.status === "awaiting_approval" && <div className="commandActions"><button type="button" className="scan" onClick={() => approveMt5Command(command.id)}>APPROVE & SEND</button><button type="button" className="textButton" onClick={() => rejectMt5Command(command.id)}>Reject</button></div>}
        </article>) : <p>No MT5 commands queued yet.</p>}
      </section>}

      {page === "MT5" && <section className="panel pagePanel">
        <div className="head"><div><h2>MT5 execution bridge</h2><p>Connect the MT5 desktop terminal running on your VPS.</p></div><Wifi /></div>
        {!session?.user && <div className="notice">Preparing a private guest connection for this browser. No email or password is required.</div>}
        {authMessage && <div className="notice" role="status">{authMessage}</div>}
        <div className="notice"><ShieldCheck /><span><b>Secure setup:</b> Your MT5 password stays inside the MT5 terminal. KYNTRA uses a separate bridge token. Only commands you approve in KYNTRA are delivered to the EA.</span></div>
        <div className="result">
          <b>Step 1 · Create a terminal token</b>
          <p>Generate a one-time token for your VPS Expert Advisor.</p>
          <button className="scan" type="button" disabled={mt5Busy || authLoading || !session?.user} onClick={connectMt5Terminal}>{mt5Busy ? "CREATING…" : authLoading || !session?.user ? "PREPARING SECURE CONNECTION…" : "GENERATE MT5 BRIDGE TOKEN"}</button>
          {bridgeToken && <div className="tokenBox"><b>Copy this token now — it is shown once.</b><code>{bridgeToken}</code><button type="button" onClick={() => navigator.clipboard.writeText(bridgeToken)}>COPY TOKEN</button></div>}
        </div>
        <div className="result">
          <b>Step 2 · Install the EA on your VPS</b>
          <p>Download the KYNTRA EA, open MetaEditor in MT5, copy it into MQL5/Experts, compile it, then attach it to a chart.</p>
          <a className="downloadLink" href="https://raw.githubusercontent.com/ammakebi-hub/pipnex-ai/main/mt5/Pipnex_MT5_Bridge_EA.mq5" target="_blank" rel="noreferrer">Download KYNTRA_MT5_Bridge_EA.mq5</a>
          <p>In MT5: Tools → Options → Expert Advisors → enable WebRequest and add:</p>
          <code>https://bqzrpsrnbtryjotzqshh.supabase.co</code>
          <p>Paste the token into the EA input <b>BridgeToken</b>. Keep <b>AllowExecution = false</b> until demo testing is complete.</p>
        </div>
        <div className="result">
          <b>Step 3 · Terminal status</b>
          {mt5Terminals.length ? mt5Terminals.map(t => <div className="terminalRow" key={t.id}>
            <strong>{t.label}</strong><span>{t.status === "online" ? "● ONLINE" : "○ " + t.status.toUpperCase()}</span>
            <small>{t.broker_server || "Waiting for MT5 heartbeat"} · {t.login_masked || "Account not reported"} · {t.is_demo ? "Demo" : "Live"}</small>
            {t.account_snapshot?.balance !== undefined && <small>Balance {t.account_snapshot.balance} {t.account_currency || ""} · Equity {t.account_snapshot.equity} · Free margin {t.account_snapshot.free_margin}</small>}
            <small>Last heartbeat: {t.last_seen_at ? new Date(t.last_seen_at).toLocaleString() : "Not received"}</small>
          </div>) : <p>No MT5 terminal registered yet.</p>}
        </div>
        <div className="notice"><ShieldCheck /><span><b>Execution safety:</b> the EA starts with execution disabled and has a 0.01-lot ceiling. Use a demo account first. A terminal is not connected until its heartbeat appears ONLINE.</span></div>
      </section>}

      {page === "Settings" && <section className="panel pagePanel">
        <div className="head"><div><h2>Settings</h2><p>Current scanner configuration.</p></div><RefreshCw /></div>
        <div className="resultMeta"><b>Markets selected:</b> {selected.length} / {MARKETS.length}</div>
        <div className="resultMeta"><b>Selected strategy:</b> {strategyMode}</div>
        <div className="resultMeta"><b>Entry timeframes:</b> {timeframes.map(tf => TF_LABEL[tf]).join(", ") || "None"}</div>
        <div className="resultMeta"><b>Selected strategy:</b> {strategyMode}</div>
        <p>Change the active strategy from the Dashboard scanner controls. Only SMC, ICT or APA runs at a time.</p>
        <button type="button" className="scan" onClick={() => setPage("Dashboard")}>OPEN DASHBOARD SETTINGS</button>
      </section>}
      <footer>KYNTRA AI · PUBLIC SCANNER <span>Private guest identity · own MT5 terminal · explicit trade approval</span></footer>
    </main>
  );
}
