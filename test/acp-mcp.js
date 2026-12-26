// Unit tests for content/acp-mcp.js:
// real loopback HTTP MCP server via injectable factory, Bearer auth, Origin
// DNS-rebinding defense, context isolation, tools/list, tools/call (text &
// multimodal image), unauthorized tool rejection, and stdio bridge fallback.
const http = require('http');
const { loadInto } = require('./_load');

let pass = 0;
function ok(cond, msg) {
  if (!cond) { console.error('FAIL:', msg); process.exit(1); }
  console.log('  ✓', msg);
  pass++;
}

function makeNodeServerFactory() {
  return async (handler) => {
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c.toString('utf8'); });
      req.on('end', async () => {
        try {
          const out = await handler({
            method: req.method,
            path: (req.url || '').split('?')[0],
            headers: req.headers,
            body,
          });
          const hdrs = {};
          if (out.contentType) hdrs['Content-Type'] = out.contentType;
          res.writeHead(out.status, out.statusText, hdrs);
          res.end(out.body || '');
        } catch (e) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: String(e.message || e) }));
        }
      });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    return { port: srv.address().port, close: () => srv.close() };
  };
}

const memFiles = new Map();
const ctx = {
  Zotero: {
    debug() {}, isMac: true, isWin: false,
    DataDirectory: { dir: '/tmp/zotero-mcp-test' },
    Prefs: { get: () => '', set() {} },
    getMainWindow: () => null,
  },
  PathUtils: { join: (...a) => a.join('/') },
  IOUtils: {
    exists: async (p) => memFiles.has(p),
    writeUTF8: async (p, s) => { memFiles.set(p, s); },
    makeDirectory: async () => {},
  },
  console, setTimeout, clearTimeout, Math, Date, TextDecoder, TextEncoder, URL, crypto: require('crypto').webcrypto,
};
const A = loadInto(ctx);
A._acpHttpServerFactory = makeNodeServerFactory();

async function post(url, body, headers = {}) {
  const resp = await fetch(url, {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await resp.text();
  return { status: resp.status, text, json: text ? (() => { try { return JSON.parse(text); } catch (e) { return null; } })() : null };
}

(async () => {
  const toolCalls = [];
  const reg = await A.acpRegisterMcpContext({
    tools: [
      { name: 'list_sections', description: 'List sections', parameters: { type: 'object', properties: {}, required: [] } },
      { name: 'render_preview', description: 'Render preview PNG', parameters: { type: 'object', properties: { index: { type: 'integer' } }, required: ['index'] } },
    ],
    execTool: async (name, args) => {
      toolCalls.push({ name, args });
      if (name === 'list_sections') return { output: JSON.stringify([{ index: 0, title: 'Intro' }]) };
      if (name === 'render_preview') return { output: { text: '第 0 页截图', images: ['data:image/png;base64,iVBORw0KGgo='] } };
      return { output: '{}' };
    },
  });

  const auth = { Authorization: 'Bearer ' + reg.token };

  // 1) Security: reject missing/bad Bearer token and evil Origin
  const rNoAuth = await post(reg.url, { jsonrpc: '2.0', id: 1, method: 'ping' });
  ok(rNoAuth.status === 401, 'rejects request without Bearer token (401)');

  const rBadOrigin = await post(reg.url, { jsonrpc: '2.0', id: 1, method: 'ping' }, Object.assign({ Origin: 'https://evil.example' }, auth));
  ok(rBadOrigin.status === 403, 'rejects non-loopback Origin header (403)');

  const rBadCtx = await post(reg.url.replace(/\/mcp\/.+$/, '/mcp/deadbeef'), { jsonrpc: '2.0', id: 1, method: 'ping' }, auth);
  ok(rBadCtx.status === 404, 'rejects unknown MCP context token (404)');

  // 2) MCP protocol lifecycle over HTTP
  const rDisc = await post(reg.url, { jsonrpc: '2.0', id: 1, method: 'server/discover' }, auth);
  ok(rDisc.status === 200 && rDisc.json && rDisc.json.result, 'handles server/discover cleanly');

  const rInit = await post(reg.url, { jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2025-11-25' } }, auth);
  ok(rInit.status === 200 && rInit.json.result.serverInfo.name === 'zotero-ai-reader' && !!rInit.json.result.capabilities.resources && !!rInit.json.result.capabilities.prompts, 'initialize returns serverInfo and tools/resources/prompts capabilities');

  const rNotif = await post(reg.url, { jsonrpc: '2.0', method: 'notifications/initialized', params: {} }, auth);
  ok(rNotif.status === 202, 'notifications/initialized returns 202 Accepted');

  const rList = await post(reg.url, { jsonrpc: '2.0', id: 3, method: 'tools/list' }, auth);
  ok(rList.status === 200 && rList.json.result.tools.length === 2 && rList.json.result.tools[0].name === 'list_sections', 'tools/list returns registered tools with JSON inputSchema');

  // 3) Plain text tool call
  const rCall1 = await post(reg.url, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'list_sections', arguments: {} } }, auth);
  ok(rCall1.status === 200 && rCall1.json.result.content[0].type === 'text' && rCall1.json.result.content[0].text.includes('Intro'), 'tools/call executes text tool and returns MCP text content');

  // 4) Multimodal image tool call (share-agent render_preview!)
  const rCall2 = await post(reg.url, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'render_preview', arguments: { index: 0 } } }, auth);
  const c2 = rCall2.json.result.content;
  ok(c2.length === 2 && c2[0].type === 'text' && c2[1].type === 'image' && c2[1].mimeType === 'image/png' && c2[1].data === 'iVBORw0KGgo=', 'tools/call encodes multimodal {text, images} as MCP text + image content blocks');

  // 5) Reject tool not in context allowlist
  const rDeny = await post(reg.url, { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'highlight', arguments: { id: 1 } } }, auth);
  ok(rDeny.status === 200 && rDeny.json.result.isError === true, 'tools/call rejects tool not granted to this context');

  // 5b) Turn-scoped handler rebinding (prevents Turn 2 tools rendering into Turn 1 bubble) + Resources & Prompts
  const turn1Events = [];
  const turn2Events = [];
  reg.setHandlers({
    onToolStart: (n, _a, cid) => turn1Events.push('start:' + n + ':' + cid),
    onToolEnd: (n, _a, _r, cid) => turn1Events.push('end:' + n + ':' + cid),
    getResources: () => [{ uri: 'zotero://paper/info', name: 'Paper Info', mimeType: 'application/json' }],
    readResource: async (uri) => (uri === 'zotero://paper/info' ? { uri, mimeType: 'application/json', text: '{"title":"Test Paper"}' } : null),
    getPrompts: () => [{ name: 'zotero-peer-review', description: '同行评审' }],
    getPrompt: (name) => (name === 'zotero-peer-review' ? { description: '同行评审', messages: [{ role: 'user', content: { type: 'text', text: '顶会审稿人视角' } }] } : null),
  });
  await post(reg.url, { jsonrpc: '2.0', id: 61, method: 'tools/call', params: { name: 'list_sections', arguments: {} } }, auth);
  // Rebind to Turn 2
  reg.setHandlers({
    execTool: async () => ({ output: JSON.stringify([{ index: 0, title: 'Turn2Section' }]) }),
    onToolStart: (n, _a, cid) => turn2Events.push('start:' + n + ':' + cid),
    onToolEnd: (n, _a, _r, cid) => turn2Events.push('end:' + n + ':' + cid),
  });
  const rT2 = await post(reg.url, { jsonrpc: '2.0', id: 62, method: 'tools/call', params: { name: 'list_sections', arguments: {} } }, auth);
  ok(turn1Events.length === 2 && turn2Events.length === 2 && rT2.json.result.content[0].text.includes('Turn2Section'), 'setHandlers cleanly rebinds Turn 2 execTool & UI callbacks without leaking to Turn 1');
  reg.clearUiHandlers();
  await post(reg.url, { jsonrpc: '2.0', id: 63, method: 'tools/call', params: { name: 'list_sections', arguments: {} } }, auth);
  ok(turn2Events.length === 2, 'clearUiHandlers stops UI callbacks after turn finishes');

  const rResList = await post(reg.url, { jsonrpc: '2.0', id: 64, method: 'resources/list' }, auth);
  const rResRead = await post(reg.url, { jsonrpc: '2.0', id: 65, method: 'resources/read', params: { uri: 'zotero://paper/info' } }, auth);
  ok(rResList.json.result.resources.length === 1 && rResRead.json.result.contents[0].text.includes('Test Paper'), 'resources/list and resources/read serve live Zotero paper resources');

  const rPrList = await post(reg.url, { jsonrpc: '2.0', id: 66, method: 'prompts/list' }, auth);
  const rPrGet = await post(reg.url, { jsonrpc: '2.0', id: 67, method: 'prompts/get', params: { name: 'zotero-peer-review' } }, auth);
  ok(rPrList.json.result.prompts[0].name === 'zotero-peer-review' && rPrGet.json.result.messages[0].content.text.includes('顶会审稿人'), 'prompts/list and prompts/get serve Zotero reading skills');

  // 6) Capability-based MCP server entry builder: HTTP vs stdio fallback
  const httpEntry = await A.acpBuildMcpServerEntry(reg, { mcpCapabilities: { http: true } });
  ok(httpEntry.type === 'http' && httpEntry.url === reg.url && httpEntry.headers[0].name === 'Authorization', 'uses native HTTP MCP entry when mcpCapabilities.http is true');

  A._acpSubprocessImpl = {
    getEnvironment: () => ({ PATH: '/usr/bin' }),
    pathSearch: async (bin) => (bin === 'node' ? '/opt/homebrew/bin/node' : null),
  };
  const stdioEntry = await A.acpBuildMcpServerEntry(reg, { mcpCapabilities: { http: false } });
  ok(!stdioEntry.type && stdioEntry.command === '/opt/homebrew/bin/node' && stdioEntry.args[1] === reg.url && stdioEntry.env[0].name === 'AIREADER_MCP_TOKEN', 'generates stdio-to-HTTP MCP bridge entry when agent lacks HTTP MCP support');
  ok(memFiles.has(stdioEntry.args[0]), 'stdio bridge script written to data directory');

  // 7) Dispose context & shutdown server
  reg.dispose();
  const rGone = await post(reg.url, { jsonrpc: '2.0', id: 7, method: 'ping' }, auth);
  ok(rGone.status === 404, 'disposed context returns 404 immediately');

  A.acpStopMcpServer();
  console.log('\nACP-MCP OK (' + pass + ' assertions)');
})().catch((e) => {
  A.acpStopMcpServer();
  console.error('ACP-MCP TEST FAIL:', e);
  process.exit(1);
});
