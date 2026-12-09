/* AI Reader — preferences pane script (runs in the prefs sandbox) */
/* NOTE: Zotero loads this script BEFORE the pane markup is inserted into the
   DOM, so we must wait for the elements to appear before binding. */

(function () {
  function pget(key) {
    return Zotero.Prefs.get("aireader." + key);
  }

  function normBase(raw) {
    let b = (raw || "").trim().replace(/\/+$/, "");
    if (!b) return b;
    const m = b.match(/^http:\/\/([^/]+)/);
    if (m && !/^(localhost|127\.|0\.0\.0\.0|\[?::1)/i.test(m[1])) b = b.replace(/^http:\/\//i, "https://");
    if (/^https?:\/\/[^/]+$/.test(b)) b += "/v1"; // bare host -> add /v1
    return b;
  }

  function autoFmt(model) {
    const m = (model || "").toLowerCase();
    if (/claude/.test(m)) return "anthropic";
    if (/gpt-oss/.test(m)) return "chat";
    if (/\bgpt\b|gpt-|^o[1-9]|\bo[1-9]-|openai|davinci/.test(m)) return "responses";
    return "chat";
  }

  function fmtNow() {
    const f = (pget("apiFormat") || "auto").trim();
    if (["chat", "responses", "anthropic"].includes(f)) return f;
    return autoFmt(pget("model"));
  }

  function buildReq(fmt, base, model, key) {
    const msgs = [{ role: "user", content: "ping" }];
    if (fmt === "responses") {
      return { url: base + "/responses", headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
        body: { model, input: msgs, max_output_tokens: 16, stream: false } };
    }
    if (fmt === "anthropic") {
      return { url: base + "/messages", headers: { "Content-Type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
        body: { model, messages: msgs, max_tokens: 16, stream: false } };
    }
    return { url: base + "/chat/completions", headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
      body: { model, messages: msgs, max_tokens: 16, stream: false } };
  }

  let testing = false;
  function setResult(result, color, text) {
    try { result.style.color = color; result.textContent = text; } catch (e) {}
  }
  async function runTest(result) {
    if (testing) return;
    testing = true;
    setResult(result, "", "…");
    try {
      const base = normBase(pget("baseURL"));
      if (!base) throw new Error("Base URL 为空");
      if (!pget("apiKey")) throw new Error("API Key 为空");
      const fmt = fmtNow();
      const req = buildReq(fmt, base, pget("model"), pget("apiKey"));
      const g = (typeof window !== "undefined") ? window : globalThis;
      const AC = g.AbortController || (typeof AbortController === "function" ? AbortController : null);
      const setT = g.setTimeout || (typeof setTimeout === "function" ? setTimeout : null);
      const clrT = g.clearTimeout || (typeof clearTimeout === "function" ? clearTimeout : null);
      const fetchFn = g.fetch || (typeof fetch === "function" ? fetch : null);
      if (!fetchFn) throw new Error("fetch 不可用");
      const ctrl = AC ? new AC() : null;
      let timedOut = false;
      const timer = (ctrl && setT) ? setT(() => { timedOut = true; try { ctrl.abort(); } catch (e) {} }, 20000) : null;
      let resp, raw;
      try {
        const fetchOpts = { method: "POST", headers: req.headers, body: JSON.stringify(req.body) };
        if (ctrl) fetchOpts.signal = ctrl.signal;
        resp = await fetchFn(req.url, fetchOpts);
        raw = await resp.text();
      } catch (e) {
        if (timedOut) throw new Error("连接超时（20s），请检查 Base URL、网络或代理。");
        throw e;
      } finally {
        if (timer != null && clrT) { try { clrT(timer); } catch (e) {} }
      }
      if (!resp.ok) {
        // Real server response, not a masked hint.
        throw new Error("HTTP " + resp.status + " " + resp.statusText + " @ " + req.url + "\n" + raw.slice(0, 600));
      }
      let data;
      try { data = JSON.parse(raw); }
      catch (e) { throw new Error("响应不是 JSON @ " + req.url + "\n实际返回：\n" + raw.slice(0, 600)); }
      if (data.error) throw new Error((data.error.message || JSON.stringify(data.error)));
      setResult(result, "green", "OK · " + (data.model || pget("model") || "连通") + " · " + fmt);
    } catch (e) {
      setResult(result, "red", String(e.message || e));
    } finally {
      testing = false;
    }
  }

  function attach() {
    const btn = document.getElementById("aireader-test");
    const result = document.getElementById("aireader-test-result");
    if (!btn || !result) return false;
    if (btn._aireaderBound) return true;
    btn._aireaderBound = true;
    const handler = () => runTest(result);
    // XUL <button> fires "command"; also bind "click" as a safety net.
    btn.addEventListener("command", handler);
    btn.addEventListener("click", handler);
    return true;
  }

  // The pane markup is inserted asynchronously after this script runs, so
  // retry until the button exists (up to ~4s).
  let tries = 0;
  (function retry() {
    if (attach()) return;
    if (tries++ > 40) {
      Zotero.debug("[AIReader] prefs: test button not found after retries");
      return;
    }
    setTimeout(retry, 100);
  })();
})();
