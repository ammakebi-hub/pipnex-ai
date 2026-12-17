import React, { useEffect, useRef, useState } from "react";
import { Wifi, WifiOff, Search, RefreshCw, Upload, Radar, ShieldCheck } from "lucide-react";

const MARKETS = [
  ["R_10", "Volatility 10"], ["R_25", "Volatility 25"], ["R_50", "Volatility 50"],
  ["R_75", "Volatility 75"], ["R_100", "Volatility 100"], ["1HZ10V", "Volatility 10 (1s)"],
  ["1HZ25V", "Volatility 25 (1s)"], ["1HZ50V", "Volatility 50 (1s)"],
  ["1HZ75V", "Volatility 75 (1s)"], ["1HZ100V", "Volatility 100 (1s)"]
];

// Deriv's documented unauthenticated public market-data WebSocket.
const ENDPOINT = "wss://api.derivws.com/trading/v1/options/ws/public";

const ENTRY_MODELS = [
  { id: "sweep", label: "Liquidity sweep" },
  { id: "structure", label: "BOS / MSS" },
  { id: "fvg", label: "Fair value gap" },
  { id: "orderblock", label: "Order block" },
  { id: "retest", label: "Break & retest" }
];
const WAIT = (model, reason) => ({ model, status: "WAIT", direction: "WAIT", reason });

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

const MODEL_DETECTORS = { sweep: detectLiquiditySweep, structure: detectStructure, fvg: detectFVG, orderblock: detectOrderBlock, retest: detectRetest };
function inspectModels(candles, enabledModels) {
  return enabledModels.map(id => {
    const definition = ENTRY_MODELS.find(item => item.id === id);
    const detector = MODEL_DETECTORS[id];
    const result = detector ? detector(candles) : WAIT(definition?.label || id, "Detector unavailable.");
    return { ...result, modelId: id };
  });
}

export default function App() {
  const [connected, setConnected] = useState(false);
  const [connectionLabel, setConnectionLabel] = useState("CONNECTING");
  const [selected, setSelected] = useState(MARKETS.map(([symbol]) => symbol));
  const [enabledModels, setEnabledModels] = useState(ENTRY_MODELS.map(model => model.id));
  const [timeframes, setTimeframes] = useState([1440, 240, 60, 30, 15, 5, 3]);
  const [results, setResults] = useState([]);
  const [ticks, setTicks] = useState({});
  const [busy, setBusy] = useState(false);
  const [stamp, setStamp] = useState("");
  const [apiWarning, setApiWarning] = useState("");
  const [lastTickAt, setLastTickAt] = useState("");
  const [pics, setPics] = useState([]);
  const socketRef = useRef(null);
  const pendingRef = useRef({});
  const requestIdRef = useRef(10);
  const reconnectTimerRef = useRef(null);
  const heartbeatRef = useRef(null);
  const retryDelayRef = useRef(1500);
  const scanTimeoutRef = useRef(null);

  useEffect(() => {
    let stopped = false;

    const connect = () => {
      if (stopped) return;
      setConnectionLabel("CONNECTING");
      let socket;
      try {
        socket = new WebSocket(ENDPOINT);
        socketRef.current = socket;
      } catch (error) {
        setConnected(false);
        setConnectionLabel("CONNECTION ERROR");
        scheduleReconnect();
        return;
      }

      socket.onopen = () => {
        if (stopped) return socket.close();
        retryDelayRef.current = 1500;
        setConnected(true);
        setConnectionLabel("CONNECTED · WAITING FOR TICKS");
        // Subscribe to live ticks for all supported markets; no account token is needed.
        MARKETS.forEach(([symbol]) => socket.send(JSON.stringify({ ticks: symbol, subscribe: 1 })));
        if (heartbeatRef.current) clearInterval(heartbeatRef.current);
        heartbeatRef.current = setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ ping: 1 }));
        }, 30000);
      };

      socket.onmessage = event => {
        let data;
        try { data = JSON.parse(event.data); } catch { return; }

        if (data.error) {
          const reqId = data.req_id;
          const pending = pendingRef.current[reqId];
          if (pending) {
            delete pendingRef.current[reqId];
            setResults(old => [
              ...old.filter(item => !(item.symbol === pending.symbol && item.timeframe === pending.timeframe)),
              { ...pending, timeframeLabel: ({1440:"D1",240:"H4",60:"H1",30:"M30",15:"M15",5:"M5",3:"M3"}[pending.timeframe] || "—"), status: "FEED ERROR", direction: "WAIT", model: "Deriv data request", reason: data.error.message || "Deriv rejected the market-data request." }
            ]);
            if (Object.keys(pendingRef.current).length === 0) {
              if (scanTimeoutRef.current) clearTimeout(scanTimeoutRef.current);
              scanTimeoutRef.current = null;
              setBusy(false);
            }
          } else {
            setApiWarning(data.error.message || "A non-market-data request was rejected by Deriv.");
          }
          return;
        }

        if (data.msg_type === "tick" && data.tick) {
          setConnected(true);
          setConnectionLabel("LIVE DATA CONNECTED");
          setTicks(old => ({ ...old, [data.tick.symbol]: data.tick.quote }));
          setLastTickAt(new Date().toLocaleTimeString());
        }

        if (data.msg_type === "candles" && Array.isArray(data.candles)) {
          setApiWarning("");
          const pending = pendingRef.current[data.req_id];
          if (!pending) return;
          delete pendingRef.current[data.req_id];
          const parsed = data.candles.map(c => ({
            open: Number(c.open), high: Number(c.high), low: Number(c.low), close: Number(c.close)
          }));
          const analyses = inspectModels(parsed, pending.models);
          setResults(old => [
            ...old.filter(item => !(item.symbol === pending.symbol && item.timeframe === pending.timeframe)),
            ...analyses.map(analysis => ({ ...pending, ...analysis, timeframeLabel: ({1440:"D1",240:"H4",60:"H1",30:"M30",15:"M15",5:"M5",3:"M3"}[pending.timeframe] || "—"), price: data.candles.at(-1)?.close }))
          ]);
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
          setConnectionLabel("CONNECTION ERROR");
        }
      };

      socket.onclose = () => {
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
          setConnectionLabel("RECONNECTING");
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
      reconnectTimerRef.current = null;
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
    setBusy(true);
    setResults([]);
    setApiWarning("");
    setStamp(new Date().toLocaleTimeString());

    const requests = [];
    selected.forEach(symbol => {
      const market = MARKETS.find(item => item[0] === symbol);
      timeframes.forEach(timeframe => {
        const reqId = ++requestIdRef.current;
        const request = { symbol, name: market ? market[1] : symbol, models: [...enabledModels], timeframe, reqId };
        pendingRef.current[reqId] = request;
        requests.push(request);
      });
    });
    requests.forEach((request, index) => setTimeout(() => {
      if (socket.readyState !== WebSocket.OPEN || !pendingRef.current[request.reqId]) return;
      socket.send(JSON.stringify({
        ticks_history: request.symbol,
        adjust_start_time: 1,
        count: request.timeframe === 1440 ? 400 : 150,
        end: "latest",
        granularity: request.timeframe * 60,
        style: "candles",
        req_id: request.reqId
      }));
    }, index * 120));

    scanTimeoutRef.current = setTimeout(() => {
      const remaining = Object.values(pendingRef.current);
      if (remaining.length) {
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

      <section className="hero">
        <div><small>SMART MARKET SCANNER</small><h1>Find the setup.<br /><em>Validate the reason.</em></h1>
          <p>Scan Deriv synthetic markets for liquidity sweeps, structure shifts and retest opportunities.</p></div>
        <Radar className="bigRadar" />
      </section>

      <section className="panel">
        <div className="head"><div><h2>Live opportunity scanner</h2><p>Scan D1, H4, H1, M30, M15, M5 and M3 independently.</p></div><span className="feed">● DERIV PUBLIC DATA</span></div>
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
          <span>ANALYSIS TIMEFRAMES</span>
          <div>
            {[{value:1440,label:"D1"},{value:240,label:"H4"},{value:60,label:"H1"},{value:30,label:"M30"},{value:15,label:"M15"},{value:5,label:"M5"},{value:3,label:"M3"}].map(item => <button type="button" key={item.value} className={timeframes.includes(item.value) ? "timeChip active" : "timeChip"} onClick={() => setTimeframes(old => old.includes(item.value) ? old.filter(value => value !== item.value) : [...old, item.value])}>{timeframes.includes(item.value) ? "✓ " : "+ "}{item.label}</button>)}
          </div>
          <small>Each timeframe receives its own candle data and separate model results. Weekly and monthly candles still need local aggregation from D1.</small>
        </div>
        <div className="controls">
          <button className="scan" disabled={busy || !selected.length || !timeframes.length} onClick={scan}>
            {busy ? <RefreshCw className="spin" /> : <Search />}{busy ? "SCANNING…" : "SCAN LIVE"}
          </button>
        </div>
        <div className="resultHead"><b>SCAN RESULTS · {results.length}</b><small>{stamp ? "Last scan " + stamp : "Not scanned yet"}</small></div>
        {!results.length ? <div className="empty"><Radar /><b>No scan results yet</b><span>Tap SCAN LIVE to analyse selected markets.</span></div> :
          <div className="results">{results.map((result, index) => <article className="result" key={result.symbol + "-" + result.timeframe + "-" + (result.modelId || index)}>
            <div className="resultHead"><b>{result.name || result.symbol}</b><strong className={result.status === "VALID" ? "good" : result.status === "INVALID" ? "bad" : "wait"}>{result.status}</strong></div>
            <small>{result.symbol} · {result.timeframeLabel || "—"} · {result.model || "Market feed"}</small>
            <h3>{result.direction} {result.price ? "· " + result.price : ""}</h3><p>{result.reason}</p>
            {result.trigger && <aside><b>Next confirmation:</b> {result.trigger}</aside>}
            {result.zone && <small>Model zone: {result.zone[0]} – {result.zone[1]}</small>}
            {result.invalidation !== undefined && <small>Invalidation reference: {result.invalidation}</small>}
          </article>)}</div>}
        <div className="notice"><ShieldCheck /><span><b>Strict validation:</b> this scanner does not call a pattern VALID. A real entry needs trigger, retest and risk checks.</span></div>
      </section>

      <section className="panel">
        <div className="head"><div><h2>Chart screenshot analysis</h2><p>Upload up to two charts: higher timeframe + entry timeframe.</p></div><Upload /></div>
        <label className="drop"><Upload /><b>Choose chart screenshots</b><span>PNG, JPG or WEBP · maximum 2 images</span>
          <input type="file" accept="image/*" multiple onChange={upload} />
        </label>
        {pics.length > 0 && <div className="pics">{pics.map(pic => <div key={pic.url}><img src={pic.url} /><small>{pic.name}</small></div>)}</div>}
        <p className="disclaimer">These are local previews only. AI image interpretation and Supabase storage are not connected yet.</p>
      </section>
      <footer>PIPNEX AI · EARLY BUILD <span>Analysis only · No trades are placed</span></footer>
    </main>
  );
}
