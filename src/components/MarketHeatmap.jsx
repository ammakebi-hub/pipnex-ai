import React, { useMemo } from "react";

export default function MarketHeatmap({ markets = [], ticks = {}, results = [], connected = false }) {
  const cells = useMemo(() => markets.map(([symbol, name]) => {
    const signal = results.find(item => item.symbol === symbol && String(item.status || "").includes("STRONG SIGNAL"));
    const direction = signal?.direction || "NEUTRAL";
    const strength = Number(signal?.strengthScore || 0);
    return { symbol, name, price: ticks[symbol], direction, strength, signal };
  }), [markets, ticks, results]);

  return <section className="panel pagePanel">
    <div className="head"><div><h2>Market Heatmap</h2><p>Live quote status and validated scanner direction by market.</p></div><span className={connected ? "good" : "wait"}>{connected ? "LIVE FEED" : "FEED OFFLINE"}</span></div>
    <div className="notice"><b>How to read:</b> Green = validated BUY, red = validated SELL, grey = no validated signal. A price tick alone does not create a direction or trade signal.</div>
    <div className="heatmapGrid">
      {cells.map(cell => <article className={`heatmapCell ${cell.direction === "BUY" ? "heatBuy" : cell.direction === "SELL" ? "heatSell" : "heatNeutral"}`} key={cell.symbol}>
        <div className="resultHead"><b>{cell.name}</b><strong>{cell.direction}</strong></div>
        <small>{cell.symbol}</small>
        <h3>{cell.price === undefined ? "—" : Number(cell.price).toLocaleString(undefined, { maximumFractionDigits: 5 })}</h3>
        <div className="heatmapStrength"><span>Signal strength</span><b>{cell.signal ? `${cell.strength}/100` : "No signal"}</b></div>
        {cell.signal && <small>{cell.signal.model || "Validated setup"} · {cell.signal.riskReward || "R:R pending"}</small>}
        {!cell.signal && <small>Waiting for full D1 → H4 → H1 → M15 → POI → M5 MSS validation.</small>}
      </article>)}
    </div>
    {!cells.length && <div className="empty"><b>No markets loaded</b><span>Select markets on Dashboard to populate the heatmap.</span></div>}
    <p className="analysisHint">This view reflects the latest completed scan and current feed quotes. It does not estimate percentage change because no verified comparison candle is loaded here.</p>
  </section>;
}
