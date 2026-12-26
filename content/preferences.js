/* AI Reader — preferences pane script (runs in the prefs sandbox) */
/* NOTE: Zotero loads this script BEFORE the pane markup is inserted into the
   DOM, so we must wait for the elements to appear before binding. */

(function () {
  function pget(key) {
    return Zotero.Prefs.get("aireader." + key);
  }
  function pset(key, val) {
    try { Zotero.Prefs.set("aireader." + key, val); } catch (e) {}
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
        const AR = (typeof Zotero !== "undefined" && Zotero.AIReader) || null;
        resp = (AR && typeof AR._withProxyScope === "function")
          ? await AR._withProxyScope(req.url, () => fetchFn(req.url, fetchOpts))
          : await fetchFn(req.url, fetchOpts);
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

  // ---- ACP preferences wiring (delegates to Zotero.AIReader when loaded) ----
  function attachAcpUI() {
    const backendEl = document.getElementById("aireader-backend");
    const httpSec = document.getElementById("aireader-http-section");
    const acpSec = document.getElementById("aireader-acp-section");
    if (!backendEl || !httpSec || !acpSec) return;
    if (backendEl._aireaderAcpBound) return;
    backendEl._aireaderAcpBound = true;

    const agentSel = document.getElementById("aireader-acp-agent");
    const scanBtn = document.getElementById("aireader-acp-scan");
    const testBtn = document.getElementById("aireader-acp-test");
    const statusEl = document.getElementById("aireader-acp-status");
    const cmdIn = document.getElementById("aireader-acp-cmd");
    const argsIn = document.getElementById("aireader-acp-args");
    const envIn = document.getElementById("aireader-acp-env");
    const saveOvBtn = document.getElementById("aireader-acp-save-override");
    const delBtn = document.getElementById("aireader-acp-del-custom");
    const trustBtn = document.getElementById("aireader-acp-trust-toggle");
    const newName = document.getElementById("aireader-acp-new-name");
    const newCmd = document.getElementById("aireader-acp-new-cmd");
    const newArgs = document.getElementById("aireader-acp-new-args");
    const addBtn = document.getElementById("aireader-acp-add-custom");

    const getAR = () => (typeof Zotero !== "undefined" && Zotero.AIReader) || null;
    let lastDiscovery = [];
    let acpTesting = false;

    const syncVisibility = () => {
      const mode = String((backendEl && backendEl.value) || pget("backend") || "http").trim();
      const isAcp = mode === "acp";
      try { httpSec.style.display = isAcp ? "none" : ""; } catch (e) {}
      try { acpSec.style.display = isAcp ? "" : "none"; } catch (e) {}
      const AR = getAR();
      if (AR && AR._acpRefreshAllModelPills) AR._acpRefreshAllModelPills();
    };

    const refreshAgentDetails = () => {
      const AR = getAR();
      if (!AR || !agentSel) return;
      const aid = agentSel.value || AR._acpActiveAgentId();
      const agent = AR._acpAgentById(aid);
      const pref = AR._acpAgentPref(aid);
      const disc = lastDiscovery.find((d) => d.agent && d.agent.id === aid);
      if (cmdIn) {
        cmdIn.value = pref.commandOverride || "";
        cmdIn.placeholder = (disc && disc.command) ? ("自动探测：" + disc.command) : ("默认命令：" + (agent ? agent.command : aid));
      }
      if (argsIn) {
        argsIn.value = pref.argsOverride || "";
        argsIn.placeholder = "默认参数：" + ((agent && agent.args && agent.args.length) ? agent.args.join(" ") : "（无）");
      }
      if (envIn) {
        const hasEnv = pref.env && Object.keys(pref.env).length > 0;
        envIn.value = hasEnv ? JSON.stringify(pref.env) : "";
      }
      if (delBtn) delBtn.style.display = (agent && !agent.builtin) ? "" : "none";
      if (trustBtn) {
        const trusted = AR._acpIsAgentTrusted(aid);
        trustBtn.setAttribute("label", trusted ? "已信任（点击重置首次授权）" : "标记为已信任");
      }
      if (statusEl && disc) {
        const badge = disc.status === "ready" ? "✓ 已就绪" : (disc.status.startsWith("adapter-npx") ? "⚡ 适配器" : "✗ 未检测到");
        setResult(statusEl, disc.status === "missing" ? "#b91c1c" : "#15803d", badge + " · " + (disc.hint || ""));
      }
    };

    const populateAgents = (discList) => {
      const AR = getAR();
      if (!AR || !agentSel) return;
      lastDiscovery = Array.isArray(discList) ? discList : [];
      const curId = AR._acpActiveAgentId();
      agentSel.textContent = "";
      const agents = AR._acpAllAgents();
      const byId = new Map(lastDiscovery.map((d) => [d.agent.id, d]));
      for (const a of agents) {
        const opt = document.createElementNS("http://www.w3.org/1999/xhtml", "option");
        opt.value = a.id;
        const d = byId.get(a.id);
        const tag = !d ? "" : (d.status === "ready" ? "  [✓ 已就绪]" : (d.status.startsWith("adapter-npx") ? "  [⚡ npx]" : "  [未安装]"));
        opt.textContent = a.name + (a.builtin ? "" : " (自定义)") + tag;
        if (a.id === curId) opt.selected = true;
        agentSel.appendChild(opt);
      }
      refreshAgentDetails();
    };

    const runScan = async (force) => {
      const AR = getAR();
      if (!AR) return;
      if (statusEl) setResult(statusEl, "", "正在扫描本机 ACP Agent…");
      try {
        const list = await AR.acpDiscoverAgents(!!force);
        populateAgents(list);
      } catch (e) {
        if (statusEl) setResult(statusEl, "red", "扫描失败：" + (e.message || e));
      }
    };

    const runAcpTest = async () => {
      const AR = getAR();
      if (!AR || acpTesting) return;
      acpTesting = true;
      const aid = (agentSel && agentSel.value) || AR._acpActiveAgentId();
      setResult(statusEl, "", "正在启动并握手 " + aid + " (ACP)…");
      try {
        const meta = await AR.acpProbeAgent(aid, { force: true });
        const name = (meta.agentInfo && (meta.agentInfo.title || meta.agentInfo.name)) || aid;
        const ver = (meta.agentInfo && meta.agentInfo.version) ? (" v" + meta.agentInfo.version) : "";
        const mCount = (meta.config && meta.config.modelOption && meta.config.modelOption.options) ? meta.config.modelOption.options.length : 0;
        const caps = meta.capabilities || {};
        const pCaps = caps.promptCapabilities || caps.prompt_capabilities || {};
        const mCaps = caps.mcpCapabilities || caps.mcp_capabilities || {};
        const extra = [
          meta.authStatus && meta.authStatus.label ? meta.authStatus.label : null,
          mCount ? (mCount + " 个模型") : "服务端管理模型",
          pCaps.image ? "支持识图" : "纯文本",
          mCaps.http ? "HTTP MCP" : "Stdio MCP",
        ].filter(Boolean).join(" · ");
        setResult(statusEl, "green", "OK · " + name + ver + " · " + extra);
        if (AR._acpRefreshAllModelPills) AR._acpRefreshAllModelPills();
      } catch (e) {
        setResult(statusEl, "red", AR._acpFriendlyError ? AR._acpFriendlyError(e, aid) : String(e.message || e));
      } finally {
        acpTesting = false;
      }
    };

    backendEl.addEventListener("command", syncVisibility);
    backendEl.addEventListener("change", syncVisibility);

    if (agentSel) {
      agentSel.addEventListener("change", () => {
        pset("acpAgentId", agentSel.value);
        refreshAgentDetails();
        const AR = getAR();
        if (AR && AR._acpRefreshAllModelPills) AR._acpRefreshAllModelPills();
      });
    }
    if (scanBtn) {
      const h = () => runScan(true);
      scanBtn.addEventListener("command", h);
    }
    if (testBtn) {
      const h = () => runAcpTest();
      testBtn.addEventListener("command", h);
    }
    if (saveOvBtn) {
      saveOvBtn.addEventListener("command", () => {
        const AR = getAR();
        if (!AR || !agentSel) return;
        const aid = agentSel.value;
        let parsedEnv = {};
        const rawEnv = (envIn && envIn.value || "").trim();
        if (rawEnv) {
          try {
            parsedEnv = JSON.parse(rawEnv);
            if (!parsedEnv || typeof parsedEnv !== "object" || Array.isArray(parsedEnv)) throw new Error("需为 JSON 对象");
          } catch (e) {
            setResult(statusEl, "red", "环境变量 JSON 格式错误：" + (e.message || e));
            return;
          }
        }
        AR._acpSetAgentPref(aid, {
          commandOverride: (cmdIn && cmdIn.value || "").trim(),
          argsOverride: (argsIn && argsIn.value || "").trim(),
          env: parsedEnv,
        });
        AR._acpDiscoveryCache = null;
        AR._acpMetaCache.delete(aid);
        setResult(statusEl, "green", "已保存 " + aid + " 设置，下次连接生效。");
        runScan(false);
      });
    }
    if (delBtn) {
      delBtn.addEventListener("command", () => {
        const AR = getAR();
        if (!AR || !agentSel) return;
        AR._acpDeleteCustomAgent(agentSel.value);
        populateAgents([]);
        runScan(false);
        if (AR._acpRefreshAllModelPills) AR._acpRefreshAllModelPills();
      });
    }
    if (trustBtn) {
      trustBtn.addEventListener("command", () => {
        const AR = getAR();
        if (!AR || !agentSel) return;
        const aid = agentSel.value;
        const next = !AR._acpIsAgentTrusted(aid);
        AR._acpSetAgentTrusted(aid, next);
        refreshAgentDetails();
        setResult(statusEl, "green", next ? ("已信任 " + aid + "（默认放行工具调用）") : ("已重置 " + aid + " 的首次授权状态"));
      });
    }
    if (addBtn) {
      addBtn.addEventListener("command", () => {
        const AR = getAR();
        if (!AR) return;
        try {
          const entry = AR._acpAddCustomAgent({
            name: (newName && newName.value || "").trim(),
            command: (newCmd && newCmd.value || "").trim(),
            args: (newArgs && newArgs.value || "").trim(),
          });
          pset("acpAgentId", entry.id);
          if (newName) newName.value = "";
          if (newCmd) newCmd.value = "";
          if (newArgs) newArgs.value = "";
          setResult(statusEl, "green", "已添加自定义 Agent：" + entry.name);
          runScan(false);
          if (AR._acpRefreshAllModelPills) AR._acpRefreshAllModelPills();
        } catch (e) {
          setResult(statusEl, "red", String(e.message || e));
        }
      });
    }

    syncVisibility();
    populateAgents([]);
    runScan(false);
  }

  function attachProxyUI() {
    const modeEl = document.getElementById("aireader-proxy-mode");
    if (!modeEl || modeEl._aireaderProxyBound) return;
    modeEl._aireaderProxyBound = true;

    const urlRow = document.getElementById("aireader-proxy-url-row");
    const urlIn = document.getElementById("aireader-proxy-url");
    const noProxyRow = document.getElementById("aireader-no-proxy-row");
    const noProxyIn = document.getElementById("aireader-no-proxy");
    const statusEl = document.getElementById("aireader-proxy-status");
    const refreshBtn = document.getElementById("aireader-proxy-refresh");
    const getAR = () => (typeof Zotero !== "undefined" && Zotero.AIReader) || null;

    const syncProxyRows = () => {
      const m = String((modeEl && modeEl.value) || pget("proxyMode") || "auto").trim().toLowerCase();
      try { if (urlRow) urlRow.style.display = (m === "manual") ? "" : "none"; } catch (e) {}
      try { if (noProxyRow) noProxyRow.style.display = (m === "direct") ? "none" : ""; } catch (e) {}
    };

    const refreshStatus = async (force, invalidate) => {
      syncProxyRows();
      const AR = getAR();
      if (!AR || !statusEl || typeof AR.acpResolveProxy !== "function") return;
      if (invalidate) {
        AR._acpEnvCache = null;
        AR._acpShellProxyCache = null;
        AR._acpSysProxyCache = null;
        if (typeof AR._syncProxyFilter === "function") { try { AR._syncProxyFilter(); } catch (e) {} }
      }
      try {
        const res = await AR.acpResolveProxy({ force: !!force });
        const color = res.error ? "#b91c1c" : (res.source === "pac-only" ? "#b45309" : "#15803d");
        const prefix = res.error ? "⚠ " : (res.source === "pac-only" ? "ℹ " : "✓ ");
        setResult(statusEl, color, prefix + res.summary);
      } catch (e) {
        setResult(statusEl, "#b91c1c", "代理检测失败：" + (e.message || e));
      }
      if (invalidate && typeof AR.acpInvalidateProxy === "function") {
        // Recycle warm ACP connections in background so UI status updates instantly.
        Promise.resolve(AR.acpInvalidateProxy()).catch(() => {});
      }
    };

    const onChange = () => {
      // Flush current DOM values into prefs immediately (XUL preference binding
      // can lag behind input/change events by a tick).
      if (modeEl && modeEl.value) pset("proxyMode", modeEl.value);
      if (urlIn) pset("proxyURL", urlIn.value.trim());
      if (noProxyIn) pset("noProxy", noProxyIn.value.trim());
      refreshStatus(false, true);
    };

    modeEl.addEventListener("command", onChange);
    modeEl.addEventListener("change", onChange);
    if (urlIn) urlIn.addEventListener("change", onChange);
    if (noProxyIn) noProxyIn.addEventListener("change", onChange);
    if (refreshBtn) refreshBtn.addEventListener("command", () => refreshStatus(true, true));

    refreshStatus(false, false);
  }

  function attach() {
    const btn = document.getElementById("aireader-test");
    const result = document.getElementById("aireader-test-result");
    if (!btn || !result) return false;
    if (!btn._aireaderBound) {
      btn._aireaderBound = true;
      const handler = () => runTest(result);
      // XUL <button> fires "command"; also bind "click" as a safety net.
      btn.addEventListener("command", handler);
      btn.addEventListener("click", handler);
    }
    attachAcpUI();
    attachProxyUI();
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
