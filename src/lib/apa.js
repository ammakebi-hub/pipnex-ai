export const APA_MODULES = [
  { id: "apa-shift", label: "APA · Shift Entry Module" },
  { id: "apa-flip1", label: "APA · Flip Entry Module Type 1" },
  { id: "apa-flip2", label: "APA · Flip Entry Module Type 2" },
  { id: "apa-fta", label: "APA · FTA Entry Module" },
  { id: "apa-liquidity", label: "APA · Liquidity Engineering Entry Module" }
];

export function aggregateCandles(candles, period) {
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

export function directionalBias(candles) {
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
export function apaPivots(c) {
  const highs=[], lows=[];
  for(let i=2;i<c.length-2;i++){
    if(c[i].high>c[i-1].high&&c[i].high>c[i-2].high&&c[i].high>=c[i+1].high&&c[i].high>=c[i+2].high) highs.push({i,p:c[i].high});
    if(c[i].low<c[i-1].low&&c[i].low<c[i-2].low&&c[i].low<=c[i+1].low&&c[i].low<=c[i+2].low) lows.push({i,p:c[i].low});
  }
  return {highs,lows};
}
export function apaShift(c){
  if(!c||c.length<12)return null;
  const p=apaPivots(c), last=c.at(-1), h=p.highs.filter(x=>x.i<c.length-1).at(-1), l=p.lows.filter(x=>x.i<c.length-1).at(-1);
  if(h&&last.close>h.p&&last.close>last.open){const origin=[...c.slice(h.i,-1)].reverse().find(x=>x.close<x.open);return {direction:"BUY",formation:origin?[origin.low,origin.high]:[h.p,last.low],invalidation:origin?.low??last.low};}
  if(l&&last.close<l.p&&last.close<last.open){const origin=[...c.slice(l.i,-1)].reverse().find(x=>x.close>x.open);return {direction:"SELL",formation:origin?[origin.low,origin.high]:[last.high,l.p],invalidation:origin?.high??last.high};}
  return null;
}
export function apaZoneTouched(c,zone){return !!(c?.length&&zone&&c.slice(-8).some(x=>x.low<=Math.max(...zone)&&x.high>=Math.min(...zone)));}
export function apaLE(c){
  if(!c||c.length<20)return null;
  const last=c.at(-1), prior=c.slice(-16,-1), hi=Math.max(...prior.map(x=>x.high)), lo=Math.min(...prior.map(x=>x.low)), p=apaPivots(c);
  const sh=p.highs.filter(x=>x.i<c.length-1).at(-1), sl=p.lows.filter(x=>x.i<c.length-1).at(-1);
  const body=Math.abs(last.close-last.open), range=Math.max(last.high-last.low,Number.EPSILON);
  if(last.low<lo&&last.close>lo&&last.close>last.open&&body/range>=.35&&sh&&last.close>sh.p)return {direction:"BUY",sweepExtreme:last.low};
  if(last.high>hi&&last.close<hi&&last.close<last.open&&body/range>=.35&&sl&&last.close<sl.p)return {direction:"SELL",sweepExtreme:last.high};
  return null;
}
export function apaFlip(c,multi){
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

export function apaModuleSignal(id,d){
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
