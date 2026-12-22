import React, { useMemo, useState } from "react";
import { ShieldCheck } from "lucide-react";

const MODELS = [
  ["smc", "Smart Money Concepts (SMC)"],
  ["apa", "Advanced Price Action (APA)"],
  ["trend", "Trend following"],
  ["range", "Range / mean reversion"],
  ["scalp", "Scalping"]
];

export default function StrategyBuilder() {
  const [name, setName] = useState("KYNTRA MTF SMC");
  const [model, setModel] = useState("smc");
  const [style, setStyle] = useState("Intraday");
  const [risk, setRisk] = useState("0.5");
  const [rr, setRr] = useState("2.5");
  const [markets, setMarkets] = useState("Forex, Gold");
  const [notes, setNotes] = useState("");
  const [saved, setSaved] = useState(false);

  const plan = useMemo(() => {
    const steps = [
      "D1: establish directional bias and map external liquidity.",
      "H4: confirm structure and identify the active dealing range.",
      "H1: identify the entry model and strongest valid POI.",
      "M15: refine the POI and wait for price to return into it.",
      "M5: require a completed market structure shift (MSS) in the D1 direction.",
      "Entry: execute only after the M5 confirmation; stop beyond structural invalidation.",
      "Target: next opposing liquidity pool, with minimum risk-to-reward of 1:" + rr + "."
    ];
    return { steps, risk: Math.min(5, Math.max(0.1, Number(risk) || 0.5)), rr: Math.max(2.5, Number(rr) || 2.5) };
  }, [risk, rr]);

  const exportPlan = () => {
    const text = [
      "KYNTRA AI STRATEGY: " + name,
      "Model: " + (MODELS.find(x => x[0] === model)?.[1] || model),
      "Style: " + style,
      "Markets: " + markets,
      "Risk per trade: " + plan.risk + "%",
      "Minimum R:R: 1:" + plan.rr,
      "",
      ...plan.steps.map((s, i) => (i + 1) + ". " + s),
      notes ? "\nAdditional rules: " + notes : "",
      "\nStatus: Draft only. Backtest and validate on demo before enabling execution."
    ].join("\n");
    const blob = new Blob([text], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "kyntra-strategy.txt"; a.click();
    URL.revokeObjectURL(url);
    setSaved(true);
  };

  return <section className="panel pagePanel">
    <div className="head"><div><h2>AI Strategy Builder</h2><p>Configure a rule-based strategy, review its execution sequence and export the specification for backtesting.</p></div><span>STRATEGY LAB</span></div>
    <div className="controls backtestControls">
      <label>Strategy name<input value={name} onChange={e=>{setName(e.target.value);setSaved(false);}} /></label>
      <label>Strategy model<select value={model} onChange={e=>{setModel(e.target.value);setSaved(false);}}>{MODELS.map(x=><option key={x[0]} value={x[0]}>{x[1]}</option>)}</select></label>
      <label>Trading style<select value={style} onChange={e=>{setStyle(e.target.value);setSaved(false);}}><option>Scalping</option><option>Intraday</option><option>Swing</option></select></label>
      <label>Markets<input value={markets} onChange={e=>{setMarkets(e.target.value);setSaved(false);}} /></label>
      <label>Risk per trade (%)<input type="number" min="0.1" max="5" step="0.1" value={risk} onChange={e=>{setRisk(e.target.value);setSaved(false);}} /></label>
      <label>Minimum reward:risk<input type="number" min="2.5" step="0.1" value={rr} onChange={e=>{setRr(e.target.value);setSaved(false);}} /></label>
    </div>
    <div className="result">
      <b>Execution rules</b>
      <ol>{plan.steps.map((step,i)=><li key={i}>{step}</li>)}</ol>
      <p><b>Risk cap:</b> {plan.risk}% per trade · <b>Minimum R:R:</b> 1:{plan.rr}</p>
    </div>
    <label className="strategyNotes">Extra strategy rules<textarea rows="3" value={notes} onChange={e=>{setNotes(e.target.value);setSaved(false);}} placeholder="Optional: session filter, news filter, market-specific restrictions…" /></label>
    <div className="notice"><ShieldCheck /><span><b>Validation gate:</b> a strategy draft is not a live signal. Run it through the Backtesting Engine and verify the results on a demo account before connecting execution. No guaranteed returns.</span></div>
    <button className="scan" type="button" onClick={exportPlan}>EXPORT STRATEGY SPECIFICATION</button>
    {saved && <p className="analysisHint" role="status">Strategy specification exported.</p>}
  </section>;
}
