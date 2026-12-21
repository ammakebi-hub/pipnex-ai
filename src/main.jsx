import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import { Capacitor } from "@capacitor/core";
import { CapacitorUpdater } from "@capgo/capacitor-updater";
import "./style.css";

class AppErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error) {
    console.error("KYNTRA AI screen error:", error);
  }
  render() {
    if (this.state.failed) {
      return <main style={{minHeight:"100vh",background:"#07111f",color:"#e7f2ff",display:"grid",placeItems:"center",padding:24,fontFamily:"system-ui"}}>
        <section style={{maxWidth:440,textAlign:"center"}}>
          <h2>KYNTRA AI is recovering</h2>
          <p>The scanner screen hit an error. Your dashboard data has not been sent for trading. Reload the app to restore the screen.</p>
          <button style={{padding:"12px 18px",borderRadius:8,border:0,background:"#36b8e8",color:"#06111d",fontWeight:700}} onClick={() => window.location.reload()}>RELOAD KYNTRA AI</button>
        </section>
      </main>;
    }
    return this.props.children;
  }
}

createRoot(document.getElementById("root")).render(
  <React.StrictMode><AppErrorBoundary><App /></AppErrorBoundary></React.StrictMode>
);

if (Capacitor.isNativePlatform()) {
  CapacitorUpdater.notifyAppReady().catch(error => {
    console.warn("KYNTRA live-update readiness check failed", error);
  });
}

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(error => console.warn("KYNTRA offline shell registration failed", error));
  });
}
