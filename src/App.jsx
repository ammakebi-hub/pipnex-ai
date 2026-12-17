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

function inspect(candles) {
  if (!candles || candles.length < 30) {
    return { status: "WAIT", direction: "WAIT", model: "Structure scan", reason: "Waiting for sufficient candle history." };
  }
  const a = candles.slice(-30);
  const last = a.at(-1);
  const prev = a.at(-2);
  const prior = a.slice(0, -3);
  const hi = Math.max(...prior.map(x => x.high));
  const lo = Math.min(...prior.map(x => x.low));
  const bull = prev.low < lo && last.close > lo && last.close > last.open;
  const bear = prev.high > hi && last.close < hi && last.close < last.open;

  if (bull) return {
    status: "NOT YET VALID", direction: "BUY", model: "Liquidity sweep + bullish displacement",
    reason: "Recent lows were swept and price closed back above the range. Wait for bullish MSS and a confirmed retest.",
    trigger: "Bullish MSS followed by retest", invalidation: prev.low
  };
  if (bear) return {
    status: "NOT YET VALID", direction: "SELL", model: "Liquidity sweep + bearish displacement",
    reason: "Recent highs were swept and price closed back below the range. Wait for bearish MSS and a confirmed retest.",
    trigger: "Bearish MSS followed by retest", invalidation: prev.high
  };

  const sh = Math.max(...a.slice(-8, -2).map(x => x.high));
  const sl = Math.min(...a.slice(-8, -2).map(x => x.low));
  if (last.close > sh) return {
    status: "NOT YET VALID", direction: "BUY", model: "Possible bullish MSS",
    reason: "Price broke a recent local high. Retest and risk checks are still missing.",
    trigger: "Retest with bullish confirmation", invalidation: sl
  };
  if (last.close < sl) return {
    status: "NOT YET VALID", direction: "SELL", model: "Possible bearish MSS",
    reason: "Price broke a recent local low. Retest and risk checks are still missing.",
    trigger: "Retest with bearish confirmation", invalidation: sh
  };
  return { status: "NO OPPORTUNITY", direction: "WAIT", model: "No confirmed entry model", reason: "No qualifying liquidity sweep or structure break detected." };
}

export default function App() {
  const [connected, setConnected] = useState(false);
  const [connectionLabel, setConnectionLabel] = useState("CONNECTING");
  const [selected, setSelected] = useState(MARKETS.map(([symbol]) => symbol));
  const [tf, setTf] = useState(5);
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
              ...old.filter(item => item.symbol !== pending.symbol),
              { ...pending, status: "FEED ERROR", direction: "WAIT", model: "Deriv data request", reason: data.error.message || "Deriv rejected the market-data request." }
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
          const analysis = inspect(parsed);
          setResults(old => [
            ...old.filter(item => item.symbol !== pending.symbol),
            { ...pending, ...analysis, price: data.candles.at(-1)?.close }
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
          if (interrupted.length) setResults(old => [...old, ...interrupted.map(item => ({ ...item, status: "CONNECTION LOST", direction: "WAIT", model: "Deriv feed", reason: "The live connection closed before candle history arrived. Reconnect and scan again." }))]);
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

    selected.forEach(symbol => {
      const market = MARKETS.find(item => item[0] === symbol);
      const reqId = ++requestIdRef.current;
      pendingRef.current[reqId] = { symbol, name: market ? market[1] : symbol };
      socket.send(JSON.stringify({
        ticks_history: symbol,
        adjust_start_time: 1,
        count: 100,
        end: "latest",
        granularity: tf * 60,
        style: "candles",
        req_id: reqId
      }));
    });

    scanTimeoutRef.current = setTimeout(() => {
      const remaining = Object.values(pendingRef.current);
      if (remaining.length) {
        setResults(old => [
          ...old,
          ...remaining.map(item => ({ ...item, status: "NO RESPONSE", direction: "WAIT", model: "Candle history", reason: "Deriv did not return candle history before the 15-second timeout. Check the feed and try again." }))
        ]);
        pendingRef.current = {};
      }
      setBusy(false);
      scanTimeoutRef.current = null;
    }, 15000);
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
        <div className="head"><div><h2>Live opportunity scanner</h2><p>Select markets and timeframe, then scan.</p></div><span className="feed">● DERIV PUBLIC DATA</span></div>
        {apiWarning && <div className="notice" role="status"><WifiOff /><span><b>Deriv request warning:</b> {apiWarning} Live tick streaming is active; candle history may need attention.</span></div>}
        <div className="marketTools"><span>{selected.length} of {MARKETS.length} markets selected</span><div><button type="button" onClick={() => setSelected(MARKETS.map(([symbol]) => symbol))}>Select all</button><button type="button" onClick={() => setSelected([])}>Clear</button></div></div>
        <div className="markets">
          {MARKETS.map(market => <button className={selected.includes(market[0]) ? "market chosen" : "market"} key={market[0]} onClick={() => toggle(market[0])}>
            <span>{market[1]}</span><b>{ticks[market[0]] ?? "—"}</b>
          </button>)}
        </div>
        <div className="feedMeta"><span><i className={connected ? "pulseDot" : "pulseDot muted"} /> {connected ? "Streaming live quotes" : "Waiting for feed"}</span><span>{lastTickAt ? "Last tick " + lastTickAt : "No tick received yet"}</span></div>
        <div className="controls">
          <label>TIMEFRAME<select value={tf} onChange={event => setTf(+event.target.value)}>
            <option value="1">M1</option><option value="5">M5</option><option value="15">M15</option><option value="60">H1</option><option value="240">H4</option>
          </select></label>
          <button className="scan" disabled={busy || !selected.length} onClick={scan}>
            {busy ? <RefreshCw className="spin" /> : <Search />}{busy ? "SCANNING…" : "SCAN LIVE"}
          </button>
        </div>
        <div className="resultHead"><b>SCAN RESULTS · {results.length}</b><small>{stamp ? "Last scan " + stamp : "Not scanned yet"}</small></div>
        {!results.length ? <div className="empty"><Radar /><b>No scan results yet</b><span>Tap SCAN LIVE to analyse selected markets.</span></div> :
          <div className="results">{results.map(result => <article className="result" key={result.symbol}>
            <div className="resultHead"><b>{result.name || result.symbol}</b><strong className={result.status === "VALID" ? "good" : result.status === "INVALID" ? "bad" : "wait"}>{result.status}</strong></div>
            <small>{result.symbol} · {result.model || "Market feed"}</small>
            <h3>{result.direction} {result.price ? "· " + result.price : ""}</h3><p>{result.reason}</p>
            {result.trigger && <aside><b>Next confirmation:</b> {result.trigger}</aside>}
            {result.invalidation && <small>Invalidation reference: {result.invalidation}</small>}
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
