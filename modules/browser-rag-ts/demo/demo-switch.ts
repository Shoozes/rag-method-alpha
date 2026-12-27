export const MEMORY_CHAT_URL = "https://shoozes.github.io/rag-method-alpha/model-chat/?memory=1";

// Both demos can render the same header without loading the other application.
export function demoSwitch(current: "atlas" | "chat"): string {
  const atlas = `<svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="m7 12 7-6m-7 9 8 3m2-10 1 8"/><circle cx="5" cy="14" r="3"/>
    <circle cx="16" cy="5" r="3"/><circle cx="18" cy="19" r="2.5"/>
  </svg><span><span class="demo-prefix">Knowledge </span>Atlas</span>`;
  const chat = `<svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M21 11c0 4.4-4 8-9 8a10 10 0 0 1-3.7-.7L3 21l1.3-5.8A7 7 0 0 1 3 11c0-4.4 4-8 9-8s9 3.6 9 8Z"/>
    <path d="M8 11h.1m3.9 0h.1m3.9 0h.1"/>
  </svg><span><span class="demo-prefix">Memory </span>Chat</span>`;
  const link = (href: string, label: string) => `<a href="${href}" rel="noopener noreferrer">${label}
    <svg class="demo-external" aria-hidden="true" viewBox="0 0 24 24"><path d="M6 18 18 6M8 6h10v10"/></svg>
    <span class="demo-hint"> (opens in a new tab)</span>
  </a>`;
  return `<nav class="demo-switch" aria-label="Demos">
    ${current === "atlas" ? `<h1 aria-current="page">${atlas}</h1>` : link("../browser/?vault=threejs", atlas)}
    ${current === "chat" ? `<span aria-current="page">${chat}</span>` : link(MEMORY_CHAT_URL, chat)}
  </nav>`;
}
