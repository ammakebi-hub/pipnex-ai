import React, { useMemo, useState } from "react";

export default function PositionSizeCalculator() {
  const [balance, setBalance] = useState("1000");
  const [riskPct, setRiskPct] = useState("0.5");
  const [stopDistance, setStopDistance] = useState("100");
  const [valuePerPoint, setValuePerPoint] = useState("1");
  const [minLot, setMinLot] = useState("0.01");
  const [step, setStep] = useState("0.01");

  const result = useMemo(() => {
    const b = Number(balance), r = Number(riskPct), d = Number(stopDistance);
    const v = Number(valuePerPoint), min = Number(minLot), increment = Number(step);
    if (![b,r,d,v,min,increment].every(Number.isFinite) || b <= 0 || r <= 0 || r > 5 || d <= 0 || v <= 0 || min <= 0 || increment <= 0) return null;
    const riskCash = b * r / 100;
    const rawLots = riskCash / (d * v);
    const lots = Math.floor((rawLots + 1e-10) / increment) * increment;
    return { riskCash, rawLots, lots: Math.max(0, Number(lots.toFixed(8))), actualRisk: Math.max(0, lots * d * v) };
  }, [balance,riskPct,stopDistance,valuePerPoint,minLot,step]);

  return <section className="panel pagePanel">
    <div className="head"><div><h2>Position size calculator</h2><p>Calculate position volume from account risk and stop distance. Enter your broker’s point value for one standard lot.</p></div><span>RISK TOOL</span></div>
    <div className="controls backtestControls">
      <label>Account balance<input type="number" min="0" step="any" value={balance} onChange={e=>setBalance(e.target.value)} /></label>
      <label>Risk per trade (%)<input type="number" min="0.01" max="5" step="0.01" value={riskPct} onChange={e=>setRiskPct(e.target.value)} /></label>
      <label>Stop distance (points)<input type="number" min="0" step="any" value={stopDistance} onChange={e=>setStopDistance(e.target.value)} /></label>
      <label>Value per point per 1.00 lot<input type="number" min="0" step="any" value={valuePerPoint} onChange={e=>setValuePerPoint(e.target.value)} /></label>
      <label>Broker minimum lot<input type="number" min="0.001" step="any" value={minLot} onChange={e=>setMinLot(e.target.value)} /></label>
      <label>Broker lot step<input type="number" min="0.001" step="any" value={step} onChange={e=>setStep(e.target.value)} /></label>
    </div>
    {result ? <div className="backtestStats">
      <div><small>Risk amount</small><b>{result.riskCash.toFixed(2)}</b></div>
      <div><small>Calculated volume</small><b>{result.lots.toFixed(2)} lots</b></div>
      <div><small>Estimated risk at rounded volume</small><b>{result.actualRisk.toFixed(2)}</b></div>
      <div><small>Unrounded volume</small><b>{result.rawLots.toFixed(4)}</b></div>
    </div> : <div className="notice">Enter valid positive values. Risk must be above 0% and no more than 5%.</div>}
    {result && result.lots < Number(minLot) && <div className="notice"><b>Below broker minimum:</b> skip the trade or reduce risk distance only if the actual technical invalidation permits it. Do not force the minimum lot.</div>}
    <div className="notice"><b>Important:</b> point value differs by symbol, contract size, account currency and broker. Confirm it in your MT5 symbol specification or with a demo calculation. This tool estimates size; it does not place orders.</div>
  </section>;
}
