/* AI Reader — Zotero bootstrap entry point */

var AIReader;

function install() {}
function uninstall() {}

async function startup({ id, version, rootURI }) {
  // Vendored rendering libs (define globals `marked` and `katex` in this scope).
  try { Services.scriptloader.loadSubScript(rootURI + "content/vendor/marked.min.js"); } catch (e) { Zotero.logError(e); }
  try { Services.scriptloader.loadSubScript(rootURI + "content/vendor/katex/katex.min.js"); } catch (e) { Zotero.logError(e); }
  // Load the main module into this bootstrap sandbox (defines global AIReader).
  Services.scriptloader.loadSubScript(rootURI + "content/aireader.js");
  // Domain modules — each Object.assign(AIReader, …) onto the core above.
  try { Services.scriptloader.loadSubScript(rootURI + "content/net.js"); } catch (e) { Zotero.logError(e); }
  // Agent Client Protocol (ACP) backend: agent discovery/registry, in-process MCP bridge, and ACP v1 client.
  try { Services.scriptloader.loadSubScript(rootURI + "content/acp-registry.js"); } catch (e) { Zotero.logError(e); }
  try { Services.scriptloader.loadSubScript(rootURI + "content/acp-mcp.js"); } catch (e) { Zotero.logError(e); }
  try { Services.scriptloader.loadSubScript(rootURI + "content/acp.js"); } catch (e) { Zotero.logError(e); }
  // Share/deck generation prompts + the maintained skill core (presets / voices).
  try { Services.scriptloader.loadSubScript(rootURI + "content/prompts.js"); } catch (e) { Zotero.logError(e); }
  // Share generator (article/deck/one-pager) + full-text translate pipeline.
  try { Services.scriptloader.loadSubScript(rootURI + "content/share.js"); } catch (e) { Zotero.logError(e); }
  // Block model + context builders + snapshot navigation.
  try { Services.scriptloader.loadSubScript(rootURI + "content/blocks.js"); } catch (e) { Zotero.logError(e); }
  // Per-document capability strategy (PDF vs HTML/EPUB/text) — one source of truth.
  try { Services.scriptloader.loadSubScript(rootURI + "content/docreader.js"); } catch (e) { Zotero.logError(e); }
  // Read-&-annotate agent + annotation writers + directive application.
  try { Services.scriptloader.loadSubScript(rootURI + "content/annotate.js"); } catch (e) { Zotero.logError(e); }
  // Agent tool-calling loop + web tools + scholarly discovery.
  try { Services.scriptloader.loadSubScript(rootURI + "content/tools.js"); } catch (e) { Zotero.logError(e); }
  // Conversation (history/compaction/send) + multi-paper compare + persistence.
  try { Services.scriptloader.loadSubScript(rootURI + "content/chat.js"); } catch (e) { Zotero.logError(e); }
  // Panel UI + rendering + reader selection popup (loaded last; carries _el/setStatus/requireKey).
  try { Services.scriptloader.loadSubScript(rootURI + "content/ui.js"); } catch (e) { Zotero.logError(e); }
  // Share HTML → PNG screenshot + visual self-review (needs ui's buildVisionMessages).
  try { Services.scriptloader.loadSubScript(rootURI + "content/capture.js"); } catch (e) { Zotero.logError(e); }
  // Model-driven share agent loop (needs capture's screenshot/vision + share builders).
  try { Services.scriptloader.loadSubScript(rootURI + "content/share-agent.js"); } catch (e) { Zotero.logError(e); }
  AIReader.init({ id, version, rootURI });
  await AIReader.registerAll();
}

async function shutdown() {
  if (AIReader) {
    try {
      const flush = Promise.resolve().then(() => AIReader.unregisterAll()).catch(() => {});
      let setT = null, clrT = null;
      try {
        if (typeof ChromeUtils !== "undefined" && typeof ChromeUtils.importESModule === "function") {
          const tmod = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
          if (tmod && typeof tmod.setTimeout === "function") { setT = tmod.setTimeout; clrT = tmod.clearTimeout; }
        }
      } catch (e) {}
      if (!setT && typeof setTimeout === "function") { setT = setTimeout; clrT = clearTimeout; }
      if (!setT && typeof Zotero !== "undefined" && Zotero.getMainWindow) {
        const win = Zotero.getMainWindow();
        if (win && !win.closed && typeof win.setTimeout === "function") {
          setT = win.setTimeout.bind(win);
          clrT = win.clearTimeout ? win.clearTimeout.bind(win) : null;
        }
      }
      if (setT) {
        let timer = null;
        const deadline = new Promise((r) => { try { timer = setT(r, 2000); } catch (e) { r(); } });
        await Promise.race([flush, deadline]);
        if (timer != null && clrT) { try { clrT(timer); } catch (e) {} }
      } else {
        await flush;
      }
    } catch (e) {}
    AIReader = undefined;
  }
}

// When the main window opens/closes after startup, (re)attach UI if needed.
function onMainWindowLoad({ window }) {
  AIReader?.onMainWindowLoad?.(window);
}
function onMainWindowUnload({ window }) {
  AIReader?.onMainWindowUnload?.(window);
}
