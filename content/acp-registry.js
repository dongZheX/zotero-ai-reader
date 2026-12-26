/* acp-registry.js — ACP agent presets, custom agent profiles, cross-platform
 * PATH resolution (for macOS/Linux/Windows GUI Zotero where $PATH is minimal),
 * local agent auto-discovery, and per-agent preference persistence.
 * Loaded after net.js; attaches to global AIReader via Object.assign.
 */

Object.assign(AIReader, {
  ACP_BUILTIN_AGENTS: [
    {
      id: "agy",
      name: "Antigravity (agy)",
      shortName: "agy",
      builtin: true,
      command: "agy",
      args: ["acp"],
      lightArgs: ["acp", "--include-default-customizations=false"],
      altBins: ["agy"],
      loginHint: "在终端运行 agy login 或 agy acp --login 登录",
    },
    {
      id: "claude-code",
      name: "Claude Code",
      shortName: "claude",
      builtin: true,
      command: "claude-agent-acp",
      args: [],
      lightArgs: null,
      altBins: ["claude-agent-acp", "claude-code-acp"],
      npxFallback: {
        cliBin: "claude",
        pkg: "@agentclientprotocol/claude-agent-acp",
        args: [],
      },
      loginHint: "在终端运行 claude login 登录（或配置 ANTHROPIC_API_KEY / API key helper）",
    },
    {
      id: "codex",
      name: "Codex",
      shortName: "codex",
      builtin: true,
      command: "codex-acp",
      args: [],
      lightArgs: null,
      altBins: ["codex-acp"],
      npxFallback: {
        cliBin: "codex",
        pkg: "@agentclientprotocol/codex-acp",
        args: [],
      },
      loginHint: "在终端运行 codex login 登录（或检查 ~/.codex/config.toml 与 OPENAI_API_KEY）",
    },
    {
      id: "gemini",
      name: "Gemini CLI",
      shortName: "gemini",
      builtin: true,
      command: "gemini",
      args: ["--acp"],
      lightArgs: null,
      altBins: ["gemini"],
      loginHint: "在终端运行 gemini 完成 Google 账号登录",
    },
    {
      id: "opencode",
      name: "OpenCode",
      shortName: "opencode",
      builtin: true,
      command: "opencode",
      args: ["acp"],
      lightArgs: null,
      altBins: ["opencode"],
      loginHint: "在终端运行 opencode auth login 配置凭证",
    },
  ],

  _acpEnvCache: null,
  _acpShellProxyCache: null,
  _acpSysProxyCache: null,
  _acpDiscoveryCache: null,
  _ACP_LOOPBACK_NO_PROXY: ["127.0.0.1", "localhost", "::1", "[::1]"],

  _isACP() {
    return String(this.getPref("backend") || "http").trim().toLowerCase() === "acp";
  },

  _acpProxyMode() {
    const m = String(this.getPref("proxyMode") || "auto").trim().toLowerCase();
    return (m === "manual" || m === "direct") ? m : "auto";
  },

  _acpProxyURLPref() {
    return String(this.getPref("proxyURL") || "").trim();
  },

  _acpNoProxyPref() {
    return String(this.getPref("noProxy") || "").trim();
  },

  // Parse & validate a user/system proxy URL. Tolerates bare host:port (defaults
  // to http://) and supports http / https / socks / socks5 / socks5h / socks4 / socks4a.
  _acpParseProxyURL(raw) {
    let s = String(raw || "").trim();
    if (!s) return { ok: false, error: "代理地址为空" };
    if (/[\r\n\s]/.test(s)) return { ok: false, error: "代理地址不能包含空白字符" };
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s)) s = "http://" + s;
    let u;
    try { u = new URL(s); } catch (e) { return { ok: false, error: "代理地址格式无效：" + raw }; }
    const scheme = String(u.protocol || "").replace(/:$/, "").toLowerCase();
    const schemeMap = {
      http: { geckoType: "http", defPort: 80, proxyDNS: false },
      https: { geckoType: "https", defPort: 443, proxyDNS: false },
      socks: { geckoType: "socks", defPort: 1080, proxyDNS: true },
      socks5: { geckoType: "socks", defPort: 1080, proxyDNS: true },
      socks5h: { geckoType: "socks", defPort: 1080, proxyDNS: true },
      socks4: { geckoType: "socks4", defPort: 1080, proxyDNS: false },
      socks4a: { geckoType: "socks4", defPort: 1080, proxyDNS: true },
    };
    const info = schemeMap[scheme];
    if (!info) return { ok: false, error: "不支持的代理协议：" + scheme + "（支持 http / https / socks5 / socks5h / socks4）" };
    const host = String(u.hostname || "").replace(/^\[|\]$/g, "").trim();
    if (!host) return { ok: false, error: "代理主机名为空" };
    const port = u.port ? parseInt(u.port, 10) : info.defPort;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return { ok: false, error: "代理端口无效（需为 1-65535）：" + u.port };
    }
    const dec = (v) => { try { return decodeURIComponent(v || ""); } catch (e) { return String(v || ""); } };
    const username = u.username ? dec(u.username) : "";
    const password = u.password ? dec(u.password) : "";
    const authPart = username ? (encodeURIComponent(username) + (password ? ":" + encodeURIComponent(password) : "") + "@") : "";
    const hostFmt = host.includes(":") ? ("[" + host + "]") : host;
    const normScheme = scheme === "socks" ? "socks5" : scheme;
    const url = normScheme + "://" + authPart + hostFmt + ":" + port;
    return {
      ok: true,
      url,
      displayUrl: normScheme + "://" + (username ? "***@" : "") + hostFmt + ":" + port,
      scheme: normScheme,
      geckoType: info.geckoType,
      host,
      port,
      username,
      password,
      proxyDNS: info.proxyDNS,
    };
  },

  // Merge multiple NO_PROXY strings/arrays while ALWAYS keeping loopback hosts
  // (127.0.0.1, localhost, ::1, [::1]) so ACP agents never route Zotero's local
  // loopback MCP server through an external proxy.
  _acpMergeNoProxy(...parts) {
    const seen = new Set();
    const out = [];
    const addToken = (tok) => {
      const t = String(tok || "").trim();
      if (!t) return;
      const k = t.toLowerCase();
      if (seen.has(k)) return;
      seen.add(k);
      out.push(t);
    };
    for (const lb of this._ACP_LOOPBACK_NO_PROXY) addToken(lb);
    for (const p of parts) {
      if (!p) continue;
      const items = Array.isArray(p) ? p : String(p).split(/[,\s;]+/);
      for (const it of items) addToken(it);
    }
    return out.join(",");
  },

  _acpHostMatchesNoProxy(host, noProxyStr) {
    const h = String(host || "").trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
    if (!h) return false;
    if (h === "localhost" || h === "127.0.0.1" || h === "::1" || /^127\./.test(h)) return true;
    const entries = String(noProxyStr || "").split(/[,\s;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
    for (let raw of entries) {
      if (raw === "*") return true;
      // Strip optional :port (careful with IPv6 literals)
      if (raw.startsWith("[")) {
        raw = raw.replace(/^\[([^\]]+)\](?::\d+)?$/, "$1");
      } else if ((raw.match(/:/g) || []).length === 1) {
        raw = raw.replace(/:\d+$/, "");
      }
      raw = raw.replace(/^\*\./, ".").replace(/\.+$/, "");
      if (!raw) continue;
      if (raw.startsWith(".")) {
        const bare = raw.slice(1);
        if (h === bare || h.endsWith(raw)) return true;
      } else {
        if (h === raw || h.endsWith("." + raw)) return true;
      }
    }
    return false;
  },

  // Read Zotero/Gecko's native network.proxy.* preferences (if manually configured).
  _acpReadZoteroProxyPrefs() {
    try {
      const sprefs = (typeof Services !== "undefined" && Services && Services.prefs) ? Services.prefs : null;
      if (!sprefs) return null;
      const getInt = (k, d) => { try { return sprefs.getIntPref(k, d); } catch (e) { return d; } };
      const getStr = (k, d) => { try { return sprefs.getStringPref(k, d); } catch (e) { return d; } };
      const getBool = (k, d) => { try { return sprefs.getBoolPref(k, d); } catch (e) { return d; } };
      const ptype = getInt("network.proxy.type", 5); // 0=direct, 1=manual, 2=PAC, 4=WPAD, 5=system
      if (ptype === 2) {
        const pacUrl = getStr("network.proxy.autoconfig_url", "").trim();
        return pacUrl ? { source: "zotero-pac", pacUrl } : null;
      }
      if (ptype !== 1) return null;
      const mkUrl = (scheme, host, port) => {
        const h = String(host || "").trim();
        const p = parseInt(port, 10);
        if (!h || !p || p < 1 || p > 65535) return "";
        return scheme + "://" + (h.includes(":") && !h.startsWith("[") ? "[" + h + "]" : h) + ":" + p;
      };
      const share = getBool("network.proxy.share_proxy_settings", false);
      const httpProxy = mkUrl("http", getStr("network.proxy.http", ""), getInt("network.proxy.http_port", 0));
      const httpsProxy = share && httpProxy
        ? httpProxy
        : mkUrl("http", getStr("network.proxy.ssl", ""), getInt("network.proxy.ssl_port", 0));
      const socksVer = getInt("network.proxy.socks_version", 5);
      const allProxy = mkUrl(socksVer === 4 ? "socks4" : "socks5", getStr("network.proxy.socks", ""), getInt("network.proxy.socks_port", 0));
      const noProxy = getStr("network.proxy.no_proxies_on", "").trim();
      if (!httpProxy && !httpsProxy && !allProxy) return null;
      return { source: "zotero", httpProxy, httpsProxy, allProxy, noProxy };
    } catch (e) {
      return null;
    }
  },

  // Parse output of macOS `scutil --proxy`. Pure helper (unit-tested in Node).
  _acpParseScutilProxy(text) {
    const s = String(text || "");
    if (!s.trim()) return null;
    const getVal = (key) => {
      const m = new RegExp("^\\s*" + key + "\\s*:\\s*(.+?)\\s*$", "m").exec(s);
      return m ? m[1].trim() : "";
    };
    const isOn = (key) => getVal(key) === "1";
    const mk = (scheme, hostKey, portKey) => {
      const h = getVal(hostKey);
      const p = parseInt(getVal(portKey), 10);
      if (!h || !p || p < 1 || p > 65535) return "";
      return scheme + "://" + (h.includes(":") && !h.startsWith("[") ? "[" + h + "]" : h) + ":" + p;
    };
    const httpProxy = isOn("HTTPEnable") ? mk("http", "HTTPProxy", "HTTPPort") : "";
    const httpsProxy = isOn("HTTPSEnable") ? mk("http", "HTTPSProxy", "HTTPSPort") : "";
    const allProxy = isOn("SOCKSEnable") ? mk("socks5", "SOCKSProxy", "SOCKSPort") : "";
    const pacUrl = isOn("ProxyAutoConfigEnable") ? getVal("ProxyAutoConfigURLString") : "";
    const exceptions = [];
    const exBlock = /ExceptionsList\s*:\s*<array>\s*\{([\s\S]*?)\}/m.exec(s);
    if (exBlock) {
      for (const line of exBlock[1].split("\n")) {
        const em = /^\s*\d+\s*:\s*(.+?)\s*$/.exec(line);
        if (em && em[1]) exceptions.push(em[1].trim());
      }
    }
    if (!httpProxy && !httpsProxy && !allProxy && !pacUrl) return null;
    return {
      source: (httpProxy || httpsProxy || allProxy) ? "macos" : "macos-pac",
      httpProxy,
      httpsProxy,
      allProxy,
      noProxy: exceptions.join(","),
      pacUrl,
    };
  },

  async _acpDetectMacOSProxy(force) {
    if (this._acpSysProxyCache !== null && !force) return this._acpSysProxyCache;
    const isMac = (typeof Zotero !== "undefined" && Zotero.isMac) && !this._acpIsWindows();
    const sp = this._acpGetSubprocess();
    if (!isMac || !sp || typeof sp.call !== "function") {
      this._acpSysProxyCache = false;
      return false;
    }
    try {
      const proc = await sp.call({
        command: "/usr/sbin/scutil",
        arguments: ["--proxy"],
        stderr: "ignore",
      });
      const readAll = (async () => {
        let out = "";
        while (true) {
          const chunk = await proc.stdout.readString();
          if (!chunk) break;
          out += chunk;
          if (out.length > 16384) break;
        }
        try { await proc.wait(); } catch (e) {}
        return out;
      })();
      const timer = new Promise((r) => setTimeout(() => { try { proc.kill(100); } catch (e) {} r(""); }, 1500));
      const raw = await Promise.race([readAll, timer]);
      const parsed = this._acpParseScutilProxy(raw);
      this._acpSysProxyCache = parsed || false;
      return this._acpSysProxyCache;
    } catch (e) {
      this._acpSysProxyCache = false;
      return false;
    }
  },

  // Resolve effective proxy configuration for both ACP subprocesses and Preferences UI.
  async acpResolveProxy(opts) {
    opts = opts || {};
    const mode = this._acpProxyMode();
    const userNoProxy = this._acpNoProxyPref();
    const baseNoProxy = this._acpMergeNoProxy(userNoProxy);

    if (mode === "direct") {
      return {
        mode: "direct",
        source: "direct",
        httpProxy: "",
        httpsProxy: "",
        allProxy: "",
        noProxy: baseNoProxy,
        pacUrl: "",
        error: null,
        summary: "直连模式（已屏蔽代理环境变量，HTTP 与 ACP 均直连）",
      };
    }

    if (mode === "manual") {
      const rawUrl = this._acpProxyURLPref();
      const parsed = this._acpParseProxyURL(rawUrl);
      if (!parsed.ok) {
        return {
          mode: "manual",
          source: "manual-invalid",
          httpProxy: "",
          httpsProxy: "",
          allProxy: "",
          noProxy: baseNoProxy,
          pacUrl: "",
          error: parsed.error,
          summary: "手动代理未生效：" + parsed.error,
        };
      }
      return {
        mode: "manual",
        source: "manual",
        parsed,
        httpProxy: parsed.url,
        httpsProxy: parsed.url,
        allProxy: parsed.url,
        noProxy: baseNoProxy,
        pacUrl: "",
        error: null,
        summary: "手动代理：" + parsed.displayUrl + "（HTTP 与 ACP 均生效 · 本机 MCP 回环已排除）",
      };
    }

    // mode === "auto": 1) login shell / process env -> 2) Zotero prefs -> 3) macOS scutil --proxy
    await this._acpResolveEnv(!!opts.force);
    const sp = this._acpShellProxyCache || {};
    const shellHttp = sp.HTTP_PROXY || sp.http_proxy || "";
    const shellHttps = sp.HTTPS_PROXY || sp.https_proxy || "";
    const shellAll = sp.ALL_PROXY || sp.all_proxy || "";
    const shellNo = sp.NO_PROXY || sp.no_proxy || "";
    if (shellHttp || shellHttps || shellAll) {
      const shown = shellHttps || shellHttp || shellAll;
      return {
        mode: "auto",
        source: "shell",
        httpProxy: shellHttp || shellHttps || "",
        httpsProxy: shellHttps || shellHttp || "",
        allProxy: shellAll || "",
        noProxy: this._acpMergeNoProxy(userNoProxy, shellNo),
        pacUrl: "",
        error: null,
        summary: "自动继承 Shell 代理：" + shown + "（本机 MCP 回环已排除）",
      };
    }

    const zp = this._acpReadZoteroProxyPrefs();
    if (zp && zp.source === "zotero") {
      const shown = zp.httpsProxy || zp.httpProxy || zp.allProxy;
      return {
        mode: "auto",
        source: "zotero",
        httpProxy: zp.httpProxy || "",
        httpsProxy: zp.httpsProxy || zp.httpProxy || "",
        allProxy: zp.allProxy || "",
        noProxy: this._acpMergeNoProxy(userNoProxy, zp.noProxy),
        pacUrl: "",
        error: null,
        summary: "自动继承 Zotero 代理：" + shown + "（本机 MCP 回环已排除）",
      };
    }

    const mp = await this._acpDetectMacOSProxy(!!opts.force);
    if (mp && mp.source === "macos") {
      const shown = mp.httpsProxy || mp.httpProxy || mp.allProxy;
      return {
        mode: "auto",
        source: "macos",
        httpProxy: mp.httpProxy || "",
        httpsProxy: mp.httpsProxy || mp.httpProxy || "",
        allProxy: mp.allProxy || "",
        noProxy: this._acpMergeNoProxy(userNoProxy, mp.noProxy),
        pacUrl: mp.pacUrl || "",
        error: null,
        summary: "自动继承 macOS 系统代理：" + shown + "（本机 MCP 回环已排除）",
      };
    }

    const pacUrl = (zp && zp.pacUrl) || (mp && mp.pacUrl) || "";
    if (pacUrl) {
      return {
        mode: "auto",
        source: "pac-only",
        httpProxy: "",
        httpsProxy: "",
        allProxy: "",
        noProxy: baseNoProxy,
        pacUrl,
        error: null,
        summary: "检测到系统 PAC 代理（直连 HTTP 自动生效；ACP Agent 若需代理请切换「手动指定」）",
      };
    }

    return {
      mode: "auto",
      source: "none",
      httpProxy: "",
      httpsProxy: "",
      allProxy: "",
      noProxy: baseNoProxy,
      pacUrl: "",
      error: null,
      summary: "自动模式：当前未检测到 HTTP/SOCKS 代理（直连）",
    };
  },

  // Apply resolved proxy settings to an ACP child process env, preserving per-agent
  // env overrides while unconditionally enforcing loopback NO_PROXY for local MCP.
  _acpApplyProxyToEnv(baseEnv, proxyRes, agentEnv, agentEnvOverride) {
    const out = Object.assign({}, baseEnv || {});
    const pkeys = ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"];
    const mode = (proxyRes && proxyRes.mode) || "auto";

    if (mode === "direct") {
      for (const k of pkeys) delete out[k];
    } else if (proxyRes && (proxyRes.httpProxy || proxyRes.httpsProxy || proxyRes.allProxy)) {
      if (proxyRes.httpProxy) { out.HTTP_PROXY = proxyRes.httpProxy; out.http_proxy = proxyRes.httpProxy; }
      else if (mode === "manual") { delete out.HTTP_PROXY; delete out.http_proxy; }
      if (proxyRes.httpsProxy) { out.HTTPS_PROXY = proxyRes.httpsProxy; out.https_proxy = proxyRes.httpsProxy; }
      else if (mode === "manual") { delete out.HTTPS_PROXY; delete out.https_proxy; }
      if (proxyRes.allProxy) { out.ALL_PROXY = proxyRes.allProxy; out.all_proxy = proxyRes.allProxy; }
      else if (mode === "manual") { delete out.ALL_PROXY; delete out.all_proxy; }
    }

    // Per-agent env overrides still take precedence if explicitly specified by the user.
    if (agentEnv && typeof agentEnv === "object") Object.assign(out, agentEnv);
    if (agentEnvOverride && typeof agentEnvOverride === "object") Object.assign(out, agentEnvOverride);

    // ALWAYS merge loopback hosts into both NO_PROXY and no_proxy so local HTTP MCP
    // (127.0.0.1:<ephemeral>) is never routed through an external proxy.
    const mergedNoProxy = this._acpMergeNoProxy(
      proxyRes && proxyRes.noProxy,
      out.NO_PROXY,
      out.no_proxy
    );
    out.NO_PROXY = mergedNoProxy;
    out.no_proxy = mergedNoProxy;
    return out;
  },

  async acpInvalidateProxy() {
    this._acpEnvCache = null;
    this._acpShellProxyCache = null;
    this._acpSysProxyCache = null;
    if (this._syncProxyFilter) { try { this._syncProxyFilter(); } catch (e) {} }
    if (this._acpDropPaperSessionsForAgent && this._acpCloseSlot) {
      try {
        this._acpDropPaperSessionsForAgent(null);
        await Promise.allSettled([this._acpCloseSlot("primary"), this._acpCloseSlot("light")]);
      } catch (e) {}
    }
  },

  _acpPermissionPolicy() {
    const p = String(this.getPref("acpPermissionPolicy") || "trust-first").trim();
    if (["trust-first", "auto-safe", "ask", "auto-all"].includes(p)) return p;
    return "trust-first";
  },

  _acpUseLightHelpers() {
    const v = this.getPref("acpLightHelpers");
    return v !== false && v !== "false" && v !== 0 && v !== "0";
  },

  _acpParseJSONPref(key, fallback) {
    try {
      const raw = this.getPref(key);
      if (raw && typeof raw === "object") return raw;
      if (!raw || !String(raw).trim()) return fallback;
      const parsed = JSON.parse(String(raw));
      return parsed != null ? parsed : fallback;
    } catch (e) {
      return fallback;
    }
  },

  _acpSetJSONPref(key, val) {
    try { Zotero.Prefs.set("aireader." + key, JSON.stringify(val)); } catch (e) { this.log("acpSetJSONPref " + key + ": " + e); }
  },

  _acpCustomAgents() {
    const arr = this._acpParseJSONPref("acpAgents", []);
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((a) => a && typeof a === "object" && a.id && a.command)
      .map((a) => ({
        id: String(a.id).trim(),
        name: String(a.name || a.id).trim(),
        shortName: String(a.shortName || a.name || a.id).trim().slice(0, 16),
        builtin: false,
        command: String(a.command).trim(),
        args: Array.isArray(a.args) ? a.args.map(String) : this._acpSplitArgs(a.args),
        lightArgs: Array.isArray(a.lightArgs) ? a.lightArgs.map(String) : (a.lightArgs ? this._acpSplitArgs(a.lightArgs) : null),
        env: (a.env && typeof a.env === "object") ? Object.assign({}, a.env) : {},
        cwd: a.cwd ? String(a.cwd).trim() : "",
        loginHint: a.loginHint ? String(a.loginHint) : "",
      }));
  },

  _acpSplitArgs(str) {
    if (Array.isArray(str)) return str.map(String);
    const s = String(str || "").trim();
    if (!s) return [];
    const out = [];
    let cur = "", q = null;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (q) {
        if (ch === "\\" && i + 1 < s.length) { cur += s[++i]; continue; }
        if (ch === q) { q = null; continue; }
        cur += ch;
      } else if (ch === '"' || ch === "'") {
        q = ch;
      } else if (/\s/.test(ch)) {
        if (cur) { out.push(cur); cur = ""; }
      } else {
        cur += ch;
      }
    }
    if (cur) out.push(cur);
    return out;
  },

  _acpAllAgentPrefs() {
    const o = this._acpParseJSONPref("acpAgentPrefs", {});
    return (o && typeof o === "object" && !Array.isArray(o)) ? o : {};
  },

  _acpAgentPref(agentId) {
    const all = this._acpAllAgentPrefs();
    const p = all[agentId];
    return (p && typeof p === "object") ? Object.assign({}, p) : {};
  },

  _acpSetAgentPref(agentId, patch) {
    if (!agentId || !patch) return;
    const all = this._acpAllAgentPrefs();
    const cur = (all[agentId] && typeof all[agentId] === "object") ? Object.assign({}, all[agentId]) : {};
    if (patch.configValues && cur.configValues) {
      patch = Object.assign({}, patch, { configValues: Object.assign({}, cur.configValues, patch.configValues) });
    }
    all[agentId] = Object.assign(cur, patch);
    this._acpSetJSONPref("acpAgentPrefs", all);
    return all[agentId];
  },

  _acpEscapeContextCommands(text) {
    // Antigravity (agy) triggers `/name` slash-commands anywhere after whitespace
    // inside text blocks. Inserting a zero-width space after `/` neutralizes
    // accidental commands in paper excerpts while keeping file paths intact
    // (pattern verified from Orca's antigravity-dialect.ts).
    return String(text || "").replace(/(^|[\s\u0085])\/(?=[^\s\u0085/]+(?![^\s\u0085]))/g, "$1/\u200b");
  },

  _acpIsAgentTrusted(agentId) {
    return !!this._acpAgentPref(agentId).trusted;
  },

  _acpSetAgentTrusted(agentId, trusted) {
    this._acpSetAgentPref(agentId, { trusted: !!trusted });
  },

  _acpAllAgents() {
    const custom = this._acpCustomAgents();
    const customIds = new Set(custom.map((a) => a.id));
    const list = [];
    for (const b of this.ACP_BUILTIN_AGENTS) {
      if (customIds.has(b.id)) continue; // custom with same id overrides builtin
      const pref = this._acpAgentPref(b.id);
      list.push(Object.assign({}, b, {
        commandOverride: pref.commandOverride ? String(pref.commandOverride).trim() : "",
        argsOverride: pref.argsOverride != null && String(pref.argsOverride).trim() !== "" ? this._acpSplitArgs(pref.argsOverride) : null,
        envOverride: (pref.env && typeof pref.env === "object") ? Object.assign({}, pref.env) : {},
      }));
    }
    for (const c of custom) {
      const pref = this._acpAgentPref(c.id);
      list.push(Object.assign({}, c, {
        commandOverride: pref.commandOverride ? String(pref.commandOverride).trim() : "",
        argsOverride: pref.argsOverride != null && String(pref.argsOverride).trim() !== "" ? this._acpSplitArgs(pref.argsOverride) : null,
        envOverride: Object.assign({}, c.env || {}, (pref.env && typeof pref.env === "object") ? pref.env : {}),
      }));
    }
    return list;
  },

  _acpAgentById(id) {
    const list = this._acpAllAgents();
    if (id) {
      const hit = list.find((a) => a.id === id);
      if (hit) return hit;
    }
    return list[0] || this.ACP_BUILTIN_AGENTS[0];
  },

  _acpActiveAgentId() {
    const id = String(this.getPref("acpAgentId") || "").trim();
    return id || "agy";
  },

  _acpActiveAgent() {
    return this._acpAgentById(this._acpActiveAgentId());
  },

  _acpAddCustomAgent(spec) {
    const name = String((spec && spec.name) || "").trim();
    const command = String((spec && spec.command) || "").trim();
    if (!command) throw new Error("命令 (command) 不能为空");
    let id = String((spec && spec.id) || "").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
    if (!id) id = (name || command).toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || ("custom-" + Date.now());
    const entry = {
      id,
      name: name || id,
      shortName: String((spec && spec.shortName) || name || id).trim().slice(0, 16),
      command,
      args: this._acpSplitArgs(spec && spec.args),
      lightArgs: (spec && spec.lightArgs) ? this._acpSplitArgs(spec.lightArgs) : null,
      env: (spec && spec.env && typeof spec.env === "object") ? spec.env : {},
      cwd: (spec && spec.cwd) ? String(spec.cwd).trim() : "",
      loginHint: (spec && spec.loginHint) ? String(spec.loginHint).trim() : "",
    };
    const arr = this._acpCustomAgents().filter((a) => a.id !== id);
    arr.push(entry);
    this._acpSetJSONPref("acpAgents", arr);
    this._acpDiscoveryCache = null;
    return entry;
  },

  _acpDeleteCustomAgent(id) {
    const arr = this._acpCustomAgents().filter((a) => a.id !== id);
    this._acpSetJSONPref("acpAgents", arr);
    if (this._acpActiveAgentId() === id) {
      try { Zotero.Prefs.set("aireader.acpAgentId", "agy"); } catch (e) {}
    }
    this._acpDiscoveryCache = null;
  },

  // ------------------------------------------------ Subprocess + PATH helpers
  _acpGetSubprocess() {
    if (this._acpSubprocessImpl) return this._acpSubprocessImpl;
    try {
      if (typeof ChromeUtils !== "undefined" && typeof ChromeUtils.importESModule === "function") {
        const mod = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
        if (mod && mod.Subprocess) return mod.Subprocess;
      }
    } catch (e) { this.log("import Subprocess.sys.mjs: " + e); }
    return null;
  },

  _acpIsWindows() {
    try { if (typeof Zotero !== "undefined" && Zotero.isWin) return true; } catch (e) {}
    try { if (typeof process !== "undefined" && process.platform === "win32") return true; } catch (e) {}
    return false;
  },

  _acpPathSep() {
    return this._acpIsWindows() ? ";" : ":";
  },

  _acpMergePath(existingPath, extraDirs) {
    const sep = this._acpPathSep();
    const seen = new Set();
    const out = [];
    const add = (p) => {
      const s = String(p || "").trim();
      if (!s) return;
      const key = this._acpIsWindows() ? s.toLowerCase() : s;
      if (seen.has(key)) return;
      seen.add(key);
      out.push(s);
    };
    for (const d of (extraDirs || [])) add(d);
    for (const d of String(existingPath || "").split(sep)) add(d);
    return out.join(sep);
  },

  // GUI-launched Zotero on macOS/Linux inherits a minimal PATH (/usr/bin:/bin)
  // and misses shell proxy exports (http_proxy/https_proxy/all_proxy/no_proxy).
  // Capture both in ONE login-shell probe per session and supplement PATH with
  // common CLI install locations (~/.local/bin, /opt/homebrew/bin, etc.).
  async _acpResolveEnv(force) {
    if (this._acpEnvCache && !force) return Object.assign({}, this._acpEnvCache);
    const sp = this._acpGetSubprocess();
    let baseEnv = {};
    try {
      if (sp && typeof sp.getEnvironment === "function") baseEnv = Object.assign({}, sp.getEnvironment());
      else if (typeof process !== "undefined" && process.env) baseEnv = Object.assign({}, process.env);
    } catch (e) {}

    const shellProxy = {
      HTTP_PROXY: baseEnv.HTTP_PROXY || "",
      HTTPS_PROXY: baseEnv.HTTPS_PROXY || "",
      ALL_PROXY: baseEnv.ALL_PROXY || "",
      NO_PROXY: baseEnv.NO_PROXY || "",
      http_proxy: baseEnv.http_proxy || "",
      https_proxy: baseEnv.https_proxy || "",
      all_proxy: baseEnv.all_proxy || "",
      no_proxy: baseEnv.no_proxy || "",
    };

    const isWin = this._acpIsWindows();
    const home = baseEnv.HOME || baseEnv.USERPROFILE || "";
    let loginPath = "";
    if (!isWin && sp && typeof sp.call === "function") {
      const shell = (baseEnv.SHELL && baseEnv.SHELL.startsWith("/")) ? baseEnv.SHELL : "/bin/zsh";
      const candidates = [shell];
      if (shell !== "/bin/zsh") candidates.push("/bin/zsh");
      if (shell !== "/bin/bash") candidates.push("/bin/bash");
      const probeCmd = 'printf "__PATH__=%s\\n__HTTP_PROXY__=%s\\n__HTTPS_PROXY__=%s\\n__ALL_PROXY__=%s\\n__NO_PROXY__=%s\\n__http_proxy__=%s\\n__https_proxy__=%s\\n__all_proxy__=%s\\n__no_proxy__=%s\\n" "$PATH" "$HTTP_PROXY" "$HTTPS_PROXY" "$ALL_PROXY" "$NO_PROXY" "$http_proxy" "$https_proxy" "$all_proxy" "$no_proxy"';
      for (const sh of candidates) {
        try {
          const proc = await sp.call({
            command: sh,
            arguments: ["-l", "-c", probeCmd],
            stderr: "ignore",
          });
          const readAll = (async () => {
            let s = "";
            while (true) {
              const chunk = await proc.stdout.readString();
              if (!chunk) break;
              s += chunk;
              if (s.length > 32768) break;
            }
            try { await proc.wait(); } catch (e) {}
            return s;
          })();
          const timer = new Promise((r) => setTimeout(() => { try { proc.kill(100); } catch (e) {} r(""); }, 2500));
          const got = await Promise.race([readAll, timer]);
          if (got && got.includes("__PATH__=")) {
            for (const line of got.split("\n")) {
              const m = /^__([A-Za-z_]+)__=(.*)$/.exec(line.replace(/\r$/, ""));
              if (!m) continue;
              const k = m[1], v = m[2].trim();
              if (k === "PATH" && v.includes("/")) loginPath = v;
              else if (k !== "PATH" && v) shellProxy[k] = v;
            }
            if (loginPath) break;
          } else if (got && got.trim().includes("/")) {
            loginPath = got.trim();
            break;
          }
        } catch (e) {}
      }
    }

    const extraDirs = [];
    if (isWin) {
      if (baseEnv.APPDATA) extraDirs.push(baseEnv.APPDATA + "\\npm");
      if (baseEnv.LOCALAPPDATA) {
        extraDirs.push(baseEnv.LOCALAPPDATA + "\\Programs");
        extraDirs.push(baseEnv.LOCALAPPDATA + "\\Microsoft\\WinGet\\Links");
      }
      if (home) extraDirs.push(home + "\\.local\\bin", home + "\\.cargo\\bin", home + "\\.bun\\bin");
    } else {
      if (home) {
        extraDirs.push(
          home + "/.local/bin",
          home + "/.opencode/bin",
          home + "/.npm-global/bin",
          home + "/.volta/bin",
          home + "/.bun/bin",
          home + "/.cargo/bin",
          home + "/bin"
        );
      }
      extraDirs.push("/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin", "/usr/bin", "/bin");
    }

    const pathKey = isWin ? (Object.keys(baseEnv).find((k) => k.toLowerCase() === "path") || "Path") : "PATH";
    const merged = this._acpMergePath(
      loginPath ? (loginPath + this._acpPathSep() + (baseEnv[pathKey] || "")) : (baseEnv[pathKey] || ""),
      extraDirs
    );
    baseEnv[pathKey] = merged;
    if (pathKey !== "PATH") baseEnv.PATH = merged;
    this._acpShellProxyCache = shellProxy;
    this._acpEnvCache = baseEnv;
    return Object.assign({}, baseEnv);
  },

  _acpIsAbsPath(p) {
    const s = String(p || "").trim();
    return s.startsWith("/") || /^[A-Za-z]:[\\/]/.test(s);
  },

  async _acpFileExists(p) {
    try {
      if (typeof IOUtils !== "undefined" && typeof IOUtils.exists === "function") return await IOUtils.exists(p);
    } catch (e) {}
    return false;
  },

  async _acpFindExecutable(binName, env) {
    const raw = String(binName || "").trim();
    if (!raw) return null;
    const sp = this._acpGetSubprocess();
    if (this._acpIsAbsPath(raw)) {
      if (await this._acpFileExists(raw)) return raw;
      if (sp && typeof sp.pathSearch === "function") {
        try { return await sp.pathSearch(raw, env); } catch (e) {}
      }
      return null;
    }
    if (sp && typeof sp.pathSearch === "function") {
      try {
        const hit = await sp.pathSearch(raw, env);
        if (hit) return hit;
      } catch (e) {}
    }
    // Fallback PATH scan via IOUtils.exists (useful in environments where
    // pathSearch isn't mocked or doesn't handle custom env shapes).
    const sep = this._acpPathSep();
    const isWin = this._acpIsWindows();
    const pathVal = (env && (env.PATH || env.Path)) || "";
    const exts = isWin ? ["", ".exe", ".cmd", ".bat"] : [""];
    for (const dir of String(pathVal).split(sep)) {
      const d = dir.trim().replace(/[\\/]+$/, "");
      if (!d) continue;
      for (const ext of exts) {
        const cand = d + (isWin ? "\\" : "/") + raw + ext;
        if (await this._acpFileExists(cand)) return cand;
      }
    }
    return null;
  },

  async acpResolveAgentLaunch(agentOrId, opts) {
    opts = opts || {};
    const agent = (typeof agentOrId === "string" || !agentOrId) ? this._acpAgentById(agentOrId) : agentOrId;
    const env = await this._acpResolveEnv(!!opts.forceEnv);
    const proxyRes = await this.acpResolveProxy({ force: !!opts.forceEnv });
    const mergedEnv = this._acpApplyProxyToEnv(env, proxyRes, agent.env, agent.envOverride);
    const wantLight = !!opts.light && this._acpUseLightHelpers();
    const baseArgs = agent.argsOverride != null ? agent.argsOverride : (agent.args || []);
    const chosenArgs = (wantLight && Array.isArray(agent.lightArgs) && agent.argsOverride == null)
      ? agent.lightArgs.slice()
      : baseArgs.slice();

    // 1) Explicit command override always wins.
    if (agent.commandOverride) {
      const p = await this._acpFindExecutable(agent.commandOverride, mergedEnv);
      if (p) {
        return {
          agent, status: "ready", resolvedVia: "override",
          command: p, arguments: chosenArgs, env: mergedEnv,
          hint: p,
        };
      }
      return {
        agent, status: "missing", resolvedVia: "override",
        command: null, arguments: chosenArgs, env: mergedEnv,
        error: "自定义命令路径不存在：" + agent.commandOverride,
        hint: "未找到 " + agent.commandOverride,
      };
    }

    // 2) Native binary / pre-installed ACP adapter binary.
    const bins = (Array.isArray(agent.altBins) && agent.altBins.length) ? agent.altBins : [agent.command];
    for (const b of bins) {
      const p = await this._acpFindExecutable(b, mergedEnv);
      if (p) {
        return {
          agent, status: "ready", resolvedVia: "native",
          command: p, arguments: chosenArgs, env: mergedEnv,
          hint: p,
        };
      }
    }

    // 3) Official npx ACP adapter fallback (e.g. claude-agent-acp, codex-acp).
    if (agent.npxFallback && agent.npxFallback.pkg) {
      const npxPath = await this._acpFindExecutable("npx", mergedEnv);
      const cliPath = agent.npxFallback.cliBin ? await this._acpFindExecutable(agent.npxFallback.cliBin, mergedEnv) : null;
      if (npxPath && cliPath) {
        return {
          agent, status: "adapter-npx", resolvedVia: "npx",
          command: npxPath,
          arguments: ["-y", agent.npxFallback.pkg].concat(agent.npxFallback.args || [], baseArgs),
          env: mergedEnv,
          cliPath,
          hint: "检测到 " + agent.npxFallback.cliBin + "，将经 npx 启动 " + agent.npxFallback.pkg,
        };
      }
      if (npxPath) {
        return {
          agent, status: "adapter-npx-only", resolvedVia: "npx",
          command: npxPath,
          arguments: ["-y", agent.npxFallback.pkg].concat(agent.npxFallback.args || [], baseArgs),
          env: mergedEnv,
          hint: "可经 npx 启动 " + agent.npxFallback.pkg + "（未检测到本地 " + (agent.npxFallback.cliBin || "CLI") + "）",
        };
      }
    }

    return {
      agent, status: "missing", resolvedVia: "none",
      command: null, arguments: chosenArgs, env: mergedEnv,
      error: "未在本机找到 " + agent.name + "（尝试查找：" + bins.join(", ") + "）",
      hint: "未检测到 " + bins.join(" / "),
    };
  },

  async acpDiscoverAgents(force) {
    if (this._acpDiscoveryCache && !force) return this._acpDiscoveryCache;
    if (force) {
      this._acpEnvCache = null;
      this._acpShellProxyCache = null;
      this._acpSysProxyCache = null;
    }
    // Prime env + proxy caches once before fanning out across all agents so we
    // never spawn multiple redundant login shells or `scutil --proxy` calls.
    await this._acpResolveEnv(!!force);
    await this.acpResolveProxy({ force: !!force });
    const agents = this._acpAllAgents();
    const results = await Promise.all(agents.map((a) => this.acpResolveAgentLaunch(a, { forceEnv: false })));
    this._acpDiscoveryCache = results;
    return results;
  },

  _acpWorkspaceHarnessStamp: null,

  // Build the native ACP workspace instructions (AGENTS.md / CLAUDE.md / GEMINI.md)
  // and Agent Skills (.agents/skills/* & .claude/skills/*) directly from AIReader's
  // single-source-of-truth SKILLS, _styleGuide, _articleVoices, and _deckPresets.
  // Any ACP agent (agy, Claude Code, Codex, Gemini CLI, OpenCode) discovers these
  // automatically from its `cwd` without vendor-specific hacks.
  _acpBuildWorkspaceHarnessFiles() {
    const skills = Array.isArray(this.SKILLS) ? this.SKILLS : [];
    const styleGuide = (typeof this._styleGuide === "function") ? this._styleGuide() : "";
    const skillIndex = skills.map((s) => "- `zotero-" + s.id + "` (**" + s.label + "**" + (s.desc ? " — " + s.desc : "") + ")").join("\n");

    const agentsDoc = [
      "# Zotero AI Reader — ACP Workspace Harness",
      "",
      "You are operating inside **Zotero AI Reader** as a grounded academic paper reading assistant, connected to Zotero via the `zotero_reader` MCP server.",
      "",
      "## Workspace Boundary (Important)",
      "- This directory is an isolated Zotero virtual workspace, **NOT** a software repository.",
      "- Do **NOT** scan local files, run git commands, or execute shell commands unless the user explicitly asks you to.",
      "- Use the `zotero_reader` MCP server tools & resources for all paper reading, figure inspection, PDF highlighting, and scholarly lookup.",
      "",
      "## Paper Grounding & Zotero UI Protocols",
      "1. **Strict Grounding:** Answer strictly from the paper content (`<paper_excerpts>` or `zotero_reader` MCP tools). If the paper does not cover something, state so clearly — never fabricate numbers, citations, or claims.",
      "2. **Clickable Citations:** Append `[B<id>]` (e.g., `[B42]`, `[B12][B15]`) after every key factual claim using exact block IDs from `<paper_excerpts>` or `read_section`. Zotero renders `[B<id>]` as interactive jump-to-PDF badges.",
      "3. **Interactive Highlight Directives:** When recommending passages to highlight in normal chat, you may output `[[hl:<id>]]` or `[[note:<id>|一句话理由]]` (rendered as one-click Zotero buttons), or call `highlight` directly when performing batch annotation.",
      "4. **Inline Vector Diagrams (No Mermaid):** When a diagram clarifies an architecture, workflow, or relationship, output a fenced ```` ```svg ```` block with a root `<svg viewBox=\"0 0 W H\">` (no fixed pixel width/height; `W <= 600`; aligned labels/arrows; restrained non-AI palette; no emoji). **Never output Mermaid** — Zotero's sidebar cannot render Mermaid.",
      "5. **Multimodal Figures:** When you need to inspect a paper figure or table, call `list_figures` and `view_figure` on `zotero_reader`. When your client supports image input, `view_figure` returns the actual rendered PNG directly.",
      "",
      "## `zotero_reader` MCP Tools & Resources",
      "- **Tools:** `get_paper_info`, `list_sections`, `read_section` (supports `offset` pagination), `list_figures`, `view_figure`, `get_user_annotations`, `highlight`, `lookup_paper`, `find_references`, `related_papers`, `web_fetch` (and `web_search` when configured). In batch tasks, `finish` / `write_unit` / `render_preview` / `finalize` may also be provided.",
      "- **Resources:** `zotero://paper/info`, `zotero://paper/outline`, `zotero://paper/figures`, `zotero://paper/annotations`, `zotero://reader/harness`.",
      "- **Prompts:** One MCP prompt per Zotero reading skill (`zotero-deep-read`, `zotero-peer-review`, etc.).",
      "",
      "## Expression Style",
      styleGuide.trim(),
      "",
      "## Installed Zotero Skills (`.agents/skills/` & `.claude/skills/`)",
      skillIndex,
      "- `zotero-annotate` (**通读并标注** — 5-category color-coded PDF annotation workflow)",
      "- `zotero-share-article` (**深度长文分享** — paper-craft 3 voices + `[[fig:<id>]]` + visual self-review)",
      "- `zotero-share-deck` (**放映幻灯分享** — frontend-slides 1920×1080 presets + visual self-review)",
      "",
      "When a `<zotero_reader_harness>` or `<zotero_harness_update>` block specifies the active skill, language, deep-read mode, or custom instructions, always follow that active directive.",
      "",
    ].join("\n");

    const files = {
      "AGENTS.md": agentsDoc,
      "CLAUDE.md": agentsDoc,
      "GEMINI.md": agentsDoc,
    };

    const addSkill = (slug, title, desc, body) => {
      const md = [
        "---",
        "name: " + slug,
        "description: " + JSON.stringify(desc),
        "---",
        "",
        "# " + title,
        "",
        body.trim(),
        "",
      ].join("\n");
      files[".agents/skills/" + slug + "/SKILL.md"] = md;
      files[".claude/skills/" + slug + "/SKILL.md"] = md;
    };

    for (const s of skills) {
      const slug = "zotero-" + s.id;
      const presets = (s.presets || []).map((p) => "- **" + p.label + "**: " + p.q).join("\n");
      const body = [
        s.inject || "",
        s.agentInject ? ("\n## Annotation Guidance\n" + s.agentInject) : "",
        presets ? ("\n## Common Prompts in This Mode\n" + presets) : "",
        "\n## Zotero Grounding Reminder\nAlways ground claims with `[B<id>]` citations and use `zotero_reader` MCP tools (`list_sections`, `read_section`, `list_figures`, `view_figure`, `get_user_annotations`, `lookup_paper`, `find_references`, `related_papers`) whenever additional paper or scholarly evidence is needed.",
      ].filter(Boolean).join("\n");
      addSkill(slug, "Zotero 阅读技能：" + s.label, (s.label + (s.desc ? " — " + s.desc : "")), body);
    }

    // Annotate workflow skill
    addSkill(
      "zotero-annotate",
      "Zotero 通读并标注工作流",
      "通读论文并用 Zotero 五色分类体系（contribution/method/result/limitation/keyterm）精选高亮与批注。",
      [
        "1. Call `list_sections` to map the paper structure.",
        "2. Read key sections with `read_section` (follow `nextOffset` if truncated). In deep-read mode, traverse every section and inspect figures via `list_figures` + `view_figure`.",
        "3. Call `highlight({ id, category, reason })` selectively (typically 2–6 key sentences per section) using exact sentence `id`s from `read_section`.",
        "4. Valid categories: `contribution` (yellow), `method` (green), `result` (blue), `limitation` (red), `keyterm` (purple).",
        "5. Call `finish` once done.",
      ].join("\n")
    );

    // Share article skill (paper-craft 3 voices)
    const voices = (this._articleVoices && typeof this._articleVoices === "object")
      ? Object.entries(this._articleVoices).map(([k, v]) => "### " + k + "\n" + String(v || "").trim()).join("\n\n")
      : "";
    addSkill(
      "zotero-share-article",
      "Zotero 深度长文分享（paper-craft）",
      "使用 write_unit / render_preview / finalize 生成图文并茂的论文深度长文 HTML。",
      [
        "Use `list_sections`, `read_section`, `list_figures`, `view_figure`, `write_unit`, `render_preview`, and `finalize` on `zotero_reader`.",
        "- Emit one `<section id=\"secN\"><h2>...</h2>...</section>` per `write_unit` call (no `<html>`/`<style>`).",
        "- Section 0: 方法总览 (lead with `[[fig:<id>]]` real paper figure if available). Final section: 速问速答 (≥5 Q&A pairs).",
        "- Always embed real paper figures via `[[fig:<id>]]` rather than redrawing them as SVG. Use `render_preview` to inspect visual layout before `finalize`.",
        voices ? ("\n## Writing Voices\n" + voices) : "",
      ].filter(Boolean).join("\n")
    );

    // Share deck skill (frontend-slides 3 presets)
    const presets = (this._deckPresets && typeof this._deckPresets === "object")
      ? Object.values(this._deckPresets).map((p) => "- **" + p.id + " (" + p.label + ")**: " + p.note).join("\n")
      : "";
    addSkill(
      "zotero-share-deck",
      "Zotero 放映幻灯分享（frontend-slides）",
      "使用 write_unit / render_preview / finalize 生成 1920×1080 论文放映幻灯片 HTML。",
      [
        "Use `list_sections`, `read_section`, `list_figures`, `view_figure`, `write_unit`, `render_preview`, and `finalize` on `zotero_reader`.",
        "- Fixed 1920×1080 px canvas (title ~72–104px, body ≥24–32px, padding ~64–72px; no `vw`). Use global CSS vars (`--bg`, `--fg`, `--accent`, `--muted`, `--font-display`, `--font-body`); never emit `<style>`.",
        "- Slide 0: cover. Slide 1: 方法总览 with `[[fig:<id>]]`. Penultimate slide: 速问速答. Final slide: 一句话总结.",
        "- Inspect dense/visual slides with `render_preview` and fix overflow/clipping before calling `finalize`.",
        presets ? ("\n## Deck Visual Presets\n" + presets) : "",
      ].filter(Boolean).join("\n")
    );

    return files;
  },

  async _acpEnsureWorkspaceHarness(dir) {
    if (!dir || typeof IOUtils === "undefined" || typeof IOUtils.writeUTF8 !== "function") return;
    const stamp = "v2:" + String(this.version || "0.10.1") + ":" + (Array.isArray(this.SKILLS) ? this.SKILLS.length : 0);
    if (this._acpWorkspaceHarnessStamp === dir + "::" + stamp) return;
    const join = (a, b) => (typeof PathUtils !== "undefined" && PathUtils.join) ? PathUtils.join(a, b) : (a + "/" + b);
    const stampPath = join(dir, ".zotero-harness-stamp");
    try {
      if (await this._acpFileExists(stampPath) && typeof IOUtils.readUTF8 === "function") {
        const cur = (await IOUtils.readUTF8(stampPath)).trim();
        if (cur === stamp) {
          this._acpWorkspaceHarnessStamp = dir + "::" + stamp;
          return;
        }
      }
      const files = this._acpBuildWorkspaceHarnessFiles();
      for (const [rel, content] of Object.entries(files)) {
        const segs = rel.split("/");
        let full = dir;
        for (let i = 0; i < segs.length - 1; i++) {
          full = join(full, segs[i]);
          await IOUtils.makeDirectory(full, { ignoreExisting: true });
        }
        await IOUtils.writeUTF8(join(full, segs[segs.length - 1]), content);
      }
      await IOUtils.writeUTF8(stampPath, stamp + "\n");
      this._acpWorkspaceHarnessStamp = dir + "::" + stamp;
    } catch (e) {
      this.log("_acpEnsureWorkspaceHarness: " + e);
    }
  },

  // Clean isolated working directory for ACP agents so coding agents never scan
  // the user's home directory or Zotero storage tree, pre-populated with Zotero's
  // AGENTS.md / CLAUDE.md / GEMINI.md harness and all Zotero Reading/Share Skills.
  async _acpWorkspaceDir(agent) {
    if (agent && agent.cwd) return agent.cwd;
    try {
      const base = (typeof Zotero !== "undefined" && Zotero.DataDirectory && Zotero.DataDirectory.dir) || "/tmp";
      const dir = (typeof PathUtils !== "undefined" && PathUtils.join)
        ? PathUtils.join(base, "aireader", "acp-workspace")
        : (base + "/aireader/acp-workspace");
      if (typeof IOUtils !== "undefined" && typeof IOUtils.makeDirectory === "function") {
        await IOUtils.makeDirectory(dir, { ignoreExisting: true });
        await this._acpEnsureWorkspaceHarness(dir);
      }
      return dir;
    } catch (e) {
      return "/tmp";
    }
  },
});
