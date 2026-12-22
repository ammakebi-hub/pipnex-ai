import React, { useCallback, useState } from "react";
import { Newspaper, RefreshCw, ExternalLink, AlertTriangle, Search } from "lucide-react";

const TOPICS = ["Forex", "Gold", "Bitcoin", "US markets", "Deriv synthetic markets"];
const FEEDS = {
  Forex: "forex currency markets central banks",
  Gold: "gold XAUUSD bullion",
  Bitcoin: "Bitcoin cryptocurrency markets",
  "US markets": "US stock market Federal Reserve economy",
  "Deriv synthetic markets": "Deriv synthetic indices volatility indices"
};
const positive = /rally|rise|gain|surge|higher|bullish|beat|growth|stronger|record high/i;
const negative = /fall|drop|loss|crash|lower|bearish|miss|decline|weak|selloff|recession/i;

function classify(title) {
  const up = positive.test(title), down = negative.test(title);
  return up && !down ? "Positive wording" : down && !up ? "Negative wording" : "Mixed / unclear";
}

export default function NewsIQ() {
  const [topic, setTopic] = useState("Forex");
  const [query, setQuery] = useState("");
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [updated, setUpdated] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const search = (query.trim() || FEEDS[topic]) + " when:7d";
      const rss = "https://news.google.com/rss/search?q=" + encodeURIComponent(search) + "&hl=en-US&gl=US&ceid=US:en";
      const endpoint = "https://api.rss2json.com/v1/api.json?rss_url=" + encodeURIComponent(rss);
      const response = await fetch(endpoint);
      if (!response.ok) throw new Error("News feed returned HTTP " + response.status);
      const payload = await response.json();
      if (payload.status !== "ok" || !Array.isArray(payload.items)) throw new Error(payload.message || "The news feed did not return articles.");
      setItems(payload.items.slice(0, 20).map((item, index) => ({
        id: item.guid || item.link || String(index),
        title: item.title || "Untitled story",
        link: item.link,
        source: item.author || item.feed?.title || "Google News source",
        date: item.pubDate,
        description: (item.description || "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").trim().slice(0, 260)
      })));
      setUpdated(new Date().toLocaleString());
    } catch (err) {
      setError((err && err.message) || "Unable to load the news feed. Try again.");
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [topic, query]);

  return <section className="panel pagePanel newsIq">
    <div className="head"><div><h2>NewsIQ · Market intelligence</h2><p>Recent headlines to help assess event and sentiment risk before a setup.</p></div><Newspaper /></div>
    <div className="newsControls">
      <label>Market focus<select value={topic} onChange={event => setTopic(event.target.value)}>{TOPICS.map(item => <option key={item}>{item}</option>)}</select></label>
      <label className="newsSearch">Search headlines<input value={query} onChange={event => setQuery(event.target.value)} placeholder="e.g. US CPI, Fed rates, NFP" /></label>
      <button className="scan" type="button" onClick={refresh} disabled={loading}>{loading ? <RefreshCw className="spin" /> : <Search />}{loading ? "LOADING…" : "REFRESH NEWS"}</button>
    </div>
    <div className="notice"><AlertTriangle /><span><b>Context only:</b> headline wording is not a validated market sentiment score and is not a trade signal. Verify the original source, publication time and economic calendar before trading.</span></div>
    <div className="resultHead"><b>RECENT HEADLINES · {items.length}</b><small>{updated ? "Updated " + updated : "Refresh to load current headlines"}</small></div>
    {error && <div className="notice" role="alert">{error}</div>}
    {!items.length && !loading && !error && <div className="empty"><Newspaper /><b>News feed not loaded</b><span>Choose a market and refresh to retrieve recent headlines.</span></div>}
    <div className="newsList">{items.map(item => <article className="result newsItem" key={item.id}>
      <div className="newsMeta"><span>{item.source}</span><span>{item.date ? new Date(item.date).toLocaleString() : "Time unavailable"}</span></div>
      <h3>{item.title}</h3>
      {item.description && <p>{item.description}</p>}
      <div className="newsBottom"><small>{classify(item.title)}</small>{item.link && <a href={item.link} target="_blank" rel="noreferrer">OPEN SOURCE <ExternalLink size={13} /></a>}</div>
    </article>)}</div>
    <p className="analysisHint">Feed: Google News RSS via RSS2JSON. Availability and article timestamps depend on the upstream providers. Headlines may be delayed, duplicated or incomplete.</p>
  </section>;
}
