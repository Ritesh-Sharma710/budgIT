import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";

const container = document.getElementById("root");
if (!container) throw new Error("Root element #root was not found in index.html");

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Offline support is a progressive enhancement: register only in production
// builds, after the first paint, and never let a registration failure break
// the app. The service worker caches the app shell so the local-first
// experience keeps working without a network connection.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // Ignore: the app remains fully usable online.
    });
  });
}
