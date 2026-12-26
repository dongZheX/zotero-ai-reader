/* acp-mcp.js — In-process loopback MCP (Model Context Protocol) server for
 * Zotero AI Reader. Exposes paper-reading, annotation, figure-vision, scholarly
 * discovery, and share-generation tools to ANY ACP agent via:
 *   1) Streamable HTTP on 127.0.0.1:<ephemeral> (zero extra processes when
 *      agentCapabilities.mcpCapabilities.http is true, e.g. agy acp);
 *   2) Automatic stdio-to-HTTP bridge fallback for ACP agents that only
 *      implement the baseline stdio MCP transport.
 * Security: 127.0.0.1 only, per-launch 256-bit Bearer token, Origin check,
 * and per-session opaque /mcp/<ctxToken> routing so concurrent papers/tasks
 * never cross-contaminate tools or annotations.
 * Loaded after acp-registry.js; attaches to global AIReader via Object.assign.
 */

Object.assign(AIReader, {
  _mcpServer: null,
  _mcpPort: 0,
  _mcpToken: null,
  _mcpContexts: new Map(), // ctxToken -> { tools, toolNames, execTool, onToolStart, onToolEnd }
  _mcpBridgePath: null,

  _acpRandomHex(bytes) {
    bytes = bytes || 16;
    const arr = new Uint8Array(bytes);
    let filled = false;
    try {
      const c = (typeof crypto !== "undefined" && crypto && crypto.getRandomValues)
        ? crypto
        : (typeof Zotero !== "undefined" && Zotero.getMainWindow && Zotero.getMainWindow() && Zotero.getMainWindow().crypto);
      if (c && typeof c.getRandomValues === "function") { c.getRandomValues(arr); filled = true; }
    } catch (e) {}
    if (!filled) {
      for (let i = 0; i < bytes; i++) arr[i] = Math.floor(Math.random() * 256);
    }
    return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
  },

  _acpConstTimeEq(a, b) {
    const sa = String(a || ""), sb = String(b || "");
    if (sa.length !== sb.length) return false;
    let diff = 0;
    for (let i = 0; i < sa.length; i++) diff |= (sa.charCodeAt(i) ^ sb.charCodeAt(i));
    return diff === 0;
  },

  _acpIsAllowedOrigin(origin) {
    if (!origin) return true; // non-browser MCP clients omit Origin
    return /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(String(origin).trim());
  },

  // Convert AI Reader's internal tool output (plain string or {text, images:[dataURI]})
  // into a standard MCP CallToolResult.
  _mcpFormatToolOutput(output) {
    if (output && typeof output === "object" && Array.isArray(output.images)) {
      const content = [];
      if (output.text) content.push({ type: "text", text: String(output.text) });
      for (const uri of output.images) {
        const m = /^data:(image\/[a-z.+-]+);base64,([\s\S]*)$/i.exec(String(uri || ""));
        if (m) content.push({ type: "image", data: m[2], mimeType: m[1] });
      }
      if (!content.length) content.push({ type: "text", text: String(output.text || "ok") });
      return { content };
    }
    const text = (typeof output === "string") ? output : JSON.stringify(output != null ? output : "");
    return { content: [{ type: "text", text }] };
  },

  // Pure JSON-RPC 2.0 MCP request dispatcher (unit-tested directly in Node).
  // Returns a JSON-RPC response object, or null for notifications (HTTP 202).
  async _mcpHandleRpc(ctx, msg) {
    if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
      return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } };
    }
    const id = msg.id;
    const isNotification = (id === undefined || id === null) && !("id" in msg);
    const method = String(msg.method || "");
    const params = (msg.params && typeof msg.params === "object") ? msg.params : {};

    if (isNotification || method.startsWith("notifications/")) {
      return null;
    }

    if (method === "server/discover") {
      // Sent by Antigravity MCP client ahead of initialize.
      return { jsonrpc: "2.0", id, result: {} };
    }

    if (method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: String(params.protocolVersion || "2024-11-05"),
          capabilities: { tools: {}, resources: {}, prompts: {} },
          serverInfo: { name: "zotero-ai-reader", version: String(this.version || "0.10.1") },
        },
      };
    }

    if (method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }

    if (method === "resources/list") {
      const resources = (typeof ctx.getResources === "function") ? (await ctx.getResources() || []) : [];
      return { jsonrpc: "2.0", id, result: { resources } };
    }

    if (method === "resources/read") {
      const uri = String(params.uri || "");
      if (typeof ctx.readResource !== "function") {
        return { jsonrpc: "2.0", id, error: { code: -32002, message: "Resource not found: " + uri } };
      }
      try {
        const res = await ctx.readResource(uri);
        if (!res) return { jsonrpc: "2.0", id, error: { code: -32002, message: "Resource not found: " + uri } };
        const contents = Array.isArray(res) ? res : [res];
        return { jsonrpc: "2.0", id, result: { contents } };
      } catch (e) {
        return { jsonrpc: "2.0", id, error: { code: -32603, message: String((e && e.message) || e) } };
      }
    }

    if (method === "prompts/list") {
      const prompts = (typeof ctx.getPrompts === "function") ? (await ctx.getPrompts() || []) : [];
      return { jsonrpc: "2.0", id, result: { prompts } };
    }

    if (method === "prompts/get") {
      const name = String(params.name || "");
      const args = (params.arguments && typeof params.arguments === "object") ? params.arguments : {};
      if (typeof ctx.getPrompt !== "function") {
        return { jsonrpc: "2.0", id, error: { code: -32602, message: "Prompt not found: " + name } };
      }
      try {
        const p = await ctx.getPrompt(name, args);
        if (!p) return { jsonrpc: "2.0", id, error: { code: -32602, message: "Prompt not found: " + name } };
        return { jsonrpc: "2.0", id, result: p };
      } catch (e) {
        return { jsonrpc: "2.0", id, error: { code: -32603, message: String((e && e.message) || e) } };
      }
    }

    if (method === "tools/list") {
      const tools = (ctx.tools || []).map((t) => ({
        name: t.name,
        description: t.description || "",
        inputSchema: t.parameters || { type: "object", properties: {}, required: [] },
      }));
      return { jsonrpc: "2.0", id, result: { tools } };
    }

    if (method === "tools/call") {
      const name = String(params.name || "");
      const args = (params.arguments && typeof params.arguments === "object") ? params.arguments : {};
      if (!ctx.toolNames || !ctx.toolNames.has(name)) {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify({ error: "Tool not available in this context: " + name }) }],
            isError: true,
          },
        };
      }
      // Snapshot current turn's callbacks & callId before awaiting so even if
      // another call overlaps, start/end always pair on the same turn bubble.
      const callId = ++ctx._callSeq;
      const onStart = ctx.onToolStart;
      const onEnd = ctx.onToolEnd;
      const execFn = ctx.execTool;
      if (onStart) { try { onStart(name, args, callId); } catch (e) {} }
      try {
        const res = await execFn(name, args);
        if (onEnd) { try { onEnd(name, args, res, callId); } catch (e) {} }
        const formatted = this._mcpFormatToolOutput(res ? res.output : "");
        return { jsonrpc: "2.0", id, result: formatted };
      } catch (e) {
        const errText = JSON.stringify({ error: String((e && e.message) || e) });
        if (onEnd) {
          try { onEnd(name, args, { output: errText, render: { label: name, outcome: "✕ 失败" }, error: e }, callId); } catch (e2) {}
        }
        return {
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: errText }], isError: true },
        };
      }
    }

    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: "Method not found: " + method },
    };
  },

  // Read UTF-8 POST body from Gecko's nsIHttpRequest.bodyInputStream.
  _mcpReadGeckoBody(request) {
    const stream = request.bodyInputStream;
    if (!stream) return "";
    let raw = "";
    try {
      const { NetUtil } = ChromeUtils.importESModule("resource://gre/modules/NetUtil.sys.mjs");
      const avail = stream.available ? stream.available() : 0;
      if (avail > 0) {
        const bytes = NetUtil.readInputStreamToString(stream, avail);
        raw = (typeof Zotero !== "undefined" && Zotero.Utilities && Zotero.Utilities.Internal && Zotero.Utilities.Internal.decodeUTF8)
          ? Zotero.Utilities.Internal.decodeUTF8(bytes)
          : new TextDecoder("utf-8").decode(Uint8Array.from(bytes, (c) => c.charCodeAt(0) & 0xff));
        return raw;
      }
    } catch (e) {}
    try {
      const sis = Components.classes["@mozilla.org/scriptableinputstream;1"].createInstance(Components.interfaces.nsIScriptableInputStream);
      sis.init(stream);
      const chunks = [];
      while (sis.available() > 0) chunks.push(sis.read(sis.available()));
      const bin = chunks.join("");
      return new TextDecoder("utf-8").decode(Uint8Array.from(bin, (c) => c.charCodeAt(0) & 0xff));
    } catch (e) {
      return raw;
    }
  },

  // Write a UTF-8 string cleanly to Gecko's nsIHttpResponse.bodyOutputStream
  // (raw response.write() truncates non-ASCII code points!).
  _mcpWriteGeckoResponse(response, statusCode, statusText, bodyStr, contentType) {
    response.setStatusLine("1.1", statusCode, statusText);
    if (contentType) response.setHeader("Content-Type", contentType, false);
    if (!bodyStr) return;
    const bytes = new TextEncoder().encode(String(bodyStr));
    response.setHeader("Content-Length", String(bytes.length), false);
    try {
      const bos = Components.classes["@mozilla.org/binaryoutputstream;1"].createInstance(Components.interfaces.nsIBinaryOutputStream);
      bos.setOutputStream(response.bodyOutputStream);
      bos.writeByteArray(Array.from(bytes));
    } catch (e) {
      // Fallback: write Latin1 byte string
      let bin = "";
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      response.write(bin);
    }
  },

  // Shared HTTP-layer dispatcher used by both Gecko HttpServer and Node test server.
  async _mcpHandleHttpRequest(req) {
    const method = String(req.method || "GET").toUpperCase();
    const path = String(req.path || "");
    const getHeader = (name) => {
      if (typeof req.getHeader === "function") return req.getHeader(name);
      const h = req.headers || {};
      const low = name.toLowerCase();
      for (const k of Object.keys(h)) if (k.toLowerCase() === low) return h[k];
      return "";
    };

    const origin = getHeader("origin");
    if (!this._acpIsAllowedOrigin(origin)) {
      return { status: 403, statusText: "Forbidden", contentType: "application/json", body: JSON.stringify({ error: "Forbidden origin" }) };
    }

    const auth = String(getHeader("authorization") || "").trim();
    const expected = "Bearer " + (this._mcpToken || "");
    if (!this._mcpToken || !this._acpConstTimeEq(auth, expected)) {
      return { status: 401, statusText: "Unauthorized", contentType: "application/json", body: JSON.stringify({ error: "Unauthorized" }) };
    }

    const m = /^\/mcp\/([a-f0-9]+)\/?$/i.exec(path);
    const ctx = m ? this._mcpContexts.get(m[1]) : null;
    if (!ctx) {
      return { status: 404, statusText: "Not Found", contentType: "application/json", body: JSON.stringify({ error: "Unknown MCP context" }) };
    }

    if (method === "DELETE") {
      return { status: 204, statusText: "No Content", contentType: "", body: "" };
    }
    if (method === "GET") {
      return { status: 405, statusText: "Method Not Allowed", contentType: "application/json", body: JSON.stringify({ error: "SSE GET stream not supported; use POST" }) };
    }
    if (method !== "POST") {
      return { status: 405, statusText: "Method Not Allowed", contentType: "application/json", body: JSON.stringify({ error: "Method not allowed" }) };
    }

    let msg;
    try { msg = JSON.parse(String(req.body || "")); }
    catch (e) {
      return {
        status: 400, statusText: "Bad Request", contentType: "application/json",
        body: JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }),
      };
    }

    const resp = await this._mcpHandleRpc(ctx, msg);
    if (resp === null) {
      return { status: 202, statusText: "Accepted", contentType: "", body: "" };
    }
    return { status: 200, statusText: "OK", contentType: "application/json; charset=utf-8", body: JSON.stringify(resp) };
  },

  async acpEnsureMcpServer() {
    if (this._mcpServer && this._mcpPort > 0) {
      return { port: this._mcpPort, token: this._mcpToken };
    }
    this._mcpToken = this._acpRandomHex(32);

    // Injectable test server factory (used by test/acp-mcp.js in Node).
    if (typeof this._acpHttpServerFactory === "function") {
      const inst = await this._acpHttpServerFactory((req) => this._mcpHandleHttpRequest(req));
      this._mcpServer = inst;
      this._mcpPort = inst.port;
      return { port: this._mcpPort, token: this._mcpToken };
    }

    const { HttpServer } = ChromeUtils.importESModule("chrome://remote/content/server/httpd.sys.mjs");
    const server = new HttpServer();
    const self = this;
    server.registerPrefixHandler("/mcp/", (request, response) => {
      response.processAsync();
      Promise.resolve().then(async () => {
        const body = self._mcpReadGeckoBody(request);
        const res = await self._mcpHandleHttpRequest({
          method: request.method,
          path: request.path,
          body,
          getHeader: (name) => { try { return request.hasHeader(name) ? request.getHeader(name) : ""; } catch (e) { return ""; } },
        });
        self._mcpWriteGeckoResponse(response, res.status, res.statusText, res.body, res.contentType);
      }).catch((e) => {
        self.log("mcp http error: " + e);
        try {
          self._mcpWriteGeckoResponse(response, 500, "Internal Server Error", JSON.stringify({ error: String((e && e.message) || e) }), "application/json");
        } catch (e2) {}
      }).finally(() => {
        try { response.finish(); } catch (e) {}
      });
    });
    server.start(-1); // random free port on localhost / 127.0.0.1
    this._mcpServer = server;
    this._mcpPort = server.identity.primaryPort;
    this.log("ACP MCP loopback server listening on 127.0.0.1:" + this._mcpPort);
    return { port: this._mcpPort, token: this._mcpToken };
  },

  acpStopMcpServer() {
    this._mcpContexts.clear();
    const srv = this._mcpServer;
    this._mcpServer = null;
    this._mcpPort = 0;
    this._mcpToken = null;
    if (!srv) return;
    try {
      if (typeof srv.stop === "function") srv.stop(() => {});
      else if (typeof srv.close === "function") srv.close();
    } catch (e) { this.log("acpStopMcpServer: " + e); }
  },

  async acpRegisterMcpContext(spec) {
    const { port, token } = await this.acpEnsureMcpServer();
    const ctxToken = this._acpRandomHex(16);
    const tools = Array.isArray(spec.tools) ? spec.tools.slice() : [];
    const entry = {
      _callSeq: 0,
      tools,
      toolNames: new Set(tools.map((t) => t.name)),
      execTool: spec.execTool,
      onToolStart: spec.onToolStart || null,
      onToolEnd: spec.onToolEnd || null,
      getResources: spec.getResources || null,
      readResource: spec.readResource || null,
      getPrompts: spec.getPrompts || null,
      getPrompt: spec.getPrompt || null,
    };
    this._mcpContexts.set(ctxToken, entry);
    const url = "http://127.0.0.1:" + port + "/mcp/" + ctxToken;
    const headers = [{ name: "Authorization", value: "Bearer " + token }];
    return {
      ctxToken,
      url,
      token,
      headers,
      updateTools: (nextTools) => {
        entry.tools = Array.isArray(nextTools) ? nextTools.slice() : [];
        entry.toolNames = new Set(entry.tools.map((t) => t.name));
      },
      // Rebind execution + UI callbacks atomically on every conversational turn
      // so persistent ACP sessions ALWAYS render tool blocks into the CURRENT
      // turn's bubble and mutate the CURRENT turn's tool context.
      setHandlers: (next) => {
        if (!next || typeof next !== "object") return;
        if (Array.isArray(next.tools)) {
          entry.tools = next.tools.slice();
          entry.toolNames = new Set(entry.tools.map((t) => t.name));
        }
        if (typeof next.execTool === "function") entry.execTool = next.execTool;
        if ("onToolStart" in next) entry.onToolStart = next.onToolStart || null;
        if ("onToolEnd" in next) entry.onToolEnd = next.onToolEnd || null;
        if ("getResources" in next) entry.getResources = next.getResources || null;
        if ("readResource" in next) entry.readResource = next.readResource || null;
        if ("getPrompts" in next) entry.getPrompts = next.getPrompts || null;
        if ("getPrompt" in next) entry.getPrompt = next.getPrompt || null;
      },
      clearUiHandlers: () => {
        entry.onToolStart = null;
        entry.onToolEnd = null;
      },
      dispose: () => { this._mcpContexts.delete(ctxToken); },
    };
  },

  // Minimal zero-dependency stdio→HTTP MCP bridge script, written lazily ONLY
  // for ACP agents whose agentCapabilities.mcpCapabilities.http is false.
  _MCP_STDIO_BRIDGE_JS: [
    'import readline from "node:readline";',
    'const url = process.argv[2];',
    'const token = process.env.AIREADER_MCP_TOKEN || "";',
    'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
    'let chain = Promise.resolve();',
    'rl.on("line", (line) => {',
    '  const s = line.trim(); if (!s) return;',
    '  chain = chain.then(async () => {',
    '    try {',
    '      const r = await fetch(url, {',
    '        method: "POST",',
    '        headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token },',
    '        body: s,',
    '      });',
    '      if (r.status === 202 || r.status === 204) return;',
    '      const txt = (await r.text()).trim();',
    '      if (txt) process.stdout.write(txt.replace(/[\\r\\n]+/g, " ") + "\\n");',
    '    } catch (e) {',
    '      let id = null; try { id = JSON.parse(s).id; } catch (_) {}',
    '      if (id !== undefined && id !== null) {',
    '        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message: String(e.message || e) } }) + "\\n");',
    '      }',
    '    }',
    '  });',
    '});',
  ].join("\n") + "\n",

  async _acpEnsureStdioBridge() {
    if (this._mcpBridgePath) {
      if (await this._acpFileExists(this._mcpBridgePath)) return this._mcpBridgePath;
    }
    const base = (typeof Zotero !== "undefined" && Zotero.DataDirectory && Zotero.DataDirectory.dir) || "/tmp";
    const dir = (typeof PathUtils !== "undefined" && PathUtils.join) ? PathUtils.join(base, "aireader") : (base + "/aireader");
    const filePath = (typeof PathUtils !== "undefined" && PathUtils.join) ? PathUtils.join(dir, "mcp-stdio-bridge.mjs") : (dir + "/mcp-stdio-bridge.mjs");
    if (typeof IOUtils !== "undefined" && typeof IOUtils.writeUTF8 === "function") {
      await IOUtils.makeDirectory(dir, { ignoreExisting: true });
      await IOUtils.writeUTF8(filePath, this._MCP_STDIO_BRIDGE_JS);
    }
    this._mcpBridgePath = filePath;
    return filePath;
  },

  // Build the ACP `mcpServers` entry appropriate for this agent's capabilities.
  async acpBuildMcpServerEntry(reg, agentCapabilities, env) {
    if (!reg) return null;
    const mcpCaps = (agentCapabilities && (agentCapabilities.mcpCapabilities || agentCapabilities.mcp_capabilities)) || {};
    if (mcpCaps.http) {
      return {
        type: "http",
        name: "zotero_reader",
        url: reg.url,
        headers: reg.headers,
      };
    }
    // Baseline ACP stdio MCP fallback (every ACP agent supports stdio MCP).
    // Explicitly strip proxy env vars & set loopback NO_PROXY so the bridge
    // never proxies its 127.0.0.1 loopback calls through an external proxy.
    const bridgeEnv = [
      { name: "AIREADER_MCP_TOKEN", value: reg.token },
      { name: "NO_PROXY", value: "127.0.0.1,localhost,::1,[::1]" },
      { name: "no_proxy", value: "127.0.0.1,localhost,::1,[::1]" },
      { name: "HTTP_PROXY", value: "" },
      { name: "http_proxy", value: "" },
      { name: "HTTPS_PROXY", value: "" },
      { name: "https_proxy", value: "" },
      { name: "ALL_PROXY", value: "" },
      { name: "all_proxy", value: "" },
    ];
    const nodePath = await this._acpFindExecutable("node", env || (await this._acpResolveEnv()));
    if (nodePath) {
      const bridgePath = await this._acpEnsureStdioBridge();
      return {
        name: "zotero_reader",
        command: nodePath,
        args: [bridgePath, reg.url],
        env: bridgeEnv,
      };
    }
    const pyPath = await this._acpFindExecutable("python3", env || (await this._acpResolveEnv()));
    if (pyPath) {
      const pyScript = 'import sys,os,urllib.request\nurl=sys.argv[1];tok=os.environ.get("AIREADER_MCP_TOKEN","")\nopener=urllib.request.build_opener(urllib.request.ProxyHandler({}))\nfor line in sys.stdin:\n s=line.strip()\n if not s: continue\n req=urllib.request.Request(url,data=s.encode(),headers={"Content-Type":"application/json","Authorization":"Bearer "+tok},method="POST")\n try:\n  with opener.open(req) as r:\n   if r.status not in (202,204):\n    out=r.read().decode().strip().replace("\\n"," ")\n    if out: print(out,flush=True)\n except Exception as e: pass\n';
      return {
        name: "zotero_reader",
        command: pyPath,
        args: ["-u", "-c", pyScript, reg.url],
        env: bridgeEnv,
      };
    }
    return null;
  },
});
