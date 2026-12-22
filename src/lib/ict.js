const WAIT = (reason) => ({ model: "ICT · Liquidity Raid + MSS + FVG + OTE", status: "WAIT", direction: "WAIT", reason });

export function ictSignal(candles) {
  if (!Array.isArray(candles) || candles.length < 45) return WAIT("Need at least 45 completed candles for the ICT sequence.");
  if (candles.some(c => !c || ![c.open,c.high,c.low,c.close].every(Number.isFinite))) return WAIT("Candle history is incomplete or invalid.");
  const last = candles.at(-1);
  const start = Math.max(22, candles.length - 14);
  for (let i = candles.length - 4; i >= start; i--) {
    const prior = candles.slice(Math.max(0,i-20),i);
    if (prior.length < 15) continue;
    const bar = candles[i];
    let direction, extreme, breakLevel;
    if (bar.low < Math.min(...prior.map(x=>x.low)) && bar.close > Math.min(...prior.map(x=>x.low)) && bar.close > bar.open) {
      direction="BUY"; extreme=bar.low; breakLevel=Math.max(...prior.slice(-10).map(x=>x.high));
    } else if (bar.high > Math.max(...prior.map(x=>x.high)) && bar.close < Math.max(...prior.map(x=>x.high)) && bar.close < bar.open) {
      direction="SELL"; extreme=bar.high; breakLevel=Math.min(...prior.slice(-10).map(x=>x.low));
    } else continue;
    let mssIndex=-1;
    for(let j=i+1;j<candles.length;j++) {
      if(direction==="BUY" ? candles[j].close>breakLevel && candles[j].close>candles[j].open : candles[j].close<breakLevel && candles[j].close<candles[j].open) { mssIndex=j; break; }
    }
    if(mssIndex<0 || mssIndex>=candles.length-1) continue;
    const displacement=candles[mssIndex];
    let gap=null;
    for(let j=mssIndex;j<candles.length;j++) {
      const a=candles[j-2], z=candles[j];
      if(!a) continue;
      if(direction==="BUY" && z.low>a.high) gap={low:a.high,high:z.low,index:j};
      if(direction==="SELL" && z.high<a.low) gap={low:z.high,high:a.low,index:j};
    }
    if(!gap || gap.index>=candles.length-1) continue;
    const legLow=Math.min(extreme,...candles.slice(mssIndex-1,gap.index+1).map(x=>x.low));
    const legHigh=Math.max(extreme,...candles.slice(mssIndex-1,gap.index+1).map(x=>x.high));
    const span=legHigh-legLow;
    if(!(span>0)) continue;
    const ote=direction==="BUY"
      ? {low:legHigh-span*0.79,high:legHigh-span*0.62}
      : {low:legLow+span*0.62,high:legLow+span*0.79};
    const overlaps=(last.low<=gap.high && last.high>=gap.low) && (last.low<=ote.high && last.high>=ote.low);
    if(!overlaps) return {model:"ICT · Liquidity Raid + MSS + FVG + OTE",status:"WAIT",direction,reason:"Liquidity raid and displacement MSS found. Wait for price to retrace into the overlapping FVG and 62–79% OTE zone.",zone:[Math.max(gap.low,ote.low),Math.min(gap.high,ote.high)],invalidation:extreme};
    return {model:"ICT · Liquidity Raid + MSS + FVG + OTE",status:"SETUP FOUND",direction,reason:"Completed liquidity raid, directional displacement MSS, post-MSS FVG and OTE retracement overlap confirmed.",trigger:"Require the main dashboard's higher-timeframe alignment, POI validation and completed M5 confirmation before any entry.",zone:[Math.max(gap.low,ote.low),Math.min(gap.high,ote.high)],invalidation:extreme,entryCandle:last};
  }
  return WAIT("No completed liquidity raid → displacement MSS → FVG/OTE retracement sequence found.");
}
