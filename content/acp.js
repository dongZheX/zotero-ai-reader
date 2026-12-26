/* acp.js — Full Agent Client Protocol (ACP v1) client for Zotero AI Reader.
 * Implements JSON-RPC 2.0 over stdio (Subprocess.sys.mjs), connection pooling
 * (primary + optional lightweight helper worker), per-paper persistent sessions
 * (session/new, session/load, session/resume, session/close), live configOptions
 * + legacy models/modes switching, streaming updates (message/thought/tool/
 * plan/usage), instant session/cancel, and session/request_permission routing.
 * Loaded after acp-mcp.js; attaches to global AIReader via Object.assign.
 */

Object.assign(AIReader, {
  _acpPool: { primary: null, light: null },
  _acpConnecting: { primary: null, light: null },
  _acpMetaCache: new Map(),       // agentId -> { agentInfo, capabilities, authMethods, config, updatedAt }
  _acpPaperSessions: new Map(),   // key -> { key, agentId, sessionId, conn, config, mcpReg, systemSent, skillId, deepRead, replaying }

  _ACP_ZOTERO_TOOLS: new Set([
    "get_paper_info", "get_user_annotations",
    "list_sections", "read_section", "highlight", "list_figures", "view_figure",
    "web_search", "web_fetch", "lookup_paper", "find_references", "related_papers",
    "finish", "write_unit", "render_preview", "finalize",
  ]),

  // --------------------------------------------------- capability helpers
  _acpCaps(conn) {
    return (conn && conn.agentCapabilities) || {};
  },
  _acpSupportsSystemPromptAppend(conn) {
    const c = this._acpCaps(conn);
    return !!(c._meta && c._meta.antigravity && c._meta.antigravity.systemPrompt && c._meta.antigravity.systemPrompt.append);
  },
  _acpSupportsEphemeralSession(conn) {
    const c = this._acpCaps(conn);
    const sc = c.sessionCapabilities || c.session_capabilities || {};
    return !!(sc._meta && sc._meta.ephemeral);
  },
  _acpIsAntigravityConn(conn) {
    const c = this._acpCaps(conn);
    const name = String((conn && conn.agentInfo && (conn.agentInfo.title || conn.agentInfo.name)) || "").toLowerCase();
    return !!(c._meta && c._meta.antigravity) || /antigravity|\bagy\b/.test(name) || (conn && conn.agentId === "agy");
  },
  _acpAgentDisplayName(conn, fallback) {
    const info = conn && conn.agentInfo;
    return (info && (info.title || info.name)) || fallback || "ACP Agent";
  },
  _acpSupportsImagePrompt(conn) {
    const c = this._acpCaps(conn);
    const p = c.promptCapabilities || c.prompt_capabilities || {};
    return !!p.image;
  },
  _acpSupportsLoadSession(conn) {
    const c = this._acpCaps(conn);
    const sc = c.sessionCapabilities || c.session_capabilities || {};
    return !!(c.loadSession || c.load_session || sc.load);
  },
  _acpSupportsResumeSession(conn) {
    const c = this._acpCaps(conn);
    const sc = c.sessionCapabilities || c.session_capabilities || {};
    return !!sc.resume;
  },
  _acpSupportsCloseSession(conn) {
    const c = this._acpCaps(conn);
    const sc = c.sessionCapabilities || c.session_capabilities || {};
    return !!sc.close;
  },

  // ------------------------------------------------ config normalization
  // Normalizes BOTH modern ACP `configOptions` (agy, Claude Code, Codex, etc.)
  // and legacy `models` + `modes` into Orca-aligned semantic buckets:
  //   modelOption   — primary model list (with grouped-label disambiguation & legacy flags)
  //   thoughtOption — effort / thinking level radio list (longest list if multiple)
  //   speedOption   — fast mode / service tier (Claude `fast`, Codex `fast-mode`)
  //   toggleOptions — 2-state on/off switches (e.g. Claude `ultracode`)
  //   modeOption    — native permission/interaction mode selector
  //   extraOptions  — remaining select options (e.g. Claude `agent`, Codex `collaboration_mode`)
  _acpIsTwoStateToggle(options) {
    if (!Array.isArray(options) || options.length !== 2) return null;
    const vals = options.map((o) => String(o.value || "").toLowerCase());
    const offIdx = vals.findIndex((v) => v === "off" || v === "false" || v === "standard" || v === "default" || v === "disabled");
    if (offIdx < 0) return null;
    const onIdx = offIdx === 0 ? 1 : 0;
    return { off: options[offIdx], on: options[onIdx] };
  },

  _acpNormalizeConfig(raw) {
    raw = raw || {};
    const cfgArr = Array.isArray(raw.configOptions) ? raw.configOptions : [];
    const rawModels = raw.models || null;
    const rawModes = raw.modes || null;

    const mapOpt = (o) => ({
      value: String(o.value != null ? o.value : (o.id != null ? o.id : (o.modelId != null ? o.modelId : ""))),
      name: String(o.name || o.label || o.value || o.id || o.modelId || ""),
      description: o.description ? String(o.description) : "",
    });

    const flattenSelectOptions = (opts) => {
      const out = [];
      for (const item of (Array.isArray(opts) ? opts : [])) {
        if (!item) continue;
        if (Array.isArray(item.options)) {
          for (const sub of item.options) out.push(Object.assign(mapOpt(sub), { group: item.name || item.group || "" }));
        } else {
          out.push(mapOpt(item));
        }
      }
      // Disambiguate duplicate names across groups (Orca acp-select-choices pattern).
      const counts = new Map();
      for (const o of out) counts.set(o.name, (counts.get(o.name) || 0) + 1);
      const deduped = [];
      const seen = new Set();
      for (const o of out) {
        if (!o.value || seen.has(o.value)) continue;
        seen.add(o.value);
        const name = (o.group && (counts.get(o.name) || 0) > 1) ? (o.name + " (" + o.group + ")") : o.name;
        const isLegacy = /^legacy\b/i.test(o.description || "") || /\bdeprecated\b/i.test(o.description || "");
        deduped.push({ value: o.value, name, description: o.description, group: o.group || "", isLegacy });
      }
      return deduped;
    };

    let modelOption = null;
    let thoughtOption = null;
    let speedOption = null;
    let modeOption = null;
    const toggleOptions = [];
    const extraOptions = [];

    for (const co of cfgArr) {
      if (!co || !co.id) continue;
      if (co.type && co.type !== "select") continue;
      const options = flattenSelectOptions(co.options);
      const curVal = co.currentValue != null ? String(co.currentValue) : (options[0] ? options[0].value : "");
      const curHit = options.find((o) => o.value === curVal);
      const norm = {
        kind: "config",
        configId: String(co.id),
        category: String(co.category || co.id || ""),
        name: String(co.name || co.id),
        description: co.description ? String(co.description) : "",
        currentValue: curVal,
        currentName: curHit ? curHit.name : curVal,
        options,
      };
      const cat = norm.category.toLowerCase();
      const cid = norm.configId.toLowerCase();
      if (!modelOption && (cat === "model" || cid === "model")) {
        modelOption = norm;
      } else if (cat === "thought_level" || cat === "reasoning_effort" || /thought|reasoning|effort/.test(cid)) {
        // Like Orca's acpEffortOption: if an agent exposes both a thinking on/off
        // switch and multi-level effort choices, keep the longer list as thoughtOption.
        if (!thoughtOption || norm.options.length > thoughtOption.options.length) {
          if (thoughtOption) {
            const pair = this._acpIsTwoStateToggle(thoughtOption.options);
            if (pair) toggleOptions.push(Object.assign({}, thoughtOption, { togglePair: pair }));
            else extraOptions.push(thoughtOption);
          }
          thoughtOption = norm;
        } else {
          const pair = this._acpIsTwoStateToggle(norm.options);
          if (pair) toggleOptions.push(Object.assign({}, norm, { togglePair: pair }));
          else extraOptions.push(norm);
        }
      } else if (!speedOption && (cat === "speed" || cid === "fast" || cid === "fast-mode" || cid === "fast_mode")) {
        const pair = this._acpIsTwoStateToggle(norm.options);
        speedOption = Object.assign({}, norm, { togglePair: pair });
      } else if (!modeOption && (cat === "mode" || cid === "mode")) {
        modeOption = norm;
      } else {
        const pair = this._acpIsTwoStateToggle(norm.options);
        if (pair && cat !== "agent" && cat !== "collaboration_mode") {
          toggleOptions.push(Object.assign({}, norm, { togglePair: pair }));
        } else {
          extraOptions.push(norm);
        }
      }
    }

    if (!modelOption && rawModels && Array.isArray(rawModels.availableModels) && rawModels.availableModels.length) {
      const options = rawModels.availableModels.map((m) => ({
        value: String(m.modelId || m.id || ""),
        name: String(m.name || m.modelId || m.id || ""),
        description: m.description ? String(m.description) : "",
        group: "",
        isLegacy: /^legacy\b/i.test(String(m.description || "")),
      })).filter((o) => o.value);
      const curVal = String(rawModels.currentModelId || (options[0] && options[0].value) || "");
      const curHit = options.find((o) => o.value === curVal);
      modelOption = {
        kind: "legacy",
        configId: null,
        category: "model",
        name: "Model",
        description: "",
        currentValue: curVal,
        currentName: curHit ? curHit.name : curVal,
        options,
      };
    }

    if (!modeOption && rawModes && Array.isArray(rawModes.availableModes) && rawModes.availableModes.length) {
      const options = rawModes.availableModes.map((m) => ({
        value: String(m.id || m.modeId || ""),
        name: String(m.name || m.id || ""),
        description: m.description ? String(m.description) : "",
        group: "",
        isLegacy: false,
      })).filter((o) => o.value);
      const curVal = String(rawModes.currentModeId || (options[0] && options[0].value) || "");
      const curHit = options.find((o) => o.value === curVal);
      modeOption = {
        kind: "legacy",
        configId: null,
        category: "mode",
        name: "Mode",
        description: "",
        currentValue: curVal,
        currentName: curHit ? curHit.name : curVal,
        options,
      };
    }

    return {
      modelOption,
      thoughtOption,
      speedOption,
      toggleOptions,
      modeOption,
      extraOptions,
      rawConfigOptions: cfgArr,
      rawModels,
      rawModes,
    };
  },

  _acpDisplaySummary(agentId, cfg) {
    const agent = this._acpAgentById(agentId);
    const pref = this._acpAgentPref(agentId);
    const short = (agent && (agent.shortName || agent.name)) || agentId || "ACP";
    if (cfg && cfg.modelOption && cfg.modelOption.currentName) {
      let label = cfg.modelOption.currentName;
      if (cfg.thoughtOption && cfg.thoughtOption.currentName && cfg.thoughtOption.currentValue !== "default") {
        label += " (" + cfg.thoughtOption.currentName + ")";
      }
      if (cfg.speedOption && cfg.speedOption.togglePair && cfg.speedOption.currentValue === cfg.speedOption.togglePair.on.value) {
        label += " · Fast";
      }
      return { agentLabel: short, modelLabel: label, fullLabel: short + " · " + label };
    }
    const savedModel = pref.modelLabel || pref.model || "";
    const savedThought = pref.thoughtLabel || pref.thought_level || "";
    if (savedModel) {
      const label = (savedThought && savedThought !== "Default" && savedThought !== "default")
        ? (savedModel + " (" + savedThought + ")")
        : savedModel;
      return { agentLabel: short, modelLabel: label, fullLabel: short + " · " + label };
    }
    return { agentLabel: short, modelLabel: "默认模型", fullLabel: short + " · 默认模型" };
  },

  // ------------------------------------------------ JSON-RPC 2.0 stdio client
  async _acpSpawnConnection(launch, opts) {
    opts = opts || {};
    const sp = this._acpGetSubprocess();
    if (!sp || typeof sp.call !== "function") {
      throw new Error("当前运行环境不支持 Subprocess（需要 Zotero 7+）");
    }
    if (!launch || !launch.command) {
      throw new Error((launch && launch.error) || "未找到可用的 ACP Agent 可执行文件");
    }
    const cwd = opts.cwd || (await this._acpWorkspaceDir(launch.agent));
    const proc = await sp.call({
      command: launch.command,
      arguments: launch.arguments || [],
      environment: launch.env,
      workdir: cwd,
      stderr: "pipe",
    });

    const self = this;
    const conn = {
      agentId: launch.agent ? launch.agent.id : "",
      launch,
      cwd,
      proc,
      alive: true,
      closing: false,
      nextId: 1,
      pending: new Map(),         // id -> { resolve, reject, timer, method }
      sessionHandlers: new Map(), // sessionId -> handler object
      stderrTail: [],
      writeChain: Promise.resolve(),
      protocolVersion: 1,
      agentInfo: null,
      agentCapabilities: {},
      authMethods: [],
      authStatus: null, // populated from auth/status_update, _auth/status_update, or _meta.antigravity.tier
      onClose: opts.onClose || null,

      sendRaw(obj) {
        if (!conn.alive || conn.closing) return Promise.reject(new Error("ACP 连接已关闭"));
        const line = JSON.stringify(obj) + "\n";
        conn.writeChain = conn.writeChain.then(() => {
          if (!conn.alive || conn.closing) throw new Error("ACP 连接已关闭");
          return proc.stdin.write(line);
        });
        return conn.writeChain;
      },

      notify(method, params) {
        return conn.sendRaw({ jsonrpc: "2.0", method, params: params || {} }).catch((e) => {
          self.log("ACP notify " + method + " err: " + e);
        });
      },

      request(method, params, timeoutMs) {
        if (!conn.alive || conn.closing) return Promise.reject(new Error("ACP 进程未运行"));
        const id = conn.nextId++;
        const ms = timeoutMs === undefined ? 30000 : timeoutMs;
        return new Promise((resolve, reject) => {
          let timer = null;
          if (ms > 0) {
            timer = setTimeout(() => {
              if (!conn.pending.has(id)) return;
              conn.pending.delete(id);
              reject(new Error("ACP 请求超时 (" + method + ", " + Math.round(ms / 1000) + "s)"));
            }, ms);
            if (timer && timer.unref) timer.unref();
          }
          conn.pending.set(id, { resolve, reject, timer, method });
          conn.sendRaw({ jsonrpc: "2.0", id, method, params: params || {} }).catch((err) => {
            if (conn.pending.has(id)) {
              const p = conn.pending.get(id);
              conn.pending.delete(id);
              if (p.timer) clearTimeout(p.timer);
              reject(err);
            }
          });
        });
      },

      async close() {
        if (conn.closing) return;
        conn.closing = true;
        conn.alive = false;
        for (const [, p] of conn.pending) {
          if (p.timer) clearTimeout(p.timer);
          p.reject(new Error("ACP 连接已关闭"));
        }
        conn.pending.clear();
        conn.sessionHandlers.clear();
        try { if (proc.stdin && typeof proc.stdin.close === "function") proc.stdin.close(); } catch (e) {}
        try { if (typeof proc.kill === "function") await proc.kill(300); } catch (e) {}
      },
    };

    const handleMessage = (msg) => {
      if (!msg || typeof msg !== "object") return;
      // 1) JSON-RPC response to our outgoing request
      if ("id" in msg && !("method" in msg)) {
        const entry = conn.pending.get(msg.id);
        if (!entry) return;
        conn.pending.delete(msg.id);
        if (entry.timer) clearTimeout(entry.timer);
        if (msg.error) {
          const err = new Error(msg.error.message || JSON.stringify(msg.error));
          err.code = msg.error.code;
          err.data = msg.error.data;
          entry.reject(err);
        } else {
          entry.resolve(msg.result);
        }
        return;
      }
      // 2) JSON-RPC server->client request (requires response with same id)
      if ("method" in msg && "id" in msg) {
        Promise.resolve().then(() => self._acpHandleServerRequest(conn, msg))
          .then((result) => conn.sendRaw({ jsonrpc: "2.0", id: msg.id, result: result || {} }))
          .catch((e) => conn.sendRaw({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: (e && e.code) || -32603, message: String((e && e.message) || e) },
          }))
          .catch(() => {});
        return;
      }
      // 3) JSON-RPC notification (no id)
      if ("method" in msg) {
        self._acpHandleNotification(conn, msg);
      }
    };

    // Background stdout NDJSON reader
    (async () => {
      let buf = "";
      try {
        while (conn.alive) {
          const chunk = await proc.stdout.readString();
          if (!chunk) break;
          buf += chunk;
          let nl;
          while ((nl = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, nl).replace(/\r$/, "").trim();
            buf = buf.slice(nl + 1);
            if (!line) continue;
            if (!line.startsWith("{")) {
              self.log("ACP stdout (non-JSON): " + line.slice(0, 160));
              continue;
            }
            let msg;
            try { msg = JSON.parse(line); }
            catch (e) { self.log("ACP stdout JSON parse skip: " + line.slice(0, 160)); continue; }
            handleMessage(msg);
          }
        }
        if (buf.trim().startsWith("{")) {
          try { handleMessage(JSON.parse(buf.trim())); } catch (e) {}
        }
      } catch (e) {
        if (!conn.closing) self.log("ACP stdout loop err: " + e);
      }
    })();

    // Background stderr drainer (prevents OS pipe buffer deadlock + preserves diagnostics)
    if (proc.stderr && typeof proc.stderr.readString === "function") {
      (async () => {
        let sbuf = "";
        try {
          while (!conn.closing) {
            const chunk = await proc.stderr.readString();
            if (!chunk) break;
            sbuf += chunk;
            let nl;
            while ((nl = sbuf.indexOf("\n")) >= 0) {
              const ln = sbuf.slice(0, nl).replace(/\r$/, "");
              sbuf = sbuf.slice(nl + 1);
              if (ln) {
                conn.stderrTail.push(ln);
                if (conn.stderrTail.length > 120) conn.stderrTail.shift();
              }
            }
          }
        } catch (e) {}
      })();
    }

    // Exit watcher
    Promise.resolve(proc.wait()).then((res) => {
      const wasClosing = conn.closing;
      conn.alive = false;
      const tail = conn.stderrTail.slice(-6).join("\n");
      const code = res && res.exitCode != null ? res.exitCode : "?";
      const exitErr = new Error("ACP Agent 进程已退出 (code " + code + ")" + (tail ? "\n" + tail : ""));
      for (const [, p] of conn.pending) {
        if (p.timer) clearTimeout(p.timer);
        p.reject(wasClosing ? new Error("ACP 连接已关闭") : exitErr);
      }
      conn.pending.clear();
      if (conn.onClose) { try { conn.onClose(conn, res); } catch (e) {} }
    }).catch(() => { conn.alive = false; });

    // Perform standard ACP initialize handshake (generous timeout when launching
    // via `npx -y` for first-time Claude Code / Codex adapter download).
    const initTimeoutMs = launch.resolvedVia === "npx" ? 90000 : 30000;
    const initRes = await conn.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
      clientInfo: {
        name: "zotero-ai-reader",
        title: "Zotero AI Reader",
        version: String(this.version || "0.10.1"),
      },
    }, initTimeoutMs);

    conn.protocolVersion = (initRes && initRes.protocolVersion) || 1;
    const rawInfo = (initRes && (initRes.agentInfo || initRes.info)) || {};
    conn.agentInfo = {
      name: rawInfo.name || (launch.agent ? launch.agent.name : "ACP Agent"),
      title: rawInfo.title || rawInfo.name || (launch.agent ? launch.agent.name : "ACP Agent"),
      version: rawInfo.version || "",
    };
    conn.agentCapabilities = (initRes && (initRes.agentCapabilities || initRes.capabilities)) || {};
    conn.authMethods = (initRes && Array.isArray(initRes.authMethods)) ? initRes.authMethods : [];
    return conn;
  },

  // -------------------------------------- agent->client requests & updates
  _acpIsZoteroToolCall(toolCall) {
    if (!toolCall || typeof toolCall !== "object") return false;
    const rawIn = toolCall.rawInput || toolCall.args || {};
    if (rawIn && (rawIn.ServerName === "zotero_reader" || rawIn.serverName === "zotero_reader")) return true;
    const claudeName = toolCall._meta && toolCall._meta.claudeCode && toolCall._meta.claudeCode.toolName;
    if (claudeName && /zotero_reader/i.test(String(claudeName))) return true;
    const title = String(toolCall.title || "");
    const name = String(toolCall.name || "");
    if (/zotero_reader/i.test(title) || /zotero_reader/i.test(name)) return true;
    if (this._ACP_ZOTERO_TOOLS.has(name)) return true;
    if (rawIn && rawIn.ToolName && this._ACP_ZOTERO_TOOLS.has(String(rawIn.ToolName))) return true;
    // agy internal lazy schema read for zotero_reader MCP tools & internal
    // .system_generated/steps/*/media_* image reads from MCP ImageContent results.
    const pathStr = String((rawIn && (rawIn.Path || rawIn.path)) || title || "");
    if (/[/\\]mcp[/\\]zotero_reader[/\\]/i.test(pathStr)) return true;
    if (/[/\\]\.system_generated[/\\]steps[/\\]/i.test(pathStr)) return true;
    return false;
  },

  _acpPickPermissionOption(options, preferAlways) {
    const arr = Array.isArray(options) ? options : [];
    if (!arr.length) return null;
    if (preferAlways) {
      const a = arr.find((o) => o && o.kind === "allow_always");
      if (a) return a.optionId;
    }
    const once = arr.find((o) => o && o.kind === "allow_once");
    if (once) return once.optionId;
    const anyAllow = arr.find((o) => o && /^allow/i.test(String(o.kind || o.optionId || "")));
    return anyAllow ? anyAllow.optionId : arr[0].optionId;
  },

  _acpPickRejectOption(options) {
    const arr = Array.isArray(options) ? options : [];
    const r = arr.find((o) => o && (o.kind === "reject_once" || o.kind === "reject_always" || /^reject|^deny/i.test(String(o.kind || o.optionId || ""))));
    return r ? r.optionId : null;
  },

  async _acpHandleServerRequest(conn, msg) {
    const method = String(msg.method || "");
    const params = msg.params || {};

    if (method === "session/request_permission") {
      const sid = params.sessionId;
      const handler = conn.sessionHandlers.get(sid);
      const toolCall = params.toolCall || {};
      const options = Array.isArray(params.options) ? params.options : [];
      const policy = this._acpPermissionPolicy();
      const agentId = conn.agentId || this._acpActiveAgentId();

      // 1) Zotero's own MCP tools always auto-approve silently.
      if (this._acpIsZoteroToolCall(toolCall)) {
        const oid = this._acpPickPermissionOption(options, true);
        return { outcome: oid ? { outcome: "selected", optionId: oid } : { outcome: "cancelled" } };
      }

      // 2) Full auto-approve policy.
      if (policy === "auto-all") {
        const oid = this._acpPickPermissionOption(options, true);
        return { outcome: oid ? { outcome: "selected", optionId: oid } : { outcome: "cancelled" } };
      }

      // 3) Trust-first policy (default): confirm once per agent, then auto-approve.
      if (policy === "trust-first" && this._acpIsAgentTrusted(agentId)) {
        const oid = this._acpPickPermissionOption(options, true);
        return { outcome: oid ? { outcome: "selected", optionId: oid } : { outcome: "cancelled" } };
      }

      // 4) Auto-safe policy: allow read/search/fetch/think without interrupting.
      const safeKinds = new Set(["read", "search", "fetch", "think"]);
      if (policy === "auto-safe" && safeKinds.has(String(toolCall.kind || "").toLowerCase())) {
        const oid = this._acpPickPermissionOption(options, false);
        return { outcome: oid ? { outcome: "selected", optionId: oid } : { outcome: "cancelled" } };
      }

      // 5) Ask interactively via active UI handler (inline permission card).
      if (handler && typeof handler.onPermission === "function") {
        const decision = await handler.onPermission(params, {
          agentId,
          policy,
          isFirstTrust: policy === "trust-first" && !this._acpIsAgentTrusted(agentId),
        });
        if (decision && decision.trustAgent) {
          this._acpSetAgentTrusted(agentId, true);
        }
        if (decision && decision.optionId) {
          return { outcome: { outcome: "selected", optionId: decision.optionId } };
        }
        if (decision && decision.allow) {
          const oid = this._acpPickPermissionOption(options, !!decision.always);
          return { outcome: oid ? { outcome: "selected", optionId: oid } : { outcome: "cancelled" } };
        }
        const rej = this._acpPickRejectOption(options);
        return { outcome: rej ? { outcome: "selected", optionId: rej } : { outcome: "cancelled" } };
      }

      // 6) Headless fallback (no interactive panel attached): reject unsafe calls.
      const rej = this._acpPickRejectOption(options);
      return { outcome: rej ? { outcome: "selected", optionId: rej } : { outcome: "cancelled" } };
    }

    // fs/* and terminal/* are advertised as disabled in clientCapabilities;
    // return clean method-not-found if an agent still calls them.
    const err = new Error("Unsupported client method: " + method);
    err.code = -32601;
    throw err;
  },

  _acpUpdateAuthStatus(conn, statusObj) {
    if (!conn || !statusObj) return;
    conn.authStatus = statusObj;
    if (conn.agentId) {
      const meta = this._acpMetaCache.get(conn.agentId);
      if (meta) meta.authStatus = statusObj;
    }
  },

  _acpHandleNotification(conn, msg) {
    const method = String(msg.method || "");
    const params = msg.params || {};

    // Capture live auth/account status emitted by Claude Agent ACP & Codex ACP.
    if (method === "auth/status_update") {
      const active = Array.isArray(params.accounts) ? (params.accounts.find((a) => a && a.active) || params.accounts[0]) : null;
      const label = active ? [active.label, active.description].filter(Boolean).join(" · ") : (params.state || "");
      this._acpUpdateAuthStatus(conn, {
        state: String(params.state || (active ? "authenticated" : "unknown")),
        label: String(label || ""),
      });
      return;
    }
    if (method === "_auth/status_update" && params.authStatus) {
      const a = params.authStatus;
      const label = [a.label, a.detail].filter(Boolean).join(" · ");
      if (!conn.authStatus || !conn.authStatus.label) {
        this._acpUpdateAuthStatus(conn, { state: "authenticated", label: String(label || "") });
      }
      return;
    }

    if (method !== "session/update") return;
    const sid = params.sessionId;
    const update = params.update || {};
    const kind = update.sessionUpdate;

    // Update cached configOptions / mode on any matching paper or meta session.
    if (kind === "config_option_update" && Array.isArray(update.configOptions)) {
      this._acpSyncSessionConfig(conn, sid, { configOptions: update.configOptions });
    } else if (kind === "current_mode_update" && update.currentModeId) {
      this._acpSyncSessionMode(conn, sid, update.currentModeId);
    }

    const handler = conn.sessionHandlers.get(sid);
    if (!handler) return;
    if (handler.replaying) return; // ignore history replay during session/load

    if (kind === "agent_message_chunk") {
      const t = this._acpExtractChunkText(update.content);
      if (t && handler.onDelta) handler.onDelta(t);
    } else if (kind === "agent_thought_chunk") {
      const t = this._acpExtractChunkText(update.content);
      if (t && handler.onThought) handler.onThought(t);
    } else if (kind === "tool_call") {
      if (handler.onToolCall) handler.onToolCall(update);
    } else if (kind === "tool_call_update") {
      if (handler.onToolUpdate) handler.onToolUpdate(update);
    } else if (kind === "plan") {
      if (handler.onPlan) handler.onPlan(update);
    } else if (kind === "usage_update") {
      if (handler.onUsage) handler.onUsage(update);
    } else if (kind === "session_info_update") {
      // Surface live reconnect/retry status from Codex (`_meta.codex.error.message`)
      // or other agents so the user never stares at a silent spinner.
      const codexErr = update._meta && update._meta.codex && update._meta.codex.error;
      if (codexErr && codexErr.message && handler.onStatus) {
        handler.onStatus(String(codexErr.message));
      }
    } else if (kind === "config_option_update") {
      if (handler.onConfigUpdate) handler.onConfigUpdate(update.configOptions);
    } else if (kind === "available_commands_update") {
      if (handler.onCommandsUpdate) handler.onCommandsUpdate(update.availableCommands || []);
    }
  },

  _acpExtractChunkText(content) {
    if (!content) return "";
    if (typeof content === "string") return content;
    if (content.type === "text" && typeof content.text === "string") return content.text;
    if (Array.isArray(content)) return content.map((c) => this._acpExtractChunkText(c)).join("");
    return "";
  },

  _acpSyncSessionConfig(conn, sid, patch) {
    const applyTo = (entry) => {
      if (!entry || entry.sessionId !== sid) return;
      const merged = {
        configOptions: patch.configOptions || (entry.config && entry.config.rawConfigOptions),
        models: patch.models || (entry.config && entry.config.rawModels),
        modes: patch.modes || (entry.config && entry.config.rawModes),
      };
      entry.config = this._acpNormalizeConfig(merged);
      if (conn.agentId) {
        const meta = this._acpMetaCache.get(conn.agentId);
        if (meta) meta.config = entry.config;
      }
    };
    for (const s of this._acpPaperSessions.values()) applyTo(s);
    if (this._acpPool.primary && this._acpPool.primary.metaSession) applyTo(this._acpPool.primary.metaSession);
    if (this._acpPool.light && this._acpPool.light.metaSession) applyTo(this._acpPool.light.metaSession);
  },

  _acpSyncSessionMode(conn, sid, modeId) {
    const applyTo = (entry) => {
      if (!entry || entry.sessionId !== sid || !entry.config) return;
      const rawModes = entry.config.rawModes ? Object.assign({}, entry.config.rawModes, { currentModeId: modeId }) : null;
      const rawCfg = (entry.config.rawConfigOptions || []).map((c) =>
        (c && (c.category === "mode" || c.id === "mode")) ? Object.assign({}, c, { currentValue: modeId }) : c
      );
      entry.config = this._acpNormalizeConfig({ configOptions: rawCfg, models: entry.config.rawModels, modes: rawModes });
    };
    for (const s of this._acpPaperSessions.values()) applyTo(s);
    if (this._acpPool.primary && this._acpPool.primary.metaSession) applyTo(this._acpPool.primary.metaSession);
  },

  // ------------------------------------------------ connection pool
  async acpGetConnection(agentId, opts) {
    opts = opts || {};
    const id = agentId || this._acpActiveAgentId();
    const agent = this._acpAgentById(id);
    const useLight = !!opts.light && this._acpUseLightHelpers() && Array.isArray(agent.lightArgs) && agent.argsOverride == null;
    const slot = useLight ? "light" : "primary";

    const cur = this._acpPool[slot];
    if (cur && cur.agentId === id && cur.conn && cur.conn.alive) {
      cur.lastUsed = Date.now();
      return cur.conn;
    }

    // If switching agents, tear down stale pool entries & paper sessions first.
    if (cur && cur.agentId !== id) {
      await this._acpCloseSlot(slot);
      if (slot === "primary") {
        await this._acpCloseSlot("light");
        this._acpDropPaperSessionsForAgent(cur.agentId);
      }
    }

    if (this._acpConnecting[slot] && this._acpConnecting[slot].agentId === id) {
      return await this._acpConnecting[slot].promise;
    }

    const p = (async () => {
      const launch = await this.acpResolveAgentLaunch(agent, { light: useLight });
      if (!launch.command) throw new Error(launch.error || ("未找到 Agent：" + agent.name));
      const conn = await this._acpSpawnConnection(launch, {
        onClose: (closedConn) => {
          if (this._acpPool[slot] && this._acpPool[slot].conn === closedConn) {
            this._acpPool[slot] = null;
          }
          for (const [k, ps] of Array.from(this._acpPaperSessions.entries())) {
            if (ps.conn === closedConn) {
              if (ps.mcpReg) try { ps.mcpReg.dispose(); } catch (e) {}
              this._acpPaperSessions.delete(k);
            }
          }
        },
      });
      this._acpPool[slot] = { agentId: id, light: useLight, conn, metaSession: null, lastUsed: Date.now() };
      return conn;
    })();
    this._acpConnecting[slot] = { agentId: id, promise: p };
    try {
      return await p;
    } finally {
      if (this._acpConnecting[slot] && this._acpConnecting[slot].promise === p) {
        this._acpConnecting[slot] = null;
      }
    }
  },

  async _acpCloseSlot(slot) {
    const entry = this._acpPool[slot];
    this._acpPool[slot] = null;
    if (!entry) return;
    if (entry.metaSession && entry.conn && entry.conn.alive && this._acpSupportsCloseSession(entry.conn)) {
      try { await entry.conn.request("session/close", { sessionId: entry.metaSession.sessionId }, 1000); } catch (e) {}
    }
    if (entry.conn) {
      try { await entry.conn.close(); } catch (e) {}
    }
  },

  _acpDropPaperSessionsForAgent(agentId) {
    for (const [k, ps] of Array.from(this._acpPaperSessions.entries())) {
      if (!agentId || ps.agentId === agentId) {
        if (ps.mcpReg) try { ps.mcpReg.dispose(); } catch (e) {}
        this._acpPaperSessions.delete(k);
      }
    }
  },

  // Clean shutdown: kill warm ACP subprocesses + stop loopback MCP server.
  async acpShutdown() {
    this._acpDropPaperSessionsForAgent(null);
    await Promise.allSettled([this._acpCloseSlot("primary"), this._acpCloseSlot("light")]);
    this.acpStopMcpServer();
  },

  // ------------------------------------------------ session & config ops
  async _acpApplyConfigOption(conn, session, option, value) {
    if (!conn || !conn.alive || !session || !option) return session ? session.config : null;
    const val = String(value);
    if (option.kind === "config" && option.configId) {
      const res = await conn.request("session/set_config_option", {
        sessionId: session.sessionId,
        configId: option.configId,
        value: val,
      }, 15000);
      if (res && Array.isArray(res.configOptions)) {
        this._acpSyncSessionConfig(conn, session.sessionId, { configOptions: res.configOptions });
        session.config = this._acpNormalizeConfig({
          configOptions: res.configOptions,
          models: session.config && session.config.rawModels,
          modes: session.config && session.config.rawModes,
        });
      }
      return session.config;
    }
    if (option.category === "model") {
      await conn.request("session/set_model", { sessionId: session.sessionId, modelId: val }, 15000);
      const rawModels = session.config && session.config.rawModels
        ? Object.assign({}, session.config.rawModels, { currentModelId: val })
        : { currentModelId: val, availableModels: option.options.map((o) => ({ modelId: o.value, name: o.name })) };
      session.config = this._acpNormalizeConfig({
        configOptions: session.config && session.config.rawConfigOptions,
        models: rawModels,
        modes: session.config && session.config.rawModes,
      });
      return session.config;
    }
    if (option.category === "mode") {
      await conn.request("session/set_mode", { sessionId: session.sessionId, modeId: val }, 15000);
      this._acpSyncSessionMode(conn, session.sessionId, val);
      return session.config;
    }
    return session.config;
  },

  async _acpApplySavedPrefs(conn, session, agentId) {
    if (!session || !session.config) return;
    const pref = this._acpAgentPref(agentId);
    const applyIfValid = async (optGetter, wanted) => {
      if (!wanted) return;
      const opt = optGetter();
      if (!opt || !opt.options.length || opt.currentValue === wanted) return;
      if (!opt.options.some((o) => o.value === wanted)) return;
      try { await this._acpApplyConfigOption(conn, session, opt, wanted); } catch (e) { this.log("acp apply saved pref: " + e); }
    };
    // Apply model first (it may change valid thought_level/speed options), then
    // thought_level, speed, mode, and any saved toggles/extra select values.
    await applyIfValid(() => session.config && session.config.modelOption, pref.model);
    await applyIfValid(() => session.config && session.config.thoughtOption, pref.thought_level);
    await applyIfValid(() => session.config && session.config.speedOption, pref.speed);
    await applyIfValid(() => session.config && session.config.modeOption, pref.mode);
    const extra = (pref.configValues && typeof pref.configValues === "object") ? pref.configValues : {};
    for (const [cid, val] of Object.entries(extra)) {
      await applyIfValid(() => {
        if (!session.config) return null;
        return (session.config.toggleOptions || []).find((x) => x.configId === cid)
          || (session.config.extraOptions || []).find((x) => x.configId === cid)
          || null;
      }, val);
    }
  },

  _acpCaptureSessionMeta(conn, newRes) {
    if (!conn || !newRes) return;
    const tier = newRes._meta && newRes._meta.antigravity && newRes._meta.antigravity.tier;
    if (tier && tier.name && (!conn.authStatus || !conn.authStatus.label)) {
      this._acpUpdateAuthStatus(conn, { state: "authenticated", label: String(tier.name) });
    }
  },

  // Probe the active (or specified) ACP agent to populate live model/config UI.
  async acpProbeAgent(agentId, opts) {
    opts = opts || {};
    const id = agentId || this._acpActiveAgentId();
    if (!opts.force) {
      const cached = this._acpMetaCache.get(id);
      if (cached && cached.config && (Date.now() - cached.updatedAt) < 120000) return cached;
    }
    const conn = await this.acpGetConnection(id, { light: false });
    const poolEntry = this._acpPool.primary;

    // Reuse an existing live paper session's config if available to avoid creating extra sessions.
    let existing = null;
    for (const ps of this._acpPaperSessions.values()) {
      if (ps.agentId === id && ps.conn === conn && ps.config) { existing = ps; break; }
    }
    if (existing && !opts.force) {
      const meta = {
        agentId: id,
        agentInfo: conn.agentInfo,
        capabilities: conn.agentCapabilities,
        authMethods: conn.authMethods,
        authStatus: conn.authStatus,
        config: existing.config,
        updatedAt: Date.now(),
      };
      this._acpMetaCache.set(id, meta);
      return meta;
    }

    // Otherwise create or reuse the connection's lightweight metadata session.
    let ms = poolEntry && poolEntry.metaSession;
    if (!ms || opts.force) {
      const newParams = { cwd: conn.cwd, mcpServers: [] };
      if (this._acpSupportsEphemeralSession(conn)) newParams._meta = { ephemeral: true };
      const res = await conn.request("session/new", newParams, 60000);
      this._acpCaptureSessionMeta(conn, res);
      ms = {
        sessionId: res.sessionId,
        config: this._acpNormalizeConfig(res),
      };
      await this._acpApplySavedPrefs(conn, ms, id);
      if (poolEntry) poolEntry.metaSession = ms;
    }

    const meta = {
      agentId: id,
      agentInfo: conn.agentInfo,
      capabilities: conn.agentCapabilities,
      authMethods: conn.authMethods,
      authStatus: conn.authStatus,
      config: ms.config,
      updatedAt: Date.now(),
    };
    this._acpMetaCache.set(id, meta);
    // Sync display labels into saved agent prefs so cold-start pill renders nicely.
    if (ms.config && ms.config.modelOption) {
      const patch = { modelLabel: ms.config.modelOption.currentName };
      if (ms.config.thoughtOption) patch.thoughtLabel = ms.config.thoughtOption.currentName;
      this._acpSetAgentPref(id, patch);
    }
    return meta;
  },

  // Switch a config option (model / thought_level / speed / mode / toggle / custom) from the UI:
  // persists per-agent AND applies live to every open session of that agent.
  async acpSelectConfig(agentId, option, value) {
    const id = agentId || this._acpActiveAgentId();
    const hit = (option && option.options || []).find((o) => o.value === value);
    const label = hit ? hit.name : value;
    const cat = String((option && option.category) || "").toLowerCase();
    const cid = String((option && option.configId) || "").toLowerCase();
    if (cat === "model") this._acpSetAgentPref(id, { model: value, modelLabel: label });
    else if (cat === "thought_level" || cat === "reasoning_effort") this._acpSetAgentPref(id, { thought_level: value, thoughtLabel: label });
    else if (cat === "speed" || cid === "fast" || cid === "fast-mode") this._acpSetAgentPref(id, { speed: value });
    else if (cat === "mode") this._acpSetAgentPref(id, { mode: value });
    else if (option && option.configId) this._acpSetAgentPref(id, { configValues: { [option.configId]: value } });

    let latestConfig = null;
    const targets = [];
    for (const ps of this._acpPaperSessions.values()) {
      if (ps.agentId === id && ps.conn && ps.conn.alive) targets.push({ conn: ps.conn, session: ps });
    }
    if (this._acpPool.primary && this._acpPool.primary.agentId === id && this._acpPool.primary.metaSession && this._acpPool.primary.conn.alive) {
      targets.push({ conn: this._acpPool.primary.conn, session: this._acpPool.primary.metaSession });
    }
    for (const t of targets) {
      try {
        latestConfig = await this._acpApplyConfigOption(t.conn, t.session, option, value);
      } catch (e) { this.log("acpSelectConfig live apply: " + e); }
    }
    if (latestConfig) {
      const meta = this._acpMetaCache.get(id);
      if (meta) { meta.config = latestConfig; meta.updatedAt = Date.now(); }
      if (latestConfig.thoughtOption) {
        this._acpSetAgentPref(id, {
          thought_level: latestConfig.thoughtOption.currentValue,
          thoughtLabel: latestConfig.thoughtOption.currentName,
        });
      }
      if (latestConfig.modelOption) {
        this._acpSetAgentPref(id, {
          model: latestConfig.modelOption.currentValue,
          modelLabel: latestConfig.modelOption.currentName,
        });
      }
    }
    return latestConfig;
  },

  // -------------------------------------- persisted local session IDs
  _acpSessionMetaPath(attachment) {
    if (!attachment || typeof PathUtils === "undefined" || typeof Zotero === "undefined" || !Zotero.DataDirectory) return null;
    const dir = PathUtils.join(Zotero.DataDirectory.dir, "aireader");
    return { dir, path: PathUtils.join(dir, attachment.libraryID + "-" + attachment.key + "-acp.json") };
  },
  async _acpLoadSavedSessionId(attachment, agentId) {
    try {
      const loc = this._acpSessionMetaPath(attachment);
      if (!loc || typeof IOUtils === "undefined" || !(await IOUtils.exists(loc.path))) return null;
      const obj = JSON.parse(await IOUtils.readUTF8(loc.path));
      if (obj && obj.agentId === agentId && obj.sessionId) return String(obj.sessionId);
    } catch (e) {}
    return null;
  },
  async _acpSaveSessionId(attachment, agentId, sessionId) {
    try {
      const loc = this._acpSessionMetaPath(attachment);
      if (!loc || typeof IOUtils === "undefined") return;
      await IOUtils.makeDirectory(loc.dir, { ignoreExisting: true });
      await IOUtils.writeUTF8(loc.path, JSON.stringify({ agentId, sessionId, updatedAt: new Date().toISOString() }));
    } catch (e) {}
  },
  async acpClearPaperSession(attachmentOrKey) {
    const key = typeof attachmentOrKey === "string" ? attachmentOrKey : (attachmentOrKey && attachmentOrKey.key);
    const att = typeof attachmentOrKey === "object" ? attachmentOrKey : null;
    if (key) {
      for (const k of Array.from(this._acpPaperSessions.keys())) {
        if (k === key || k.startsWith(key + "::")) {
          const ps = this._acpPaperSessions.get(k);
          this._acpPaperSessions.delete(k);
          if (ps && ps.mcpReg) try { ps.mcpReg.dispose(); } catch (e) {}
          if (ps && ps.conn && ps.conn.alive && this._acpSupportsCloseSession(ps.conn)) {
            ps.conn.request("session/close", { sessionId: ps.sessionId }, 2000).catch(() => {});
          }
        }
      }
    }
    if (att) {
      try {
        const loc = this._acpSessionMetaPath(att);
        if (loc && typeof IOUtils !== "undefined" && typeof IOUtils.remove === "function") {
          await IOUtils.remove(loc.path, { ignoreAbsent: true });
        }
      } catch (e) {}
    }
  },

  // Acquire or create a persistent ACP session for a paper (or multi-paper basket).
  async acpEnsurePaperSession(sessionKey, opts) {
    opts = opts || {};
    const agentId = opts.agentId || this._acpActiveAgentId();
    const conn = await this.acpGetConnection(agentId, { light: false });
    const fullKey = sessionKey + "::" + agentId;
    const existing = this._lruGet(this._acpPaperSessions, fullKey);
    if (existing && existing.conn === conn && conn.alive) {
      // CRITICAL: always rebind turn-scoped MCP handlers (execTool, onToolStart,
      // onToolEnd, resources, prompts) to the CURRENT turn's bubble & toolCtx so
      // Turn 2+ tool calls NEVER render into Turn 1's bubble!
      if (existing.mcpReg) {
        if (opts.mcpSpec && typeof existing.mcpReg.setHandlers === "function") {
          existing.mcpReg.setHandlers(opts.mcpSpec);
        } else if (opts.mcpTools) {
          existing.mcpReg.updateTools(opts.mcpTools);
        }
      }
      return existing;
    }

    let mcpReg = null;
    const mcpServers = [];
    if (opts.mcpSpec) {
      mcpReg = await this.acpRegisterMcpContext(opts.mcpSpec);
      const srv = await this.acpBuildMcpServerEntry(mcpReg, conn.agentCapabilities, conn.launch && conn.launch.env);
      if (srv) mcpServers.push(srv);
    }

    let sessionId = null;
    let config = null;
    let resumed = false;

    // Try resuming/loading a saved local session when supported & no forced reset.
    if (opts.attachment && !opts.fresh) {
      const savedSid = await this._acpLoadSavedSessionId(opts.attachment, agentId);
      if (savedSid) {
        if (this._acpSupportsLoadSession(conn)) {
          conn.sessionHandlers.set(savedSid, { replaying: true });
          try {
            const loadRes = await conn.request("session/load", {
              sessionId: savedSid,
              cwd: conn.cwd,
              mcpServers,
            }, 20000);
            sessionId = savedSid;
            config = this._acpNormalizeConfig(loadRes || {});
            resumed = true;
          } catch (e) {
            this.log("ACP session/load fallback to session/new: " + e);
          } finally {
            conn.sessionHandlers.delete(savedSid);
          }
        } else if (this._acpSupportsResumeSession(conn)) {
          try {
            const res = await conn.request("session/resume", {
              sessionId: savedSid,
              cwd: conn.cwd,
              mcpServers,
            }, 20000);
            sessionId = savedSid;
            config = this._acpNormalizeConfig(res || {});
            resumed = true;
          } catch (e) {
            this.log("ACP session/resume fallback to session/new: " + e);
          }
        }
      }
    }

    if (!sessionId) {
      const newParams = { cwd: conn.cwd, mcpServers };
      if (opts.systemAppend && this._acpSupportsSystemPromptAppend(conn)) {
        newParams._meta = { antigravity: { systemPrompt: { append: opts.systemAppend } } };
      }
      let newRes;
      try {
        newRes = await conn.request("session/new", newParams, 60000);
      } catch (e) {
        if (mcpReg) try { mcpReg.dispose(); } catch (e2) {}
        throw e;
      }
      this._acpCaptureSessionMeta(conn, newRes);
      sessionId = newRes.sessionId;
      config = this._acpNormalizeConfig(newRes);
      if (opts.attachment) this._acpSaveSessionId(opts.attachment, agentId, sessionId).catch(() => {});
    }

    const entry = {
      key: fullKey,
      agentId,
      sessionId,
      conn,
      config,
      mcpReg,
      resumed,
      systemSent: resumed,
      skillId: opts.skillId || "",
      deepRead: !!opts.deepRead,
      customPrompt: opts.customPrompt || "",
      language: opts.language || "",
      fullPaperSent: false,
      sentBlockIds: new Set(),
      lastAnnosSig: "",
      figureDigestSent: false,
      systemViaMeta: !!(opts.systemAppend && this._acpSupportsSystemPromptAppend(conn) && !resumed),
    };
    await this._acpApplySavedPrefs(conn, entry, agentId);

    // Keep meta cache fresh so model pill immediately reflects active session config.
    this._acpMetaCache.set(agentId, {
      agentId,
      agentInfo: conn.agentInfo,
      capabilities: conn.agentCapabilities,
      authMethods: conn.authMethods,
      authStatus: conn.authStatus,
      config: entry.config,
      updatedAt: Date.now(),
    });

    // Evict oldest session if cap reached, closing cleanly on the agent.
    if (this._acpPaperSessions.size >= 15 && !this._acpPaperSessions.has(fullKey)) {
      const oldestKey = this._acpPaperSessions.keys().next().value;
      const oldest = this._acpPaperSessions.get(oldestKey);
      this._acpPaperSessions.delete(oldestKey);
      if (oldest) {
        if (oldest.mcpReg) try { oldest.mcpReg.dispose(); } catch (e) {}
        if (oldest.conn && oldest.conn.alive && this._acpSupportsCloseSession(oldest.conn)) {
          oldest.conn.request("session/close", { sessionId: oldest.sessionId }, 2000).catch(() => {});
        }
      }
    }
    this._lruSet(this._acpPaperSessions, fullKey, entry, 15);
    return entry;
  },

  // ------------------------------------------------ prompt execution
  _acpExtractUsage(meta, obj) {
    if (!meta || !obj || typeof obj !== "object") return;
    const u = (obj._meta && obj._meta.antigravity && obj._meta.antigravity.turnUsage)
      || obj.usage
      || obj;
    if (u && typeof u === "object") {
      if (u.inputTokens != null) meta.inTok = u.inputTokens;
      if (u.outputTokens != null) meta.outTok = u.outputTokens;
      if (u.cachedReadTokens != null) meta.cacheRead = u.cachedReadTokens;
      if (u.cachedWriteTokens != null) meta.cacheWrite = u.cachedWriteTokens;
      if (u.thoughtTokens != null) meta.thoughtTok = u.thoughtTokens;
    }
    if (obj.used != null && obj.size != null && obj.size > 0) {
      meta.ctxUsed = obj.used;
      meta.ctxSize = obj.size;
    }
    if (obj.cost && typeof obj.cost.amount === "number" && obj.cost.amount > 0) {
      meta.costUsd = obj.cost.amount;
    }
  },

  async acpPromptSession(conn, sessionId, promptBlocks, handlers) {
    handlers = handlers || {};
    const meta = handlers.meta || {};
    let fullText = "";
    let fullThought = "";
    let cancelled = false;
    let pendingPermCancel = null;

    const triggerCancel = () => {
      if (cancelled) return;
      cancelled = true;
      if (pendingPermCancel) { try { pendingPermCancel(); } catch (e) {} pendingPermCancel = null; }
      conn.notify("session/cancel", { sessionId });
    };

    let cancelTimer = null;
    let onAbort = null;
    if (typeof handlers.shouldStop === "function") {
      if (handlers.shouldStop()) {
        return { text: "", thought: "", stopReason: "cancelled", usage: null };
      }
      const win = (typeof Zotero !== "undefined" && Zotero.getMainWindow) ? Zotero.getMainWindow() : null;
      const setI = (win && typeof win.setInterval === "function") ? win.setInterval.bind(win) : setInterval;
      const clrI = (win && typeof win.clearInterval === "function") ? win.clearInterval.bind(win) : clearInterval;
      const iv = setI(() => {
        try {
          if (handlers.shouldStop()) { triggerCancel(); clrI(iv); }
        } catch (e) {}
      }, 120);
      if (iv && iv.unref) iv.unref();
      cancelTimer = () => { try { clrI(iv); } catch (e) {} };
    }
    if (handlers.abortSignal) {
      if (handlers.abortSignal.aborted) {
        if (cancelTimer) cancelTimer();
        return { text: "", thought: "", stopReason: "cancelled", usage: null };
      }
      onAbort = () => triggerCancel();
      try { handlers.abortSignal.addEventListener("abort", onAbort, { once: true }); } catch (e) {}
    }

    conn.sessionHandlers.set(sessionId, {
      replaying: false,
      onDelta: (t) => {
        fullText += t;
        if (handlers.onDelta) handlers.onDelta(t);
      },
      onThought: (t) => {
        fullThought += t;
        if (handlers.onThought) handlers.onThought(t);
      },
      onToolCall: handlers.onToolCall || null,
      onToolUpdate: handlers.onToolUpdate || null,
      onPlan: handlers.onPlan || null,
      onConfigUpdate: handlers.onConfigUpdate || null,
      onUsage: (u) => {
        this._acpExtractUsage(meta, u);
        if (handlers.onUsage) handlers.onUsage(u);
      },
      onStatus: handlers.onStatus || null,
      onPermission: handlers.onPermission ? (params, info) => new Promise((resolve) => {
        if (cancelled) return resolve({ cancelled: true });
        let settled = false;
        const done = (v) => { if (settled) return; settled = true; pendingPermCancel = null; resolve(v); };
        pendingPermCancel = () => done({ cancelled: true });
        Promise.resolve(handlers.onPermission(params, info)).then(done, () => done({ cancelled: true }));
      }) : null,
    });

    try {
      // Long agentic tool loops can take minutes; rely on explicit session/cancel
      // or a generous 15-minute ceiling so reading/share-agent runs aren't cut off.
      const res = await conn.request("session/prompt", {
        sessionId,
        prompt: promptBlocks,
      }, handlers.timeoutMs != null ? handlers.timeoutMs : 900000);
      if (res && res.usage) this._acpExtractUsage(meta, res);
      return {
        text: fullText,
        thought: fullThought,
        stopReason: (res && res.stopReason) || (cancelled ? "cancelled" : "end_turn"),
        usage: (res && res.usage) || null,
      };
    } finally {
      conn.sessionHandlers.delete(sessionId);
      if (cancelTimer) cancelTimer();
      if (onAbort && handlers.abortSignal) {
        try { handlers.abortSignal.removeEventListener("abort", onAbort); } catch (e) {}
      }
    }
  },

  // Convert AI Reader's standard chat/vision `messages` array into ACP
  // `{ systemText, blocks: ContentBlock[] }` (supporting text + base64 images).
  _acpMessagesToPrompt(messages) {
    const sysParts = [];
    const textParts = [];
    const images = [];
    const pushDataURI = (uri) => {
      const m = /^data:(image\/[a-z.+-]+);base64,([\s\S]*)$/i.exec(String(uri || ""));
      if (m) images.push({ type: "image", mimeType: m[1], data: m[2] });
    };
    const extractParts = (content) => {
      if (typeof content === "string") return content;
      if (!Array.isArray(content)) return "";
      const strs = [];
      for (const b of content) {
        if (!b || typeof b !== "object") continue;
        if ((b.type === "text" || b.type === "input_text") && b.text) strs.push(String(b.text));
        else if (b.type === "image_url" && b.image_url) pushDataURI(typeof b.image_url === "string" ? b.image_url : b.image_url.url);
        else if (b.type === "input_image" && b.image_url) pushDataURI(b.image_url);
        else if (b.type === "image" && b.source && b.source.data) {
          images.push({ type: "image", mimeType: b.source.media_type || "image/png", data: b.source.data });
        }
      }
      return strs.join("\n");
    };

    const nonSys = [];
    for (const m of (messages || [])) {
      if (!m) continue;
      if (m.role === "system") {
        const s = extractParts(m.content);
        if (s.trim()) sysParts.push(s.trim());
      } else {
        nonSys.push({ role: m.role, text: extractParts(m.content) });
      }
    }
    if (nonSys.length === 1 && nonSys[0].role === "user") {
      if (nonSys[0].text) textParts.push(nonSys[0].text);
    } else {
      for (const m of nonSys) {
        if (!m.text) continue;
        textParts.push((m.role === "assistant" ? "【助手】\n" : "【用户】\n") + m.text);
      }
    }

    const systemText = sysParts.join("\n\n");
    const blocks = [];
    const mainText = textParts.join("\n\n");
    if (mainText) blocks.push({ type: "text", text: mainText });
    for (const img of images) blocks.push(img);
    if (!blocks.length) blocks.push({ type: "text", text: "" });
    return { systemText, blocks, hasImages: images.length > 0 };
  },

  // Run an isolated ephemeral ACP session (used for popup explain/translate,
  // figure vision, one-pager, full-text translation, annotate agent, share agent).
  async acpRunOneShot(messages, opts) {
    opts = opts || {};
    const agentId = opts.agentId || this._acpActiveAgentId();
    const useLight = opts.light !== false && !opts.mcpSpec;
    const conn = await this.acpGetConnection(agentId, { light: useLight });
    const converted = Array.isArray(messages)
      ? this._acpMessagesToPrompt(messages)
      : { systemText: opts.systemAppend || "", blocks: Array.isArray(opts.promptBlocks) ? opts.promptBlocks : [{ type: "text", text: String(messages || "") }], hasImages: false };

    if (converted.hasImages && !this._acpSupportsImagePrompt(conn)) {
      throw new Error("当前 ACP Agent (" + ((conn.agentInfo && conn.agentInfo.name) || agentId) + ") 未声明图片输入能力（promptCapabilities.image）。");
    }

    let mcpReg = null;
    const mcpServers = [];
    if (opts.mcpSpec) {
      mcpReg = await this.acpRegisterMcpContext(opts.mcpSpec);
      const srv = await this.acpBuildMcpServerEntry(mcpReg, conn.agentCapabilities, conn.launch && conn.launch.env);
      if (srv) mcpServers.push(srv);
    }

    const newParams = { cwd: conn.cwd, mcpServers };
    const sysText = opts.systemAppend || converted.systemText;
    const sysViaMeta = !!(sysText && this._acpSupportsSystemPromptAppend(conn));
    if (sysViaMeta || this._acpSupportsEphemeralSession(conn)) {
      newParams._meta = {};
      if (sysViaMeta) newParams._meta.antigravity = { systemPrompt: { append: sysText } };
      // Codex ACP supports `_meta.ephemeral: true` so one-shot helper tasks
      // (popup explain, translate, figure vision) don't clutter session history.
      if (this._acpSupportsEphemeralSession(conn)) newParams._meta.ephemeral = true;
    }

    let sessionId = null;
    try {
      const newRes = await conn.request("session/new", newParams, 60000);
      this._acpCaptureSessionMeta(conn, newRes);
      sessionId = newRes.sessionId;
      const tmpSession = { sessionId, config: this._acpNormalizeConfig(newRes) };
      await this._acpApplySavedPrefs(conn, tmpSession, agentId);

      const promptBlocks = converted.blocks.slice();
      if (sysText && !sysViaMeta) {
        const safeSys = this._acpIsAntigravityConn(conn) ? this._acpEscapeContextCommands(sysText) : sysText;
        const prefix = "<zotero_reader_instructions>\n" + safeSys + "\n</zotero_reader_instructions>\n\n";
        if (promptBlocks[0] && promptBlocks[0].type === "text") {
          promptBlocks[0] = { type: "text", text: prefix + promptBlocks[0].text };
        } else {
          promptBlocks.unshift({ type: "text", text: prefix });
        }
      }

      return await this.acpPromptSession(conn, sessionId, promptBlocks, {
        onDelta: opts.onDelta,
        onThought: opts.onThought,
        onToolCall: opts.onToolCall,
        onToolUpdate: opts.onToolUpdate,
        onPlan: opts.onPlan,
        onStatus: opts.onStatus,
        onPermission: opts.onPermission,
        shouldStop: opts.shouldStop,
        abortSignal: opts.abortSignal,
        meta: opts.meta,
        timeoutMs: opts.timeoutMs,
      });
    } finally {
      if (sessionId && conn.alive && this._acpSupportsCloseSession(conn)) {
        conn.request("session/close", { sessionId }, 2000).catch(() => {});
      }
      if (mcpReg) try { mcpReg.dispose(); } catch (e) {}
    }
  },

  _acpFriendlyError(e, agentId) {
    const raw = (e && e.message) ? String(e.message) : String(e || "ACP 出错");
    const m = raw.toLowerCase();
    const agent = this._acpAgentById(agentId || this._acpActiveAgentId());
    const hint = (agent && agent.loginHint) ? ("\n提示：" + agent.loginHint) : "";
    if (/auth|unauthenticated|login|credential|not signed in|sign in/.test(m) || (e && e.code === -32000 && /auth|login/.test(m))) {
      return "ACP Agent 尚未登录或凭证失效。" + hint + "\n\n（原始信息：" + raw.slice(0, 300) + "）";
    }
    if (/未在本机找到|未找到|bad_executable|enoent|not found/.test(m)) {
      return raw + "\n请到「设置 → AI Reader → ACP Agent」扫描本机 Agent 或手动填写可执行文件路径。";
    }
    if (/econnrefused|etimedout|enotfound|proxy|disconnect|network|fetch failed|socket/.test(m)) {
      return raw + "\n提示：如处于代理或内网环境，可在「设置 → AI Reader → 网络代理」配置手动代理或切换直连。";
    }
    return raw;
  },
});
