import React, { useMemo, useState } from "react";

export default function PropPass() {
  const [initial, setInitial] = useState("5000");
  const [dayStart, setDayStart] = useState("5000");
  const [equity, setEquity] = useState("5000");
  const [dailyLimit, setDailyLimit] = useState("5");
  const [overallLimit, setOverallLimit] = useState("10");

  const risk = useMemo(() => {
    const i=Number(initial), d=Number(dayStart), e=Number(equity), dl=Number(dailyLimit), ol=Number(overallLimit);
    if (![i,d,e,dl,ol].every(Number.isFinite) || i<=0 || d<=0 || e<0 || dl<=0 || ol<=0 || dl>100 || ol>100) return null;
    const dailyAllowance=d*dl/100, overallAllowance=i*ol/100;
    const dailyLoss=Math.max(0,d-e), overallLoss=Math.max(0,i-e);
    const dailyRemaining=Math.max(0,dailyAllowance-dailyLoss), overallRemaining=Math.max(0,overallAllowance-overallLoss);
    const dailyUsed=dailyLoss/dailyAllowance, overallUsed=overallLoss/overallAllowance;
    const breach=dailyLoss>=dailyAllowance || overallLoss>=overallAllowance;
    const caution=!breach && (dailyUsed>=.8 || overallUsed>=.8);
    return {dailyAllowance,overallAllowance,dailyLoss,overallLoss,dailyRemaining,overallRemaining,dailyUsed,overallUsed,breach,caution};
  },[initial,dayStart,equity,dailyLimit,overallLimit]);

  const pct = n => `${Math.min(100,Math.max(0,n*100)).toFixed(1)}%`;
  return <section className="panel pagePanel">
    <div className="head"><div><h2>PropPass · Risk monitor</h2><p>Track daily loss and total drawdown against your prop-firm limits.</p></div><span>RISK CONTROL</span></div>
    <div className="controls backtestControls">
      <label>Initial account balance<input type="number" min="0" step="any" value={initial} onChange={e=>setInitial(e.target.value)} /></label>
      <label>Balance at start of trading day<input type="number" min="0" step="any" value={dayStart} onChange={e=>setDayStart(e.target.value)} /></label>
      <label>Current equity<input type="number" min="0" step="any" value={equity} onChange={e=>setEquity(e.target.value)} /></label>
      <label>Daily loss limit (%)<input type="number" min="0.01" max="100" step="0.1" value={dailyLimit} onChange={e=>setDailyLimit(e.target.value)} /></label>
      <label>Maximum overall drawdown (%)<input type="number" min="0.01" max="100" step="0.1" value={overallLimit} onChange={e=>setOverallLimit(e.target.value)} /></label>
    </div>
    {risk ? <>
      <div className={`notice ${risk.breach ? "danger" : risk.caution ? "warning" : ""}`}><b>{risk.breach ? "LIMIT REACHED — STOP TRADING" : risk.caution ? "CAUTION — LOSS LIMIT NEAR" : "WITHIN ENTERED LIMITS"}</b><p>{risk.breach ? "Your entered equity has reached or exceeded at least one configured loss limit. This calculator cannot close trades or disable your broker terminal." : "Monitor open risk and include any firm-specific equity, floating-loss, and reset-time rules."}</p></div>
      <div className="backtestStats">
        <div><small>Daily loss used</small><b>{risk.dailyLoss.toFixed(2)}</b><small>{pct(risk.dailyUsed)} of limit</small></div>
        <div><small>Daily loss remaining</small><b>{risk.dailyRemaining.toFixed(2)}</b></div>
        <div><small>Overall drawdown used</small><b>{risk.overallLoss.toFixed(2)}</b><small>{pct(risk.overallUsed)} of limit</small></div>
        <div><small>Overall room remaining</small><b>{risk.overallRemaining.toFixed(2)}</b></div>
      </div>
      <div className="riskBars">
        <label>Daily limit usage <b>{pct(risk.dailyUsed)}</b></label><div className="riskTrack"><i style={{width:pct(risk.dailyUsed),background:risk.dailyUsed>=.8?"#ef4444":"#eab308"}} /></div>
        <label>Overall drawdown usage <b>{pct(risk.overallUsed)}</b></label><div className="riskTrack"><i style={{width:pct(risk.overallUsed),background:risk.overallUsed>=.8?"#ef4444":"#eab308"}} /></div>
      </div>
    </> : <div className="notice">Enter valid positive balances and loss limits between 0% and 100%.</div>}
    <div className="notice"><b>Important:</b> This is a manual calculator, not a live prop-firm account connection. Confirm whether your firm measures drawdown from balance or equity, whether commissions/swaps count, and the daily reset timezone. It does not automatically stop trading.</div>
  </section>;
}
