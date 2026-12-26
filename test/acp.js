// Unit tests for content/acp-registry.js and content/acp.js:
// registry/discovery, PATH merging, configOptions + legacy models/modes
// normalization, JSON-RPC NDJSON framing, session lifecycle, permission
// policies (trust-first / auto-safe / ask / auto-all), cancel, vision message
// conversion, and net.js ACP dispatch.
const assert = require('assert');
const { loadInto } = require('./_load');

let pass = 0;
function ok(cond, msg) {
  if (!cond) { console.error('FAIL:', msg); process.exit(1); }
  console.log('  ✓', msg);
  pass++;
}

function makeEnv(initPrefs = {}) {
  const prefs = Object.assign({
    backend: 'acp',
    acpAgentId: 'agy',
    acpAgents: '[]',
    acpAgentPrefs: '{}',
    acpPermissionPolicy: 'trust-first',
    acpLightHelpers: true,
    language: '中文',
    apiFormat: 'auto',
    baseURL: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4o-mini',
  }, initPrefs);

  const memFiles = new Map();
  const ctx = {
    Zotero: {
      debug() {},
      isMac: true,
      isWin: false,
      DataDirectory: { dir: '/tmp/zotero-test-data' },
      Prefs: {
        get: (k) => prefs[String(k).replace(/^aireader\./, '')],
        set: (k, v) => { prefs[String(k).replace(/^aireader\./, '')] = v; },
      },
      getMainWindow: () => null,
      Utilities: { Internal: { openPreferences() {} } },
      ItemPaneManager: { registerSection() {}, unregisterSection() {} },
      Reader: { registerEventListener() {}, unregisterEventListener() {} },
      PreferencePanes: { register: async () => 'p', unregister() {} },
    },
    PathUtils: { join: (...a) => a.join('/') },
    IOUtils: {
      exists: async (p) => memFiles.has(p),
      readUTF8: async (p) => memFiles.get(p),
      writeUTF8: async (p, s) => { memFiles.set(p, s); },
      makeDirectory: async () => {},
      remove: async (p) => { memFiles.delete(p); },
    },
    console, setTimeout, clearTimeout, setInterval, clearInterval, Math, Date, TextDecoder, TextEncoder, URL,
  };
  const A = loadInto(ctx);
  return { A, prefs, memFiles };
}

// Create a mock Subprocess implementation where a custom `onIncoming(msg, send, proc)`
// simulates any ACP server over chunked stdout pipes.
function makeMockSubprocess(onIncoming, opts = {}) {
  const spawns = [];
  const impl = {
    getEnvironment: () => ({ PATH: '/usr/bin:/bin', HOME: '/Users/tester', SHELL: '/bin/zsh' }),
    pathSearch: async (cmd) => {
      if (opts.bins && opts.bins[cmd]) return opts.bins[cmd];
      return null;
    },
    call: async (callOpts) => {
      // Login shell PATH probe
      if (callOpts.command === '/bin/zsh' && callOpts.arguments && callOpts.arguments[0] === '-l') {
        let sent = false;
        return {
          stdout: { readString: async () => (sent ? '' : (sent = true, '/Users/tester/.local/bin:/opt/homebrew/bin:/usr/bin:/bin')) },
          stderr: { readString: async () => '' },
          stdin: { write: async () => {}, close() {} },
          wait: async () => ({ exitCode: 0 }),
          kill: async () => ({ exitCode: 0 }),
        };
      }
      const chunks = [];
      let waiter = null;
      let closed = false;
      let exitResolve;
      const exitPromise = new Promise((r) => { exitResolve = r; });
      const pushStdout = (str) => {
        if (closed) return;
        if (waiter) { const w = waiter; waiter = null; w(str); }
        else chunks.push(str);
      };
      const sendObj = (obj) => {
        const line = JSON.stringify(obj) + '\n';
        if (opts.splitChunks) {
          // Split mid-JSON / mid-line to test NDJSON framing
          const mid = Math.floor(line.length / 2);
          pushStdout(line.slice(0, mid));
          pushStdout(line.slice(mid));
        } else {
          pushStdout(line);
        }
      };
      const proc = {
        callOpts,
        killed: false,
        written: [],
        pushStdout,
        sendObj,
        stdin: {
          write: async (s) => {
            proc.written.push(s);
            for (const line of String(s).split('\n')) {
              const t = line.trim();
              if (!t) continue;
              const msg = JSON.parse(t);
              Promise.resolve().then(() => onIncoming(msg, sendObj, proc));
            }
          },
          close() {},
        },
        stdout: {
          readString: async () => {
            if (chunks.length) return chunks.shift();
            if (closed) return '';
            return new Promise((r) => { waiter = r; });
          },
        },
        stderr: {
          readString: async () => '',
        },
        wait: () => exitPromise,
        kill: async () => {
          proc.killed = true;
          closed = true;
          if (waiter) { const w = waiter; waiter = null; w(''); }
          exitResolve({ exitCode: 0 });
          return { exitCode: 0 };
        },
      };
      if (opts.bannerLine) pushStdout(opts.bannerLine + '\n');
      spawns.push(proc);
      return proc;
    },
  };
  return { impl, spawns };
}

(async () => {
  // 1) Registry: presets, custom agents CRUD, arg splitting, discovery (native + npx fallback + override)
  {
    const { A } = makeEnv();
    const { impl } = makeMockSubprocess(() => {}, {
      bins: {
        agy: '/Users/tester/.local/bin/agy',
        claude: '/opt/homebrew/bin/claude',
        codex: '/opt/homebrew/bin/codex',
        npx: '/opt/homebrew/bin/npx',
        gemini: '/opt/homebrew/bin/gemini',
      },
    });
    A._acpSubprocessImpl = impl;

    const disc = await A.acpDiscoverAgents(true);
    const byId = new Map(disc.map((d) => [d.agent.id, d]));
    ok(byId.get('agy').status === 'ready' && byId.get('agy').command === '/Users/tester/.local/bin/agy', 'agy discovered as native ready binary');
    ok(byId.get('claude-code').status === 'adapter-npx' && byId.get('claude-code').arguments.includes('@agentclientprotocol/claude-agent-acp'), 'claude-code discovered via npx adapter fallback');
    ok(byId.get('codex').status === 'adapter-npx' && byId.get('codex').arguments.includes('@agentclientprotocol/codex-acp'), 'codex discovered via npx adapter fallback');
    ok(byId.get('gemini').status === 'ready' && byId.get('gemini').arguments[0] === '--acp', 'gemini discovered as native --acp');
    ok(byId.get('opencode').status === 'missing', 'missing opencode reported cleanly');

    // Light args for agy helper tasks
    const lightLaunch = await A.acpResolveAgentLaunch('agy', { light: true });
    ok(lightLaunch.arguments.includes('--include-default-customizations=false'), 'agy light helper launch uses --include-default-customizations=false');

    // Custom agent add + delete + arg quote splitting
    const added = A._acpAddCustomAgent({ name: 'Goose Local', command: 'goose', args: 'acp --flag "hello world"' });
    ok(added.id === 'goose-local' && added.args.length === 3 && added.args[2] === 'hello world', 'custom ACP agent added with quoted arg parsing');
    ok(A._acpAllAgents().some((a) => a.id === 'goose-local'), 'custom agent appears in _acpAllAgents');
    A._acpDeleteCustomAgent('goose-local');
    ok(!A._acpAllAgents().some((a) => a.id === 'goose-local'), 'custom agent removed cleanly');
  }

  // 2) Config normalization: modern configOptions + legacy models/modes
  {
    const { A } = makeEnv();
    const modern = A._acpNormalizeConfig({
      configOptions: [
        { id: 'model', category: 'model', type: 'select', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini Neon' }, { value: 'gemini-helium', name: 'Gemini Helium' }, { value: 'gpt-5.5', name: '5.5', description: 'Legacy coding model.' }] },
        { id: 'thought_level', category: 'thought_level', type: 'select', currentValue: 'high', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
        { id: 'fast', name: 'Fast mode', category: 'speed', type: 'select', currentValue: 'off', options: [{ value: 'off', name: 'Off' }, { value: 'on', name: 'On' }] },
        { id: 'ultracode', name: 'Ultracode', category: 'model_config', type: 'select', currentValue: 'off', options: [{ value: 'on', name: 'On' }, { value: 'off', name: 'Off' }] },
        { id: 'mode', category: 'mode', type: 'select', currentValue: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'auto', name: 'Auto' }] },
        { id: 'agent', name: 'Agent', category: 'agent', type: 'select', currentValue: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'cloudbase:architect', name: 'cloudbase:architect' }] },
      ],
    });
    ok(modern.modelOption.kind === 'config' && modern.modelOption.currentName === 'Gemini Neon', 'modern configOptions normalizes model');
    ok(modern.modelOption.options[2].isLegacy === true && modern.modelOption.options[0].isLegacy === false, 'flags Legacy models for Orca-style folding');
    ok(modern.thoughtOption.currentValue === 'high' && modern.thoughtOption.options.length === 2, 'modern configOptions normalizes thought_level');
    ok(modern.speedOption && modern.speedOption.togglePair && modern.speedOption.togglePair.on.value === 'on', 'normalizes speed configOption as 2-state toggle switch');
    ok(modern.toggleOptions.length === 1 && modern.toggleOptions[0].configId === 'ultracode', 'normalizes 2-state model_config (Ultracode) into toggleOptions');
    ok(modern.modeOption.currentValue === 'default' && modern.extraOptions.length === 1 && modern.extraOptions[0].configId === 'agent', 'keeps multi-choice agent persona in extraOptions');

    // Antigravity slash-command escaping keeps URLs/paths intact while neutralizing bare /cmd
    const escaped = A._acpEscapeContextCommands('See https://arxiv.org/abs/2501.00001 and /plan mode and /goal');
    ok(escaped.includes('https://arxiv.org/abs/2501.00001') && escaped.includes('/\u200bplan') && escaped.includes('/\u200bgoal'), '_acpEscapeContextCommands neutralizes /commands while preserving URLs');

    // Claude Code MCP tool detection (`mcp__zotero_reader__*` + `_meta.claudeCode.toolName`)
    ok(A._acpIsZoteroToolCall({ name: 'mcp__zotero_reader__list_sections' }), '_acpIsZoteroToolCall detects Claude Code mcp__zotero_reader__* tool names');
    ok(A._acpIsZoteroToolCall({ _meta: { claudeCode: { toolName: 'mcp__zotero_reader__highlight' } } }), '_acpIsZoteroToolCall inspects _meta.claudeCode.toolName');

    const legacy = A._acpNormalizeConfig({
      models: { currentModelId: 'sonnet-4', availableModels: [{ modelId: 'sonnet-4', name: 'Claude Sonnet 4' }, { modelId: 'opus-4', name: 'Claude Opus 4' }] },
      modes: { currentModeId: 'plan', availableModes: [{ id: 'plan', name: 'Plan' }] },
    });
    ok(legacy.modelOption.kind === 'legacy' && legacy.modelOption.currentValue === 'sonnet-4' && legacy.modelOption.options.length === 2, 'legacy models.availableModels normalized cleanly');
    ok(legacy.modeOption.kind === 'legacy' && legacy.modeOption.currentValue === 'plan', 'legacy modes.availableModes normalized cleanly');
  }

  // 3) Full ACP v1 protocol lifecycle: handshake, split-chunk framing, config switch, streaming, thought, usage, permission trust-first, cancel
  {
    const { A, prefs } = makeEnv();
    let setConfigCalls = [];
    let cancelCalls = [];
    let permOutcomes = [];
    let currentModel = 'gemini-4-neon';
    let currentThought = 'high';
    const mkCfg = () => [
      { id: 'model', category: 'model', type: 'select', currentValue: currentModel, options: [{ value: 'gemini-4-neon', name: 'Gemini Neon' }, { value: 'gemini-helium', name: 'Gemini Helium' }] },
      { id: 'thought_level', category: 'thought_level', type: 'select', currentValue: currentThought, options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
    ];
    let sidSeq = 1;
    let slowPromptResolve = null;

    const { impl, spawns } = makeMockSubprocess((msg, send) => {
      if (msg.method === 'initialize') {
        send({
          jsonrpc: '2.0', id: msg.id,
          result: {
            protocolVersion: 1,
            agentInfo: { name: 'Antigravity ACP Server', version: '1.6.4' },
            agentCapabilities: {
              loadSession: true,
              promptCapabilities: { image: true },
              mcpCapabilities: { http: true },
              sessionCapabilities: { close: {}, load: {}, resume: {} },
              _meta: { antigravity: { systemPrompt: { append: true }, turnUsage: true } },
            },
            authMethods: [{ id: 'oauth-personal', name: 'Google' }],
          },
        });
      } else if (msg.method === 'session/new') {
        send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-' + (sidSeq++), configOptions: mkCfg() } });
      } else if (msg.method === 'session/set_config_option') {
        setConfigCalls.push(msg.params);
        if (msg.params.configId === 'model') currentModel = msg.params.value;
        if (msg.params.configId === 'thought_level') currentThought = msg.params.value;
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'config_option_update', configOptions: mkCfg() } } });
        send({ jsonrpc: '2.0', id: msg.id, result: { configOptions: mkCfg() } });
      } else if (msg.method === 'session/prompt') {
        const txt = (msg.params.prompt || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
        const hasImg = (msg.params.prompt || []).some((b) => b.type === 'image');
        if (txt.includes('CANCEL_ME')) {
          slowPromptResolve = () => send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'cancelled' } });
          return;
        }
        if (txt.includes('ASK_PERM')) {
          // First request Zotero MCP tool permission (must auto-approve silently)
          send({
            jsonrpc: '2.0', id: 901, method: 'session/request_permission',
            params: {
              sessionId: msg.params.sessionId,
              toolCall: { name: 'call_mcp_tool', rawInput: { ServerName: 'zotero_reader', ToolName: 'read_section' }, kind: 'read' },
              options: [{ optionId: 'allow_once', kind: 'allow_once' }, { optionId: 'reject_once', kind: 'reject_once' }],
            },
          });
          // Then request external bash tool permission (triggers trust-first once)
          setTimeout(() => {
            send({
              jsonrpc: '2.0', id: 902, method: 'session/request_permission',
              params: {
                sessionId: msg.params.sessionId,
                toolCall: { name: 'run_command', title: 'Run shell', kind: 'execute' },
                options: [{ optionId: 'allow_always', kind: 'allow_always' }, { optionId: 'allow_once', kind: 'allow_once' }, { optionId: 'reject_once', kind: 'reject_once' }],
              },
            });
          }, 20);
          setTimeout(() => {
            send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'PERM_DONE' } } } });
            send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
          }, 80);
          return;
        }
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '思考中…' } } } });
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: hasImg ? 'IMG_OK' : '你好世界' } } } });
        send({
          jsonrpc: '2.0', method: 'session/update',
          params: {
            sessionId: msg.params.sessionId,
            update: { sessionUpdate: 'usage_update', used: 5000, size: 100000, _meta: { antigravity: { turnUsage: { inputTokens: 1200, outputTokens: 42, cachedReadTokens: 800, thoughtTokens: 15 } } } },
          },
        });
        send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
      } else if (msg.method === 'session/cancel') {
        cancelCalls.push(msg.params);
        if (slowPromptResolve) { const f = slowPromptResolve; slowPromptResolve = null; f(); }
      } else if (msg.method === 'session/close') {
        send({ jsonrpc: '2.0', id: msg.id, result: {} });
      } else if ('id' in msg && !('method' in msg)) {
        // Response from client to server->client request (session/request_permission)
        permOutcomes.push({ id: msg.id, result: msg.result });
      }
    }, { bins: { agy: '/Users/tester/.local/bin/agy' }, splitChunks: true, bannerLine: 'non-json startup banner ignored' });
    A._acpSubprocessImpl = impl;

    // Probe agent & live config switch
    const meta = await A.acpProbeAgent('agy');
    ok(meta.agentInfo.name === 'Antigravity ACP Server' && meta.config.modelOption.options.length === 2, 'acpProbeAgent discovers live agentInfo and configOptions across split NDJSON chunks');
    const updatedCfg = await A.acpSelectConfig('agy', meta.config.modelOption, 'gemini-helium');
    ok(updatedCfg.modelOption.currentValue === 'gemini-helium' && A._acpAgentPref('agy').model === 'gemini-helium', 'acpSelectConfig applies live and persists per-agent model pref');
    await A.acpSelectConfig('agy', updatedCfg.thoughtOption, 'low');
    ok(A._acpDisplaySummary('agy', A._acpMetaCache.get('agy').config).fullLabel === 'agy · Gemini Helium (Low)', 'pill display summary formats human-readable agent · model (thought)');

    // Streaming + thought + usage via callLLMStream (routes through light worker!)
    let streamed = '';
    const turnMeta = {};
    const out = await A.callLLMStream([{ role: 'user', content: 'hi' }], (d) => { streamed += d; }, () => false, turnMeta);
    ok(out === '你好世界' && streamed === '你好世界', 'callLLMStream routes through ACP and streams UTF-8 text');
    ok(turnMeta.inTok === 1200 && turnMeta.outTok === 42 && turnMeta.cacheRead === 800 && turnMeta.thoughtTok === 15 && turnMeta.ctxUsed === 5000, 'ACP usage_update populates meta tokens, cache, thought, and window usage');
    ok(spawns.some((s) => s.callOpts.arguments.includes('--include-default-customizations=false')), 'helper callLLMStream uses lightweight agy worker');

    // Vision message conversion through callLLM
    const visionMsgs = A.buildVisionMessages('chat', '中文', 'describe', 'data:image/png;base64,AAAA');
    const visOut = await A.callLLM(visionMsgs);
    ok(visOut === 'IMG_OK', 'vision messages convert data URI to ACP image ContentBlock');

    // Permission policy: Zotero tool auto-approves silently; first external tool prompts with isFirstTrust; after trust, second call auto-approves
    let uiPrompts = [];
    const conn = await A.acpGetConnection('agy', { light: false });
    const ps = await A.acpEnsurePaperSession('PAPER1', { attachment: { libraryID: 1, key: 'PAPER1' } });
    await A.acpPromptSession(conn, ps.sessionId, [{ type: 'text', text: 'ASK_PERM' }], {
      onPermission: async (params, info) => {
        uiPrompts.push({ tool: params.toolCall.name, isFirstTrust: info.isFirstTrust });
        return { allow: true, always: true, trustAgent: true };
      },
    });
    ok(uiPrompts.length === 1 && uiPrompts[0].tool === 'run_command' && uiPrompts[0].isFirstTrust === true, 'Zotero tool auto-approved silently; first external tool prompted with isFirstTrust');
    ok(A._acpIsAgentTrusted('agy') === true, 'approving first-trust card persists trusted flag for agent');

    // Second external tool call now auto-approves silently without UI prompt!
    uiPrompts = [];
    await A.acpPromptSession(conn, ps.sessionId, [{ type: 'text', text: 'ASK_PERM' }], {
      onPermission: async () => { uiPrompts.push('unexpected'); return { allow: false }; },
    });
    ok(uiPrompts.length === 0, 'trusted agent auto-approves subsequent external tool calls silently');

    // Instant cancel via shouldStop -> session/cancel
    let stopFlag = false;
    setTimeout(() => { stopFlag = true; }, 40);
    const cRes = await A.acpPromptSession(conn, ps.sessionId, [{ type: 'text', text: 'CANCEL_ME' }], { shouldStop: () => stopFlag });
    ok(cancelCalls.length === 1 && cRes.stopReason === 'cancelled', 'Stop button sends session/cancel and resolves promptly');

    // Vision availability reads ACP promptCapabilities.image directly
    const canSee = await A._visionAvailable();
    ok(canSee === true, '_visionAvailable reads ACP agentCapabilities.promptCapabilities.image');

    // Clean shutdown kills all spawned subprocesses
    await A.acpShutdown();
    ok(spawns.every((s) => s.killed), 'acpShutdown kills all active ACP subprocesses');
  }

  // 4) Codex & Claude Code specifics: agentInfo.title, auth/status_update, _meta.ephemeral, session_info_update status, usage cost
  {
    const { A } = makeEnv({ acpAgentId: 'codex' });
    let sawEphemeral = false;
    let statusMsgs = [];
    const { impl } = makeMockSubprocess((msg, send) => {
      if (msg.method === 'initialize') {
        send({
          jsonrpc: '2.0', id: msg.id,
          result: {
            protocolVersion: 1,
            agentInfo: { name: '@agentclientprotocol/codex-acp', title: 'Codex', version: '2.18.0' },
            agentCapabilities: {
              loadSession: true,
              promptCapabilities: { image: true },
              mcpCapabilities: { http: true },
              sessionCapabilities: { close: {}, _meta: { ephemeral: {} } },
            },
          },
        });
        send({ jsonrpc: '2.0', method: 'auth/status_update', params: { state: 'authenticated', accounts: [{ label: 'Custom gateway', active: true, description: 'corp-gw' }] } });
      } else if (msg.method === 'session/new') {
        if (msg.params && msg.params._meta && msg.params._meta.ephemeral === true) sawEphemeral = true;
        send({
          jsonrpc: '2.0', id: msg.id,
          result: {
            sessionId: 'codex-1',
            configOptions: [
              { id: 'model', category: 'model', type: 'select', currentValue: 'gpt-6.3-astra', options: [{ value: 'gpt-6.3-astra', name: '6.3 Astra' }, { value: 'gpt-5.5', name: '5.5', description: 'Legacy coding model.' }] },
              { id: 'reasoning_effort', category: 'thought_level', type: 'select', currentValue: 'high', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }, { value: 'max', name: 'Max' }] },
              { id: 'fast-mode', name: 'Speed', category: 'speed', type: 'select', currentValue: 'off', options: [{ value: 'off', name: 'Standard' }, { value: 'fast', name: 'Fast' }] },
              { id: 'mode', category: 'mode', type: 'select', currentValue: 'agent', options: [{ value: 'read-only', name: 'Read-only' }, { value: 'agent', name: 'Auto review' }] },
            ],
          },
        });
      } else if (msg.method === 'session/prompt') {
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'session_info_update', _meta: { codex: { error: { message: 'Reconnecting... 1/10' } } } } } });
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'CODEX_OK' } } } });
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'usage_update', used: 1000, size: 200000, cost: { amount: 0.012, currency: 'USD' } } } });
        send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn', usage: { inputTokens: 800, outputTokens: 20 } } });
      } else if (msg.method === 'session/close') {
        send({ jsonrpc: '2.0', id: msg.id, result: {} });
      }
    }, { bins: { codex: '/opt/homebrew/bin/codex', npx: '/opt/homebrew/bin/npx' } });
    A._acpSubprocessImpl = impl;

    const meta = await A.acpProbeAgent('codex');
    ok(meta.agentInfo.title === 'Codex', 'uses agentInfo.title (Codex) instead of raw npm package name');
    ok(meta.authStatus && meta.authStatus.label.includes('corp-gw'), 'captures live auth/status_update account label');
    ok(meta.config.speedOption && meta.config.speedOption.configId === 'fast-mode' && meta.config.speedOption.togglePair.on.value === 'fast', 'normalizes Codex fast-mode speed switch');

    const turnMeta = {};
    const res = await A.acpRunOneShot([{ role: 'user', content: 'ping' }], {
      meta: turnMeta,
      onStatus: (s) => statusMsgs.push(s),
    });
    ok(sawEphemeral === true, 'passes _meta.ephemeral=true on Codex one-shot sessions');
    ok(res.text === 'CODEX_OK' && statusMsgs[0] === 'Reconnecting... 1/10', 'surfaces Codex session_info_update retry status live');
    ok(turnMeta.costUsd === 0.012 && turnMeta.inTok === 800 && turnMeta.outTok === 20, 'captures usage_update costUsd alongside token usage');
    await A.acpShutdown();
  }

  // 5) Proxy support: URL parser, NO_PROXY loopback protection, scutil/shell/Zotero auto-detect, manual/direct modes, Gecko channel filter scoping, and MCP stdio bridge bypass
  {
    const { A, prefs } = makeEnv({ proxyMode: 'auto', proxyURL: '', noProxy: '' });

    // URL parsing & validation
    const pBare = A._acpParseProxyURL('127.0.0.1:7890');
    ok(pBare.ok && pBare.url === 'http://127.0.0.1:7890' && pBare.geckoType === 'http' && pBare.port === 7890, 'bare host:port defaults to http:// proxy');
    const pSocks = A._acpParseProxyURL('socks5://u:p%40ss@127.0.0.1:1080');
    ok(pSocks.ok && pSocks.geckoType === 'socks' && pSocks.proxyDNS === true && pSocks.username === 'u' && pSocks.password === 'p@ss' && !pSocks.displayUrl.includes('p@ss'), 'parses socks5 auth proxy and masks password in displayUrl');
    ok(!A._acpParseProxyURL('javascript:alert(1)').ok && !A._acpParseProxyURL('http://127.0.0.1:99999').ok && !A._acpParseProxyURL('').ok, 'rejects invalid proxy schemes, ports, and empty URLs');

    // NO_PROXY merging & matching (loopback ALWAYS enforced)
    const mergedNp = A._acpMergeNoProxy('', '*.corp.internal, corp.example.com');
    ok(mergedNp.includes('127.0.0.1') && mergedNp.includes('localhost') && mergedNp.includes('::1') && mergedNp.includes('*.corp.internal'), '_acpMergeNoProxy always keeps loopback entries alongside user entries');
    ok(A._acpHostMatchesNoProxy('127.0.0.1', '') && A._acpHostMatchesNoProxy('localhost', '') && A._acpHostMatchesNoProxy('::1', ''), 'loopback hosts always match noProxy even when user clears noProxy');
    ok(A._acpHostMatchesNoProxy('gateway.corp.example.com', '*.corp.internal,corp.example.com') && !A._acpHostMatchesNoProxy('evilcorp.example.com', 'corp.example.com'), '_acpHostMatchesNoProxy matches domain suffixes without false positives');

    // macOS scutil --proxy parser (explicit proxies + PAC-only)
    const scClash = A._acpParseScutilProxy(
      '<dictionary> {\n  ExceptionsList : <array> {\n    0 : *.local\n    1 : 169.254/16\n  }\n  HTTPEnable : 1\n  HTTPPort : 7890\n  HTTPProxy : 127.0.0.1\n  HTTPSEnable : 1\n  HTTPSPort : 7890\n  HTTPSProxy : 127.0.0.1\n  SOCKSEnable : 1\n  SOCKSPort : 7891\n  SOCKSProxy : 127.0.0.1\n}\n'
    );
    ok(scClash && scClash.source === 'macos' && scClash.httpProxy === 'http://127.0.0.1:7890' && scClash.allProxy === 'socks5://127.0.0.1:7891' && scClash.noProxy.includes('*.local'), 'parses macOS scutil HTTP/HTTPS/SOCKS proxy + ExceptionsList');
    const scPac = A._acpParseScutilProxy('<dictionary> {\n  HTTPEnable : 0\n  ProxyAutoConfigEnable : 1\n  ProxyAutoConfigURLString : https://pac.example.com/proxy.pac\n}\n');
    ok(scPac && scPac.source === 'macos-pac' && scPac.pacUrl === 'https://pac.example.com/proxy.pac', 'detects macOS PAC-only config cleanly');

    // Shell proxy capture + manual + direct + per-agent envOverride loopback protection
    const mockSp = {
      getEnvironment: () => ({ PATH: '/usr/bin:/bin', HOME: '/Users/tester', SHELL: '/bin/zsh', HTTPS_PROXY: 'http://env-proxy:3128' }),
      pathSearch: async (cmd) => (cmd === 'agy' ? '/Users/tester/.local/bin/agy' : (cmd === 'node' ? '/opt/homebrew/bin/node' : null)),
      call: async (callOpts) => {
        if (callOpts.command === '/bin/zsh') {
          let sent = false;
          const out = '__PATH__=/Users/tester/.local/bin:/opt/homebrew/bin:/usr/bin\n__HTTP_PROXY__=http://127.0.0.1:7890\n__HTTPS_PROXY__=http://127.0.0.1:7890\n__ALL_PROXY__=socks5://127.0.0.1:7890\n__NO_PROXY__=corp.local\n';
          return { stdout: { readString: async () => (sent ? '' : (sent = true, out)) }, wait: async () => ({ exitCode: 0 }), kill: async () => {} };
        }
        return { stdout: { readString: async () => '' }, wait: async () => ({ exitCode: 0 }), kill: async () => {} };
      },
    };
    A._acpSubprocessImpl = mockSp;

    // Auto mode inherits shell proxy + enforces loopback NO_PROXY
    prefs.proxyMode = 'auto';
    const launchAuto = await A.acpResolveAgentLaunch('agy', { forceEnv: true });
    ok(launchAuto.env.HTTP_PROXY === 'http://127.0.0.1:7890' && launchAuto.env.https_proxy === 'http://127.0.0.1:7890' && launchAuto.env.ALL_PROXY === 'socks5://127.0.0.1:7890' && launchAuto.env.NO_PROXY.includes('127.0.0.1') && launchAuto.env.no_proxy.includes('localhost'), 'auto mode injects shell proxy and enforces loopback NO_PROXY');

    // Manual mode overrides shell proxy AND survives per-agent NO_PROXY="" override
    prefs.proxyMode = 'manual';
    prefs.proxyURL = 'socks5://127.0.0.1:1080';
    prefs.noProxy = 'gw.internal';
    A._acpSetAgentPref('agy', { env: { NO_PROXY: '', CUSTOM_VAR: '1' } });
    const launchManual = await A.acpResolveAgentLaunch('agy', { forceEnv: false });
    ok(launchManual.env.HTTPS_PROXY === 'socks5://127.0.0.1:1080' && launchManual.env.ALL_PROXY === 'socks5://127.0.0.1:1080' && launchManual.env.CUSTOM_VAR === '1' && launchManual.env.NO_PROXY.includes('127.0.0.1') && launchManual.env.NO_PROXY.includes('gw.internal'), 'manual mode sets proxy vars and protects loopback NO_PROXY even when agent overrides NO_PROXY=""');

    // Direct mode strips inherited proxy env vars completely
    prefs.proxyMode = 'direct';
    const launchDirect = await A.acpResolveAgentLaunch('agy', { forceEnv: false });
    ok(!launchDirect.env.HTTP_PROXY && !launchDirect.env.HTTPS_PROXY && !launchDirect.env.http_proxy && !launchDirect.env.ALL_PROXY && launchDirect.env.NO_PROXY.includes('127.0.0.1'), 'direct mode strips all inherited proxy env vars');

    // Gecko nsIProtocolProxyService scoped channel filter
    const ppsCalls = [];
    let registeredFilter = null;
    A._acpPpsImpl = {
      registerChannelFilter: (f) => { registeredFilter = f; },
      unregisterChannelFilter: () => { registeredFilter = null; },
      newProxyInfo: (type, host, port, auth, iso, flags) => ({ kind: 'info', type, host, port, auth, flags }),
      newProxyInfoWithAuth: (type, host, port, u, p, auth, iso, flags) => ({ kind: 'auth', type, host, port, u, p, flags }),
    };
    const evalChannel = (urlStr) => {
      const u = new URL(urlStr);
      let res = 'UNSET';
      const defaultInfo = { kind: 'default' };
      registeredFilter.applyFilter(
        { URI: { spec: urlStr, host: u.hostname }, originalURI: { spec: urlStr, host: u.hostname } },
        defaultInfo,
        { onProxyFilterResult: (v) => { res = v; } }
      );
      return res;
    };

    prefs.proxyMode = 'manual';
    prefs.proxyURL = 'http://alice:sec@proxy.corp:8080';
    prefs.noProxy = 'gateway.corp.example.com';
    await A._withProxyScope('https://api.openai.com/v1/responses', async () => {
      const apiRes = evalChannel('https://api.openai.com/v1/responses');
      const otherRes = evalChannel('https://api.zotero.org/users/1/items');
      ok(apiRes && apiRes.kind === 'info' && apiRes.type === 'http' && apiRes.host === 'proxy.corp' && apiRes.port === 8080 && /^Basic /.test(apiRes.auth), 'Gecko channel filter proxies in-flight AI Reader HTTP URL with Basic auth');
      ok(otherRes && otherRes.kind === 'default', 'Gecko channel filter leaves unrelated Zotero traffic untouched');
    });
    ok(A._proxyInflightUrls.size === 0 && evalChannel('https://api.openai.com/v1/responses').kind === 'default', 'after _withProxyScope completes, channel filter passes everything through');

    // SOCKS5 + noProxy bypass + direct mode
    prefs.proxyURL = 'socks5://u:p@127.0.0.1:7890';
    await A._withProxyScope('https://api.anthropic.com/v1/messages', async () => {
      const r = evalChannel('https://api.anthropic.com/v1/messages');
      ok(r && r.kind === 'auth' && r.type === 'socks' && r.host === '127.0.0.1' && r.port === 7890 && r.u === 'u' && r.p === 'p' && r.flags === 1, 'Gecko channel filter builds SOCKS5 proxy with remote DNS (TRANSPARENT_PROXY_RESOLVES_HOST)');
    });
    await A._withProxyScope('http://gateway.corp.example.com/v1/messages', async () => {
      ok(evalChannel('http://gateway.corp.example.com/v1/messages') === null, 'Gecko channel filter returns DIRECT (null) for noProxy-matched host');
    });
    prefs.proxyMode = 'direct';
    await A._withProxyScope('https://api.openai.com/v1/responses', async () => {
      ok(evalChannel('https://api.openai.com/v1/responses') === null, 'Gecko channel filter returns DIRECT (null) in direct mode');
    });
    A._unregisterProxyFilter();
    ok(registeredFilter === null, '_unregisterProxyFilter cleanly removes channel filter');

    // Stdio MCP fallback bridge explicitly strips proxy env vars & sets loopback NO_PROXY
    const stdioEntry = await A.acpBuildMcpServerEntry({ url: 'http://127.0.0.1:12345/mcp/abc', token: 'tok' }, { mcpCapabilities: { http: false } }, launchManual.env);
    const envMap = new Map((stdioEntry.env || []).map((e) => [e.name, e.value]));
    ok(envMap.get('HTTP_PROXY') === '' && envMap.get('HTTPS_PROXY') === '' && (envMap.get('NO_PROXY') || '').includes('127.0.0.1'), 'stdio MCP bridge explicitly bypasses proxy for 127.0.0.1 loopback');
  }

  // 6) Zotero Harness + Skills materialization, multi-turn MCP rebinding, zero-duplication turn delta, and multimodal view_figure
  {
    const { A, memFiles } = makeEnv();
    // Workspace materializes AGENTS.md / CLAUDE.md / GEMINI.md + all 8 reading skills + 3 workflow skills
    const wsDir = await A._acpWorkspaceDir();
    ok(memFiles.has(wsDir + '/AGENTS.md') && memFiles.has(wsDir + '/CLAUDE.md') && memFiles.has(wsDir + '/GEMINI.md'), 'ACP workspace materializes AGENTS.md, CLAUDE.md, and GEMINI.md harness');
    ok(memFiles.has(wsDir + '/.agents/skills/zotero-peer-review/SKILL.md') && memFiles.has(wsDir + '/.claude/skills/zotero-peer-review/SKILL.md'), 'ACP workspace materializes Zotero reading skills into .agents/skills and .claude/skills');
    ok(memFiles.has(wsDir + '/.agents/skills/zotero-share-deck/SKILL.md') && memFiles.has(wsDir + '/.agents/skills/zotero-share-article/SKILL.md') && memFiles.has(wsDir + '/.agents/skills/zotero-annotate/SKILL.md'), 'ACP workspace materializes share-deck, share-article, and annotate workflow skills');

    // Zero-duplication turn paper delta
    const shortBlocks = [
      { id: 1, type: 'heading', text: 'Introduction', pageLabel: '1' },
      { id: 2, type: 'text', text: 'Multimodal alignment improves VLM safety.', pageLabel: '1' },
      { id: 3, type: 'text', text: 'BDHS synthetic data boosts accuracy by 12%.', pageLabel: '2' },
    ];
    const fakeState = { blocks: shortBlocks, attachment: { key: 'P1', attachmentContentType: 'application/pdf', getAnnotations: () => [] }, item: { isAttachment: () => false, getField: (f) => (f === 'title' ? 'Alignment Paper' : ''), getCreators: () => [] } };
    const ps = { sentBlockIds: new Set(), fullPaperSent: false };
    ok(A._acpBuildTurnPaperDelta(fakeState, ps, 'nihao', {}) === '', 'smalltalk greeting ("nihao") sends 0 redundant paper chars');
    const t1Delta = A._acpBuildTurnPaperDelta(fakeState, ps, '总结全文', { broad: true });
    ok(t1Delta.includes('[B2 p1]') && ps.fullPaperSent === true, 'short paper sent once on first substantive turn');
    ok(A._acpBuildTurnPaperDelta(fakeState, ps, 'BDHS 数据怎么做？', {}) === '', 'short paper is never re-sent on Turn 2+');

    // Long paper: read_section block IDs are excluded from later turn deltas
    const longBlocks = Array.from({ length: 120 }, (_, i) => ({ id: i, type: 'text', pageLabel: String(Math.floor(i / 10) + 1), text: 'Section content block ' + i + ' ' + 'x'.repeat(600) }));
    const psLong = { sentBlockIds: new Set([0, 1, 2]), fullPaperSent: false };
    const longDelta = A._acpBuildTurnPaperDelta({ blocks: longBlocks }, psLong, '总结全文', { broad: true });
    ok(!longDelta.includes('[B0 p1]') && !longDelta.includes('[B1 p1]') && longDelta.includes('[B3 p1]'), 'long-paper turn delta skips blocks already sent or read via read_section');

    // Multimodal view_figure returns native ImageContent without calling callLLM
    let llmCalled = false;
    A.callLLM = async () => { llmCalled = true; return 'should not run'; };
    A.renderRegionDataURI = async () => 'data:image/png;base64,iVBORw0KGgo=';
    const figBlock = { id: 10, type: 'image', pageLabel: '3', text: 'Fig 1: Overview', position: { pageIndex: 2, rects: [[0, 0, 100, 100]] } };
    const vfRes = await A._execTool(fakeState, { sections: [], byId: new Map([[10, figBlock]]), multimodalFigure: true }, { name: 'view_figure', args: { id: 10 } });
    ok(!llmCalled && vfRes.output && Array.isArray(vfRes.output.images) && vfRes.output.images[0].startsWith('data:image/png'), 'multimodal ACP view_figure returns raw PNG via MCP without redundant callLLM sub-call');

    // get_paper_info + get_user_annotations tools + internal media_0.png filter + harness header fields
    const piRes = await A._execTool(fakeState, { sections: [], byId: new Map() }, { name: 'get_paper_info', args: {} });
    ok(JSON.parse(piRes.output).title === 'Alignment Paper' && A._ACP_ZOTERO_TOOLS.has('get_paper_info') && A._ACP_ZOTERO_TOOLS.has('get_user_annotations'), 'get_paper_info and get_user_annotations work and auto-approve as Zotero MCP tools');
    ok(A._acpIsZoteroToolCall({ name: 'read_file', title: 'File ../../../.gemini/antigravity-cli/brain/abc/.system_generated/steps/34/media_0.png' }), 'filters internal agy .system_generated/steps media reads from user tool timeline');
    const extMap = new Map();
    let extRendered = 0;
    A._acpRenderExternalTool({}, {}, extMap, { toolCallId: 'z1', name: 'mcp__zotero_reader__list_sections', status: 'in_progress' }, () => { extRendered++; });
    A._acpRenderExternalTool({}, {}, extMap, { toolCallId: 'z1', status: 'completed' }, () => { extRendered++; });
    ok(extRendered === 0, '_acpRenderExternalTool suppresses follow-up status-only tool_call_update for ignored Zotero tools');

    // Multi-turn acpEnsurePaperSession rebinds mcpReg handlers to Turn 2
    let turn1Hits = 0, turn2Hits = 0;
    const fakeConn = { alive: true, cwd: wsDir, agentCapabilities: { mcpCapabilities: { http: true } }, request: async (m) => (m === 'session/new' ? { sessionId: 's-multi', configOptions: [] } : {}), notify() {}, close: async () => {} };
    A.acpGetConnection = async () => fakeConn;
    A._acpHttpServerFactory = async (handler) => ({ port: 59999, close() {}, handler });
    const ps1 = await A.acpEnsurePaperSession('PAPER_MT', {
      mcpSpec: { tools: [{ name: 'list_sections', description: '', parameters: {} }], execTool: async () => ({ output: 't1' }), onToolEnd: () => { turn1Hits++; } },
    });
    const ps2 = await A.acpEnsurePaperSession('PAPER_MT', {
      mcpSpec: { tools: [{ name: 'list_sections', description: '', parameters: {} }], execTool: async () => ({ output: 't2' }), onToolEnd: () => { turn2Hits++; } },
    });
    ok(ps1 === ps2, 'Turn 2 reuses persistent paper session');
    const rpcRes = await A._mcpHandleRpc(A._mcpContexts.get(ps2.mcpReg.ctxToken), { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_sections', arguments: {} } });
    ok(turn1Hits === 0 && turn2Hits === 1 && rpcRes.result.content[0].text === 't2', 'Turn 2 MCP tool call executes and renders strictly on Turn 2 handlers (never Turn 1)');
    A.acpStopMcpServer();
  }

  console.log('\nACP OK (' + pass + ' assertions)');
})().catch((e) => { console.error('ACP TEST FAIL:', e); process.exit(1); });
