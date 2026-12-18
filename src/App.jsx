import React, { useEffect, useRef, useState } from "react";
import { createClient } from "@supabase/supabase-js";
import { Wifi, WifiOff, Search, RefreshCw, Upload, Radar, ShieldCheck } from "lucide-react";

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

const ENTRY_MODELS = [
  { id: "sweep", label: "Liquidity sweep" },
  { id: "trendline", label: "Trendline liquidity" },
  { id: "structure", label: "BOS / MSS" },
  { id: "fvg", label: "Fair value gap" },
  { id: "orderblock", label: "Order block" },
  { id: "retest", label: "Break & retest" }
];
const WAIT = (model, reason) => ({ model, status: "WAIT", direction: "WAIT", reason });

const TF_LABEL = { 43200: "MN1", 10080: "W1", 1440: "D1", 240: "H4", 60: "H1", 30: "M30", 15: "M15", 5: "M5", 3: "M3" };
const APA_MODULES = [
  { id: "apa-shift", label: "APA · Shift Entry Module" },
  { id: "apa-flip1", label: "APA · Flip Entry Module Type 1" },
  { id: "apa-flip2", label: "APA · Flip Entry Module Type 2" },
  { id: "apa-fta", label: "APA · FTA Entry Module" },
  { id: "apa-liquidity", label: "APA · Liquidity Engineering Entry Module" }
];

function aggregateCandles(candles, period) {
  const groups = new Map();
  for (const candle of candles) {
    if (!Number.isFinite(candle.epoch)) continue;
    const date = new Date(candle.epoch * 1000);
    let key;
    if (period === 10080) {
      const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
      const weekday = (day.getUTCDay() + 6) % 7;
      day.setUTCDate(day.getUTCDate() - weekday);
      key = Math.floor(day.getTime() / 1000);
    } else {
      key = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) / 1000;
    }
    const current = groups.get(key);
    if (!current) groups.set(key, { epoch: key, open: candle.open, high: candle.high, low: candle.low, close: candle.close });
    else {
      current.high = Math.max(current.high, candle.high);
      current.low = Math.min(current.low, candle.low);
      current.close = candle.close;
    }
  }
  return [...groups.values()].sort((a, b) => a.epoch - b.epoch);
}

function directionalBias(candles) {
  if (!candles || candles.length < 12) return null;
  const recent = candles.slice(-12), last = recent.at(-1);
  const prior = recent.slice(0, -1);
  const high = Math.max(...prior.map(c => c.high)), low = Math.min(...prior.map(c => c.low));
  if (last.close > high && last.close > last.open) return "BUY";
  if (last.close < low && last.close < last.open) return "SELL";
  const first = recent[0];
  if (last.close > first.close && last.close > last.open) return "BUY";
  if (last.close < first.close && last.close < last.open) return "SELL";
  return null;
}

// Source-aligned APA logic: only explicit module confirmations qualify.
function apaPivots(c) {
  const highs=[], lows=[];
  for(let i=2;i<c.length-2;i++){
    if(c[i].high>c[i-1].high&&c[i].high>c[i-2].high&&c[i].high>=c[i+1].high&&c[i].high>=c[i+2].high) highs.push({i,p:c[i].high});
    if(c[i].low<c[i-1].low&&c[i].low<c[i-2].low&&c[i].low<=c[i+1].low&&c[i].low<=c[i+2].low) lows.push({i,p:c[i].low});
  }
  return {highs,lows};
}
function apaShift(c){
  if(!c||c.length<12)return null;
  const p=apaPivots(c), last=c.at(-1), h=p.highs.filter(x=>x.i<c.length-1).at(-1), l=p.lows.filter(x=>x.i<c.length-1).at(-1);
  if(h&&last.close>h.p&&last.close>last.open){const origin=[...c.slice(h.i,-1)].reverse().find(x=>x.close<x.open);return {direction:"BUY",formation:origin?[origin.low,origin.high]:[h.p,last.low],invalidation:origin?.low??last.low};}
  if(l&&last.close<l.p&&last.close<last.open){const origin=[...c.slice(l.i,-1)].reverse().find(x=>x.close>x.open);return {direction:"SELL",formation:origin?[origin.low,origin.high]:[last.high,l.p],invalidation:origin?.high??last.high};}
  return null;
}
function apaZoneTouched(c,zone){return !!(c?.length&&zone&&c.slice(-8).some(x=>x.low<=Math.max(...zone)&&x.high>=Math.min(...zone)));}
function apaLE(c){
  if(!c||c.length<20)return null;
  const last=c.at(-1), prior=c.slice(-16,-1), hi=Math.max(...prior.map(x=>x.high)), lo=Math.min(...prior.map(x=>x.low)), p=apaPivots(c);
  const sh=p.highs.filter(x=>x.i<c.length-1).at(-1), sl=p.lows.filter(x=>x.i<c.length-1).at(-1);
  const body=Math.abs(last.close-last.open), range=Math.max(last.high-last.low,Number.EPSILON);
  if(last.low<lo&&last.close>lo&&last.close>last.open&&body/range>=.35&&sh&&last.close>sh.p)return {direction:"BUY",sweepExtreme:last.low};
  if(last.high>hi&&last.close<hi&&last.close<last.open&&body/range>=.35&&sl&&last.close<sl.p)return {direction:"SELL",sweepExtreme:last.high};
  return null;
}
function apaFlip(c,multi){
  if(!c||c.length<40)return null;
  const p=apaPivots(c), last=c.at(-1), avg=c.slice(-20).reduce((v,x)=>v+x.high-x.low,0)/20, tol=Math.max(avg*.08,Math.abs(last.close)*.00005);
  for(const side of ["highs","lows"]){
    const pts=p[side];
    for(let i=pts.length-1;i>=0;i--){
      const cluster=pts.filter(x=>Math.abs(x.p-pts[i].p)<=tol);
      if(cluster.length<3)continue;
      const level=cluster.reduce((v,x)=>v+x.p,0)/cluster.length, broken=side==="highs"?last.close>level:last.close<level;
      if(!broken)continue;
      const structure=c.slice(Math.max(0,cluster.at(-1).i+1),-1);
      if(multi?structure.length<2:structure.length!==1)continue;
      const zone=multi?structure.slice(-4):structure;
      return {direction:side==="highs"?"BUY":"SELL",zone:[Math.min(...zone.map(x=>x.low)),Math.max(...zone.map(x=>x.high))],invalidation:side==="highs"?Math.min(...zone.map(x=>x.low)):Math.max(...zone.map(x=>x.high))};
    }
  }
  return null;
}
// SMC confirmation layer for provisional APA structure candidates.
// This does not redefine original APA: it requires a completed liquidity raid,
// displacement/MSS and a fresh three-candle imbalance before a candidate can publish.
function confirmApaWithSmc(c,direction){
  if(!c||c.length<25)return null;
  const last=c.at(-1), prior=c.slice(-21,-1);
  const priorHigh=Math.max(...prior.map(x=>x.high));
  const priorLow=Math.min(...prior.map(x=>x.low));
  const pivots=apaPivots(c);
  const swingHigh=pivots.highs.filter(x=>x.i<c.length-1).at(-1);
  const swingLow=pivots.lows.filter(x=>x.i<c.length-1).at(-1);
  const range=Math.max(last.high-last.low,Number.EPSILON);
  const displacement=Math.abs(last.close-last.open)/range>=0.5;
  const recent=c.slice(-6);
  let imbalance=null;
  for(let i=recent.length-1;i>=2;i--){
    const a=recent[i-2],z=recent[i];
    if(direction==="BUY"&&z.low>a.high){imbalance=[a.high,z.low];break;}
    if(direction==="SELL"&&z.high<a.low){imbalance=[z.high,a.low];break;}
  }
  if(direction==="BUY"){
    if(!(last.low<priorLow&&last.close>priorLow&&last.close>last.open&&displacement&&swingHigh&&last.close>swingHigh.p&&imbalance))return null;
    return {label:"SMC sweep + bullish MSS + FVG",zone:imbalance,extreme:last.low};
  }
  if(direction==="SELL"){
    if(!(last.high>priorHigh&&last.close<priorHigh&&last.close<last.open&&displacement&&swingLow&&last.close<swingLow.p&&imbalance))return null;
    return {label:"SMC sweep + bearish MSS + FVG",zone:imbalance,extreme:last.high};
  }
  return null;
}

function apaModuleSignal(id,d){
  if(id==="apa-shift"){
    const area=apaShift(d.constant); if(!area||!apaZoneTouched(d.context,area.formation))return null;
    const shift=apaShift(d.context), refine=apaShift(d.final);
    if(!shift||!refine||shift.direction!==area.direction||refine.direction!==area.direction||!apaZoneTouched(d.final,shift.formation))return null;
    return {direction:area.direction,invalidation:shift.invalidation,zone:shift.formation,reason:"Constant-timeframe AOL retest followed by a situational market shift that creates a new formation, refined on the lower timeframe."};
  }
  if(id==="apa-flip1"){
    const flip=apaFlip(d.context,false), le=apaLE(d.mid);
    if(!flip||!le||le.direction!==flip.direction)return null;
    return {direction:flip.direction,invalidation:le.sweepExtreme,zone:flip.zone,reason:"H4-or-higher flip level with more than two touches broke; its single-candle pre-break structure is confirmed by liquidity consumption/engineering."};
  }
  if(id==="apa-flip2"){
    const flip=apaFlip(d.context,true); if(!flip||!d.higher?.length)return null;
    if(!d.higher.some(x=>x.low<=flip.zone[1]&&x.high>=flip.zone[0]))return null;
    return {direction:flip.direction,invalidation:flip.invalidation,zone:flip.zone,reason:"H4-or-higher flip level and multi-candle structure confirmed by wick overlap on the next higher timeframe."};
  }
  if(id==="apa-fta"){
    const shift=apaShift(d.entry), fta=apaShift(d.fta);
    if(!shift||!fta||shift.direction!==fta.direction)return null;
    return {direction:shift.direction,invalidation:shift.invalidation,zone:shift.formation,reason:"Trading-cycle timeframe formed a market shift and its FTA timeframe also confirmed a full shift in the same direction."};
  }
  if(id==="apa-liquidity"){
    const area=apaShift(d.constant); if(!area||!apaZoneTouched(d.context,area.formation))return null;
    const first=apaLE(d.context), second=apaLE(d.mid);
    if(!first||!second||first.direction!==area.direction||second.direction!==area.direction)return null;
    return {direction:area.direction,invalidation:second.sweepExtreme,zone:area.formation,reason:"Constant-timeframe AOL was tapped; liquidity engineering was confirmed on both coordinated situational timeframes with thrust/re-entry and a structural sweep extreme."};
  }
  return null;
}
function evaluateApaCycles(candleMap,symbol,name){
  const out=[], cycles=[
    {label:"APA Weekly Cycle",biasTf:10080,contextTf:240,midTf:30,entryTf:5,finalTf:3,ftaTf:1440,higherTf:1440,fta:[1440,60]},
    {label:"APA Monthly Cycle",biasTf:43200,contextTf:1440,midTf:60,entryTf:15,finalTf:3,ftaTf:10080,higherTf:10080,fta:[10080,240]}
  ];
  for(const cycle of cycles){
    const bias=directionalBias(candleMap[cycle.biasTf]);
    if(!bias||directionalBias(candleMap[cycle.contextTf])!==bias||directionalBias(candleMap[cycle.midTf])!==bias)continue;
    if(cycle.fta.some(tf=>{const b=directionalBias(candleMap[tf]);return b&&b!==bias;}))continue;
    const data={constant:candleMap[cycle.biasTf],context:candleMap[cycle.contextTf],mid:candleMap[cycle.midTf],entry:candleMap[60],final:candleMap[cycle.finalTf],fta:candleMap[cycle.ftaTf],higher:candleMap[cycle.higherTf]};
    if(!data.entry||!data.final)continue;
    for(const module of APA_MODULES){
      const sig=apaModuleSignal(module.id,data);
      if(!sig||sig.direction!==bias||!Number.isFinite(sig.invalidation))continue;
      const smc=confirmApaWithSmc(data.final,sig.direction);
      if(!smc)continue;
      out.push({symbol,name,model:module.label,modelId:module.id,cycle:cycle.label,timeframeLabel:TF_LABEL[cycle.finalTf],timeframe:cycle.finalTf,direction:bias,status:"STRONG CANDIDATE",reason:sig.reason+" SMC confirmation: "+smc.label+". Cycle bias is aligned and no opposing FTA bias was detected. APA pattern geometry remains a provisional automated interpretation.",trigger:"APA structure candidate passed a lower-timeframe SMC sweep, displacement/MSS and FVG check. Verify the original APA formation visually before execution.",price:data.final.at(-1).close,entryCandle:data.final.at(-1),invalidation:sig.invalidation,invalidationLabel:"STRUCTURAL INVALIDATION X",invalidationReason:"The setup is invalid if price breaches the marked structural sweep extreme or APA formation boundary.",zone:sig.zone,smcConfirmation:smc.label,smcZone:smc.zone});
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

const MODEL_DETECTORS = { sweep: detectLiquiditySweep, trendline: detectTrendlineLiquidity, structure: detectStructure, fvg: detectFVG, orderblock: detectOrderBlock, retest: detectRetest };
function inspectModels(candles, enabledModels) {
  return enabledModels.map(id => {
    const definition = ENTRY_MODELS.find(item => item.id === id);
    const detector = MODEL_DETECTORS[id];
    const result = detector ? detector(candles) : WAIT(definition?.label || id, "Detector unavailable.");
    return { ...result, modelId: id };
  });
}

function applyTopDownValidation(results, candleCache) {
  return results.map(item => {
    const entryTimeframe = item.timeframe || (item.timeframeLabel === "M3" ? 3 : item.timeframeLabel === "M5" ? 5 : item.timeframeLabel === "M15" ? 15 : null);
    if (![15, 5, 3].includes(entryTimeframe)) return item;
    const candles = candleCache[item.symbol] || {};
    const d1 = directionalBias(candles[1440]);
    const h4 = directionalBias(candles[240]);
    const h1 = directionalBias(candles[60]);
    const aligned = Boolean(d1 && h4 && h1 && d1 === h4 && h4 === h1 && d1 === item.direction);
    return { ...item, timeframe: entryTimeframe, topDownAligned: aligned, topDownBias: d1 && d1 === h4 && h4 === h1 ? d1 : null, topDownSummary: `D1 ${d1 || "NEUTRAL"} → H4 ${h4 || "NEUTRAL"} → H1 ${h1 || "NEUTRAL"}` };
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
  const stop = Number(item.invalidation);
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
  const apa = results.filter(item => item.status === "STRONG CANDIDATE" && item.topDownAligned);
  const apaGroups = new Map();
  for (const item of apa) {
    const key = [item.symbol, item.cycle, item.direction].join("|");
    if (!apaGroups.has(key)) apaGroups.set(key, []);
    apaGroups.get(key).push(item);
  }
  for (const group of apaGroups.values()) {
    const base = group[0];
    const targeted = withRiskTargets(base, candleCache, liveQuotes, quoteTimes);
    if (!targeted) continue;
    candidates.push({
      ...targeted,
      status: "STRONG SIGNAL",
      confirmationModels: [...new Set(group.map(item => item.model || item.modelId))],
      modelCount: new Set(group.map(item => item.modelId || item.model)).size,
      reason: group.map(item => item.reason).join(" ") + " APA modules agree within the same top-down cycle."
    });
  }

  const smc = results.filter(item => item.status === "SETUP FOUND" && [15, 5, 3].includes(item.timeframe) && item.topDownAligned);
  const groups = new Map();
  for (const item of smc) {
    const key = [item.symbol, item.timeframe, item.direction].join("|");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  for (const group of groups.values()) {
    const directions = new Set(group.map(item => item.direction));
    const uniqueModels = [...new Set(group.map(item => item.modelId || item.model))];
    // Require at least two independent SMC models to agree on the same symbol, timeframe and direction.
    if (directions.size !== 1 || uniqueModels.length < 2) continue;
    const base = group.find(item => item.modelId === "trendline") || group[0];
    const targeted = withRiskTargets(base, candleCache, liveQuotes, quoteTimes);
    if (!targeted) continue;
    candidates.push({
      ...targeted,
      status: "ONE STRONG SIGNAL",
      confirmationModels: uniqueModels,
      modelCount: uniqueModels.length,
      reason: group.map(item => item.reason).join(" ") + " Independent SMC models agree on direction and entry timeframe."
    });
  }

  const ranked = candidates.map(item => {
    const rr = Number(item.riskReward) || 0;
    const touches = Number(item.targetTouches) || 0;
    const confluence = item.liquidityConfluence ? 1 : 0;
    const displacement = Number(item.displacementRatio) || 0;
    const score = item.modelCount * 12 + Math.min(rr, 6) * 5 + Math.min(touches, 4) * 2 + confluence * 5 + displacement * 4;
    return { ...item, strengthScore: Math.round(score), strengthLabel: score >= 65 ? "VERY STRONG" : score >= 45 ? "STRONG" : "QUALIFIED" };
  });
  ranked.sort((a, b) => b.strengthScore - a.strengthScore);
  // Publish at most one signal per symbol, ranked strongest first, with a hard cap of five.
  const uniqueSymbols = new Set();
  return ranked.filter(item => {
    if (uniqueSymbols.has(item.symbol)) return false;
    uniqueSymbols.add(item.symbol);
    return true;
  }).slice(0, 5);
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
  const [selected, setSelected] = useState(MARKETS.map(([symbol]) => symbol));
  const [enabledModels, setEnabledModels] = useState(ENTRY_MODELS.map(model => model.id));
  const [timeframes, setTimeframes] = useState([15, 5, 3]);
  const [apaEnabled, setApaEnabled] = useState(true);
  const [results, setResults] = useState([]);
  const [ticks, setTicks] = useState({});
  const [tickTimes, setTickTimes] = useState({});
  const [busy, setBusy] = useState(false);
  const [scanIncomplete, setScanIncomplete] = useState(false);
  const [stamp, setStamp] = useState("");
  const [apiWarning, setApiWarning] = useState("");
  const [lastTickAt, setLastTickAt] = useState("");
  const [pics, setPics] = useState([]);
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
  const apaEnabledRef = useRef(apaEnabled);
  apaEnabledRef.current = apaEnabled;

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
        emailRedirectTo: "https://baabc8bd.pipnex-ai.pages.dev/"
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
      options: { redirectTo: "https://baabc8bd.pipnex-ai.pages.dev/" }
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
        emailRedirectTo: "https://baabc8bd.pipnex-ai.pages.dev/"
      }
    });
    setAuthLoading(false);
    setAuthMessage(error ? error.message : "A new sign-in code has been requested. Check your inbox.");
  };

  const queueSignalForMt5 = async (signal) => {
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
      setConnectionLabel("CONNECTING · DERIV PUBLIC FEED " + (endpointIndexRef.current + 1) + "/2");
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
        // Subscribe to live ticks for all supported markets; no account token is needed.
        MARKETS.forEach(([symbol], index) => socket.send(JSON.stringify({ ticks: symbol, subscribe: 1, req_id: 5000 + index })));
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
            if (!symbolStillPending && apaEnabledRef.current) {
              const apaResults = evaluateApaCycles(candleCacheRef.current[pending.symbol] || {}, pending.symbol, pending.name);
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

        if (data.msg_type === "tick" && data.tick) {
          setConnected(true);
          setConnectionLabel("LIVE DATA CONNECTED");
          setTicks(old => ({ ...old, [data.tick.symbol]: data.tick.quote }));
          setTickTimes(old => ({ ...old, [data.tick.symbol]: Date.now() }));
          setLastTickAt(new Date().toLocaleTimeString());
        }

        if (data.msg_type === "candles" && Array.isArray(data.candles)) {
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
          const analyses = pending.runSmc ? inspectModels(normalized, pending.models).filter(item => item.status === "SETUP FOUND") : [];
          setResults(old => [
            ...old.filter(item => !(item.symbol === pending.symbol && item.timeframe === pending.timeframe)),
            ...analyses.map(analysis => ({ ...pending, ...analysis, timeframe: pending.timeframe, timeframeLabel: TF_LABEL[pending.timeframe] || "—", price: normalized.at(-1)?.close }))
          ]);
          // Publish each symbol's APA cycle as soon as its own timeframe data is complete.
          // Other markets continue loading in the background; results already on screen remain visible.
          const symbolStillPending = Object.values(pendingRef.current).some(item => item.symbol === pending.symbol);
          if (!symbolStillPending && apaEnabledRef.current) {
            const apaResults = evaluateApaCycles(candleCacheRef.current[pending.symbol] || {}, pending.symbol, pending.name);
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

  const scan = () => {
    const socket = socketRef.current;
    if (!timeframes.length) {
      setResults([{ symbol: "Timeframes", name: "Timeframe selection", status: "WAIT", direction: "WAIT", reason: "Select one or more analysis timeframes before scanning." }]);
      return;
    }
    if (!enabledModels.length) {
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
    scanSymbolsRef.current = selected.map(symbol => ({ symbol, name: MARKETS.find(item => item[0] === symbol)?.[1] || symbol }));
    setBusy(true);
    setScanIncomplete(false);
    setResults([]);
    setApiWarning("");
    setStamp(new Date().toLocaleTimeString());

    const requests = [];
    const requiredApaTimeframes = apaEnabled
      ? [43200, 10080, 1440, 240, 60, 30, 15, 5, 3]
      : [];
    const requestedTimeframes = [...new Set([1440, 240, 60, ...timeframes, ...requiredApaTimeframes])];
    selected.forEach(symbol => {
      const market = MARKETS.find(item => item[0] === symbol);
      requestedTimeframes.forEach(timeframe => {
        const reqId = ++requestIdRef.current;
        const synthetic = timeframe === 10080 || timeframe === 43200;
        const sourceTimeframe = synthetic ? 1440 : timeframe;
        const request = {
          symbol, name: market ? market[1] : symbol, models: [...enabledModels],
          timeframe, sourceTimeframe, aggregatePeriod: synthetic ? timeframe : null,
          runSmc: !synthetic && [15, 5, 3].includes(timeframe), reqId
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

  const toggle = symbol => setSelected(old =>
    old.includes(symbol) ? old.filter(item => item !== symbol) : [...old, symbol]
  );

  // Re-evaluate top-down alignment as soon as the D1/H4/H1 histories arrive.
  // SMC results previously bypassed this step and therefore could never qualify.
  const validatedResults = applyTopDownValidation(results, candleCacheRef.current);
  const visibleResults = selectStrongResults(validatedResults, candleCacheRef.current, ticks, tickTimes);

  const upload = event => setPics(Array.from(event.target.files || []).slice(0, 2).map(file => ({
    name: file.name, url: URL.createObjectURL(file)
  })));


  return (
    <main className="shell">
      <header>
        <div className="brand"><Radar /><div><b>PIPNEX <i>AI</i></b><small>MARKET INTELLIGENCE</small></div></div>
        <span className={connected ? "online" : "offline"}>
          {connected ? <Wifi size={14} /> : <WifiOff size={14} />} {connectionLabel}
        </span>
      </header>

      <nav className="appNav" aria-label="Main navigation">
        {["Dashboard", "Trades", "MT5", "Settings"].map(item => <button key={item} type="button" className={page === item ? "active" : ""} onClick={() => setPage(item)}>{item}</button>)}
      </nav>

      {page === "Dashboard" && <>
      <section className="hero">
        <div><small>SMART MARKET SCANNER</small><h1>Find the setup.<br /><em>Validate the reason.</em></h1>
          <p>Scan Deriv synthetic markets for liquidity sweeps, structure shifts and retest opportunities.</p></div>
        <Radar className="bigRadar" />
      </section>

      <section className="panel">
        <div className="head"><div><h2>Live opportunity scanner</h2><p>One scan checks APA and independent SMC models, then ranks up to five different symbols.</p></div><span className="feed">● DERIV PUBLIC DATA</span></div>
        {apiWarning && <div className="notice" role="status"><WifiOff /><span><b>Deriv request warning:</b> {apiWarning} Live tick streaming is active; candle history may need attention.</span></div>}
        <div className="modelPicker">
          <div className="pickerTitle"><b>INDEPENDENT ENTRY MODELS</b><small>{enabledModels.length} of {ENTRY_MODELS.length} enabled</small></div>
          <div className="modelOptions">{ENTRY_MODELS.map(model => <button type="button" key={model.id} className={enabledModels.includes(model.id) ? "modelChip active" : "modelChip"} onClick={() => setEnabledModels(old => old.includes(model.id) ? old.filter(id => id !== model.id) : [...old, model.id])}>{enabledModels.includes(model.id) ? "✓ " : "+ "}{model.label}</button>)}</div>
          <p>Each model runs separately. Enable or disable any model without changing the others.</p>
        </div>
        <div className="marketTools"><span>{selected.length} of {MARKETS.length} markets selected</span><div><button type="button" onClick={() => setSelected(MARKETS.map(([symbol]) => symbol))}>Select all</button><button type="button" onClick={() => setSelected([])}>Clear</button></div></div>
        <div className="markets">
          {MARKETS.map(market => <button className={selected.includes(market[0]) ? "market chosen" : "market"} key={market[0]} onClick={() => toggle(market[0])}>
            <span>{market[1]}</span><b>{ticks[market[0]] ?? "—"}</b>
          </button>)}
        </div>
        <div className="feedMeta"><span><i className={connected ? "pulseDot" : "pulseDot muted"} /> {connected ? "Streaming live quotes" : "Waiting for feed"}</span><span>{lastTickAt ? "Last tick " + lastTickAt : "No tick received yet"}</span></div>
        <div className="timeframePicker">
          <span>APA TOP-DOWN CYCLES</span>
          <div><button type="button" className={apaEnabled ? "timeChip active" : "timeChip"} onClick={() => setApaEnabled(value => !value)}>{apaEnabled ? "✓ APA CYCLES ON" : "+ APA CYCLES OFF"}</button></div>
          <small>Weekly: W1 → H4 → M30 → M5 → M3 (FTA: D1/H1). Monthly: MN1 → D1 → H1 → M15 → M3 (FTA: W1/H4). Weekly and monthly candles are built from daily candles.</small>
        </div>
        <div className="timeframePicker">
          <span>ENTRY TIMEFRAMES · HTF FILTER ALWAYS ON</span>
          <div>
            {[{value:15,label:"M15"},{value:5,label:"M5"},{value:3,label:"M3"}].map(item => <button type="button" key={item.value} className={timeframes.includes(item.value) ? "timeChip active" : "timeChip"} onClick={() => setTimeframes(old => old.includes(item.value) ? old.filter(value => value !== item.value) : [...old, item.value])}>{timeframes.includes(item.value) ? "✓ " : "+ "}{item.label}</button>)}
          </div>
          <small>Every scan first checks D1 → H4 → H1 direction. Entry models run only on your selected M15, M5 and/or M3 charts. Signals opposing the higher-timeframe bias are hidden.</small>
        </div>
        <div className="controls">
          <button className="scan" disabled={busy || !selected.length || !timeframes.length} onClick={scan}>
            {busy ? <RefreshCw className="spin" /> : <Search />}{busy ? "SCANNING…" : "SCAN ALL"}
          </button>
        </div>
        <div className="resultHead"><b>TOP SIGNALS · {visibleResults.length}/5</b><small>{stamp ? "Last scan " + stamp : "Not scanned yet"}</small></div>
        {!visibleResults.length ? <div className="empty"><Radar /><b>{busy ? "Scanning selected markets…" : scanIncomplete ? "SCAN INCOMPLETE" : "NO STRONG SETUP FOUND"}</b><span>{busy ? "Waiting for the required candle histories and confirmations." : scanIncomplete ? "Some candle-history requests failed or timed out. Results shown may be partial; reconnect and scan again." : "Up to five different symbols are shown. Each must pass independent model confirmation, D1/H4/H1 alignment, fresh live-price validation and at least 1:2.5 risk-to-reward. Weak or duplicate-symbol setups are hidden."}</span></div> :
          <div className="results">{visibleResults.map((result, index) => <article className="result" key={result.symbol + "-" + result.timeframe + "-" + (result.cycle || "smc") + "-" + (result.modelId || index)}>
            <div className="resultHead"><b>{result.name || result.symbol}</b><strong className={result.status === "STRONG SIGNAL" || result.status === "STRONG CANDIDATE" || result.status === "SETUP FOUND" ? "good" : "wait"}>{result.status}</strong></div>
            <small>{result.symbol} · {result.topDownSummary || "Higher-timeframe alignment pending"} · {result.timeframeLabel || "—"} · {result.model || "Market feed"}</small>
            <h3>{result.direction} · Entry {result.entryPrice ?? result.price ?? "—"}</h3>{result.entryMode === "CONFIRMED RE-ENTRY" && <div className="resultMeta"><b>CONFIRMED RE-ENTRY</b> · {result.reentryReason}</div>}<p>{result.reason}</p>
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
        <div className="notice"><ShieldCheck /><span><b>Strict validation:</b> this scanner does not call a pattern VALID. APA candidates also require SMC sweep, displacement/MSS and FVG confirmation; visually verify provisional APA formations before execution.</span></div>
      </section>

      <section className="panel appDownloadPanel">
        <div className="head"><div><h2>Pipnex AI for Android</h2><p>Install the mobile app on your Android phone.</p></div><span className="appVersion">ANDROID APK</span></div>
        <div className="appDownloadActions">
          <a className="apkDownload" href="https://github.com/ammakebi-hub/pipnex-ai/releases/download/android-apk/Pipnex-AI.apk">DOWNLOAD APK <span>↓</span></a>
          <a className="apkSecondary" href="https://github.com/ammakebi-hub/pipnex-ai/actions/workflows/android-apk.yml">Build status</a>
        </div>
        <p className="appDownloadNote">If the APK release is not ready yet, check Build status. Install only the APK published from this Pipnex AI repository.</p>
      </section>

      </>}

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
          <button className="scan" type="button" disabled={!result.stopLoss || !result.takeProfit} onClick={() => queueSignalForMt5(result)}>QUEUE FOR MT5 APPROVAL</button>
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
        <div className="notice"><ShieldCheck /><span><b>Secure setup:</b> Your MT5 password stays inside the MT5 terminal. Pipnex uses a separate bridge token. Only commands you approve in Pipnex are delivered to the EA.</span></div>
        <div className="result">
          <b>Step 1 · Create a terminal token</b>
          <p>Generate a one-time token for your VPS Expert Advisor.</p>
          <button className="scan" type="button" disabled={mt5Busy || authLoading || !session?.user} onClick={connectMt5Terminal}>{mt5Busy ? "CREATING…" : authLoading || !session?.user ? "PREPARING SECURE CONNECTION…" : "GENERATE MT5 BRIDGE TOKEN"}</button>
          {bridgeToken && <div className="tokenBox"><b>Copy this token now — it is shown once.</b><code>{bridgeToken}</code><button type="button" onClick={() => navigator.clipboard.writeText(bridgeToken)}>COPY TOKEN</button></div>}
        </div>
        <div className="result">
          <b>Step 2 · Install the EA on your VPS</b>
          <p>Download the Pipnex EA, open MetaEditor in MT5, copy it into MQL5/Experts, compile it, then attach it to a chart.</p>
          <a className="downloadLink" href="https://raw.githubusercontent.com/ammakebi-hub/pipnex-ai/main/mt5/Pipnex_MT5_Bridge_EA.mq5" target="_blank" rel="noreferrer">Download Pipnex_MT5_Bridge_EA.mq5</a>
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
        <div className="resultMeta"><b>Entry models:</b> {enabledModels.map(id => ENTRY_MODELS.find(model => model.id === id)?.label || id).join(", ") || "None"}</div>
        <div className="resultMeta"><b>Entry timeframes:</b> {timeframes.map(tf => TF_LABEL[tf]).join(", ") || "None"}</div>
        <div className="resultMeta"><b>APA cycles:</b> {apaEnabled ? "Enabled" : "Disabled"}</div>
        <p>Change markets, entry models, APA cycles and timeframes from the Dashboard scanner controls.</p>
        <button type="button" className="scan" onClick={() => setPage("Dashboard")}>OPEN DASHBOARD SETTINGS</button>
      </section>}
      <footer>PIPNEX AI · PUBLIC SCANNER <span>Private guest identity · own MT5 terminal · explicit trade approval</span></footer>
    </main>
  );
}
