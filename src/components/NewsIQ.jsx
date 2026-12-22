import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Newspaper, RefreshCw, ExternalLink, AlertTriangle, Search, CalendarDays, Clock } from "lucide-react";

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
  const [events, setEvents] = useState([]);
  const [calendarLoading, setCalendarLoading] = useState(false);
  const [calendarError, setCalendarError] = useState("");
  const [calendarUpdated, setCalendarUpdated] = useState("");
  const [impactFilter, setImpactFilter] = useState("High");
  const [now, setNow] = useState(Date.now());

  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(timer); }, []);

  const refreshCalendar = useCallback(async () => {
    setCalendarLoading(true); setCalendarError("");
    try {
      const response = await fetch("https://nfs.faireconomy.media/ff_calendar_thisweek.json", { cache: "no-store" });
      if (!response.ok) throw new Error("Calendar returned HTTP " + response.status);
      const payload = await response.json();
      if (!Array.isArray(payload)) throw new Error("Calendar response format was unexpected.");
      const parsed = payload.map((event, index) => ({
        id: event.id || event.date + event.title + index,
        title: event.title || "Economic event", currency: event.country || event.currency || "—",
        impact: String(event.impact || "Unknown"), date: event.date,
        forecast: event.forecast || "—", previous: event.previous || "—", actual: event.actual || "—"
      })).filter(event => event.date && !Number.isNaN(new Date(event.date).getTime()));
      setEvents(parsed); setCalendarUpdated(new Date().toLocaleString());
    } catch (err) { setCalendarError((err && err.message) || "Unable to load economic calendar."); }
    finally { setCalendarLoading(false); }
  }, []);

  const visibleEvents = useMemo(() => events.filter(event => impactFilter === "All" || event.impact.toLowerCase() === impactFilter.toLowerCase()).sort((a,b) => new Date(a.date)-new Date(b.date)), [events, impactFilter]);
  const countdown = date => { const ms = new Date(date).getTime() - now; if (ms <= 0) return "Released / in progress"; const mins = Math.floor(ms / 60000); const days = Math.floor(mins / 1440), hours = Math.floor((mins % 1440) / 60), rest = mins % 60; return days ? days + "d " + hours + "h" : hours ? hours + "h " + rest + "m" : rest + "m"; };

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
    <div className="newsSectionHead"><div><h3><CalendarDays size={16}/> Economic calendar</h3><p>Scheduled macro releases and impact labels.</p></div><button className="scan" type="button" disabled={calendarLoading} onClick={refreshCalendar}>{calendarLoading ? <RefreshCw className="spin"/> : <RefreshCw/>}{calendarLoading ? "LOADING…" : "REFRESH CALENDAR"}</button></div>
    <div className="calendarFilters"><label>Impact<select value={impactFilter} onChange={event => setImpactFilter(event.target.value)}><option>High</option><option>Medium</option><option>Low</option><option>All</option></select></label><small>{calendarUpdated ? "Updated " + calendarUpdated : "Load the latest weekly calendar"}</small></div>
    {calendarError && <div className="notice" role="alert">{calendarError}</div>}
    {!events.length && !calendarLoading && <div className="empty compactEmpty"><CalendarDays/><b>Economic calendar not loaded</b><span>Refresh to load this week's scheduled events.</span></div>}
    {!!visibleEvents.length && <div className="calendarList">{visibleEvents.map(event => <article className="result calendarItem" key={event.id}>
      <div className="newsMeta"><span>{event.currency}</span><span>{new Date(event.date).toLocaleString()}</span></div>
      <div className="calendarTitle"><b>{event.title}</b><span className={"impactTag " + event.impact.toLowerCase()}>{event.impact.toUpperCase()}</span></div>
      <div className="calendarValues"><span>Actual <b>{event.actual}</b></span><span>Forecast <b>{event.forecast}</b></span><span>Previous <b>{event.previous}</b></span></div>
      <div className="calendarCountdown"><Clock size={13}/><b>{countdown(event.date)}</b></div>
    </article>)}</div>}
    <p className="analysisHint">Calendar source: Forex Factory weekly public calendar feed. Times are displayed in your device's local timezone. Event times and values may be revised; check the original source before trading.</p>
    <div className="notice"><AlertTriangle /><span><b>Context only:</b> headlines and event impact labels are not validated market sentiment and are not trade signals. Consider avoiding entries around high-impact releases according to your risk rules.</span></div>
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
