// Comprehensive regression tests for P0 + P1 + Carbon review fixes.
const fs = require('fs'), vm = require('vm'), path = require('path');
const { loadInto, repoRoot } = require('./_load');

let fails = 0;
function ok(c, m) { if (!c) { fails++; console.error('  ✗ ' + m); } else console.log('  ✓ ' + m); }

// Minimal real element tree so _sanitizeTree is exercised against actual CSS
// tag selector matching (no mock stub that unconditionally matches).
function mkElem(tag, attrs = {}, children = [], text = '') {
  const el = {
    tagName: tag.toUpperCase(),
    attributes: Object.entries(attrs).map(([name, value]) => ({ name, value })),
    children: [],
    parentNode: null,
    textContent: text,
    removeAttribute(n) { const i = this.attributes.findIndex((a) => a.name.toLowerCase() === n.toLowerCase()); if (i >= 0) this.attributes.splice(i, 1); },
    getAttribute(n) { const a = this.attributes.find((x) => x.name.toLowerCase() === n.toLowerCase()); return a ? a.value : null; },
    remove() { if (this.parentNode) { const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); this.parentNode = null; } },
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
    querySelectorAll(sel) {
      const wantAll = sel.trim() === '*';
      const tags = wantAll ? null : new Set(sel.split(',').map((s) => s.trim().toLowerCase()));
      const out = [];
      const walk = (node) => {
        for (const ch of node.children) {
          if (wantAll || tags.has(ch.tagName.toLowerCase())) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    },
  };
  for (const c of children) el.appendChild(c);
  return el;
}

(async () => {
  const prefs = {
    language: '中文', model: 'gpt-5', baseURL: 'https://api.example.com/v1',
    apiFormat: 'auto', apiKey: 'sk-test-fake-key-1', maxChars: '600', maxTokens: '0',
    serperKey: '', shareVisualReview: true,
  };
  const ctx = {
    Zotero: {
      debug() {}, isMac: true,
      Prefs: { get: (k) => prefs[String(k).replace(/^aireader\./, '')], set() {} },
      getMainWindow: () => null,
      Items: {
        getAsync: async () => ({
          attachmentText: Promise.resolve('Introduction\n\nFirst paragraph.\n\n3 Experiments\n\nSecond paragraph.'),
        }),
      },
      ItemPaneManager: { registerSection() {}, unregisterSection() {} },
      Reader: { registerEventListener() {}, unregisterEventListener() {} },
      PreferencePanes: { register: async () => 'p', unregister() {} },
    },
    PathUtils: { join: (...a) => a.join('/'), parent: (p) => p.split('/').slice(0, -1).join('/') },
    IOUtils: {
      exists: async (p) => p.endsWith('snap.html'),
      readUTF8: async () => '<html><head><title>T</title></head><body><p>Introduction</p><p>Line1<br/>Line2 &#x4e2d;</p></body></html>',
    },
    console, setTimeout, clearTimeout, setInterval, clearInterval, Math, Date, TextDecoder, TextEncoder,
    ReadableStream, AbortController, URL, btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
  };
  const A = loadInto(ctx);

  // 1) TF-IDF retrieval: high-scoring tail blocks + sparse (1-4 hit) niche term in middle of long paper
  {
    const blocks = [{ id: 0, type: 'heading', text: 'Intro', pageLabel: '1' }];
    for (let i = 1; i <= 15; i++) {
      blocks.push({ id: i, type: 'paragraph', text: 'The paper is about general filler words in the beginning ' + 'x'.repeat(50), pageLabel: String(i) });
    }
    blocks.push({ id: 16, type: 'heading', text: '5 Ablation', pageLabel: '9' });
    for (let i = 17; i <= 22; i++) {
      blocks.push({ id: i, type: 'paragraph', text: 'FlashAttention tiling SRAM kernel speedup ' + i, pageLabel: '9' });
    }
    const out = A.buildRetrievedContext(blocks, 'the FlashAttention tiling SRAM speedup');
    ok(out.includes('FlashAttention tiling SRAM kernel speedup 17'), 'TF-IDF keeps high-scoring tail blocks under tight maxChars');
    ok(!out.includes('general filler words'), 'TF-IDF filters stopwords and skips unrelated early filler');
    ok(out.indexOf('[B17') < out.indexOf('[B22'), 'TF-IDF preserves document order');

    // Sparse hit (only 2 hits in the middle of a long paper): must keep both hits instead of dropping them
    const longDoc = [];
    for (let i = 0; i < 30; i++) {
      longDoc.push({ id: i, type: 'paragraph', text: (i === 15 || i === 16) ? 'UniqueNeedleHyperparam lambda=0.042' : ('Filler paragraph number ' + i + ' ' + 'y'.repeat(40)), pageLabel: String(i + 1) });
    }
    const sparse = A.buildRetrievedContext(longDoc, 'UniqueNeedleHyperparam');
    ok(sparse.includes('[B15') && sparse.includes('[B16'), 'TF-IDF preserves 1–4 sparse niche hits in the middle of a long paper');
    ok(sparse.includes('[B0'), 'TF-IDF supplements sparse hits with head overview context');
    // Single-digit numbers are preserved in tokenize ("Figure 3" / "Table 2")
    ok(A.tokenize('Figure 3 and Table 2').includes('3') && A.tokenize('Figure 3 and Table 2').includes('2'), 'tokenize preserves single-digit figure/table numbers');
    // Negative maxChars falls back safely instead of returning empty
    prefs.maxChars = '-1';
    ok(A.buildRetrievedContext(longDoc, 'UniqueNeedleHyperparam').includes('[B15'), 'negative maxChars falls back to default budget');
    prefs.maxChars = '600';
  }

  // 2) _extractHtmlBlocks raw-HTML fallback + extractBlocksFallback headings
  {
    const htmlBlocks = await A._extractHtmlBlocks({
      getFilePath: () => '/tmp/snap.html',
      attachmentText: Promise.resolve(''),
    });
    ok(Array.isArray(htmlBlocks) && htmlBlocks.length >= 2, '_extractHtmlBlocks raw fallback produces blocks without throwing');
    ok(htmlBlocks[0].type === 'heading' && htmlBlocks[0].text === 'Introduction', '_extractHtmlBlocks detects heading');
    ok(htmlBlocks.some((b) => b.text.includes('Line2 中')), '_extractHtmlBlocks decodes hex entity & splits on <br/>');

    const fb = await A.extractBlocksFallback(1);
    ok(fb && fb.some((b) => b.type === 'heading' && b.text === 'Introduction'), 'extractBlocksFallback detects English heading');
    ok(fb && fb.some((b) => b.type === 'heading' && b.text === '3 Experiments'), 'extractBlocksFallback detects numbered heading');
  }

  // 3) buildVisionMessages formats for responses / anthropic / chat
  {
    const vr = A.buildVisionMessages('responses', '中文', 'describe', 'data:image/png;base64,AAA');
    ok(vr[1].content[0].type === 'input_text' && vr[1].content[1].type === 'input_image' && vr[1].content[1].image_url === 'data:image/png;base64,AAA',
      'responses vision message uses input_text + input_image string');
    const va = A.buildVisionMessages('anthropic', '中文', 'describe', 'data:image/jpeg;base64,BBB');
    ok(va[1].content[1].source.media_type === 'image/jpeg' && va[1].content[1].source.data === 'BBB',
      'anthropic vision message extracts actual media_type');
    const vc = A.buildVisionMessages('chat', '中文', 'describe', 'data:image/png;base64,CCC');
    ok(vc[1].content[1].type === 'image_url' && vc[1].content[1].image_url.url === 'data:image/png;base64,CCC',
      'chat vision message keeps image_url object');
  }

  // 4) capture: opaque data: URL (never file://), per-(base,fmt,model,key) cache, transient error NOT cached, inflight dedup
  {
    const bigHtml = '<html><body>' + '中'.repeat(70000) + '</body></html>';
    const dataUrl = A._htmlToDataURL(bigHtml);
    ok(dataUrl.startsWith('data:text/html;charset=utf-8;base64,'), '_htmlToDataURL uses base64 data: URL for large HTML (never file://)');

    let calls = 0, mode = 'transient';
    const origRender = A._renderHtmlToPng, origCall = A.callLLM;
    A._renderHtmlToPng = async () => 'data:image/png;base64,XX';
    A.callLLM = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 15));
      if (mode === 'transient') throw new Error('HTTP 429 rate limit exceeded');
      return prefs.model === 'vision-pro' ? '73' : 'cannot see';
    };
    prefs.model = 'vision-pro';
    ok((await A._visionAvailable()) === false && calls === 1, 'transient 429 returns false');
    mode = 'ok';
    // Concurrent probes must deduplicate into 1 LLM call
    const [rA, rB] = await Promise.all([A._visionAvailable(), A._visionAvailable()]);
    ok(rA === true && rB === true && calls === 2, 'transient error was not cached & concurrent probes deduplicated');
    // Changing apiKey re-probes
    prefs.apiKey = 'sk-test-fake-key-2';
    ok((await A._visionAvailable()) === true && calls === 3, 'changing apiKey invalidates vision probe cache');
    prefs.model = 'text-only';
    ok((await A._visionAvailable()) === false && calls === 4, 'switching to text-only model re-probes and caches false');
    A._renderHtmlToPng = origRender; A.callLLM = origCall;
  }

  // 5) Anthropic message merging: tool_result ordering, orphan drop, thinking block rules, stale cache_control stripped
  {
    prefs.model = 'claude-sonnet-4';
    const body = JSON.parse(A._toolBody('anthropic', [
      { role: 'system', content: 'sys' },
      { role: 'user', content: [{ type: 'text', text: 'q1', cache_control: { type: 'ephemeral' } }, { type: 'text', text: '   ' }] },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm', signature: 'sig1' }, { type: 'tool_use', id: 'tu1', name: 'read_section', input: { index: 0 } }] },
      { role: 'user', content: [{ type: 'text', text: 'extra note' }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'ok', cache_control: { type: 'ephemeral' } }, { type: 'tool_result', tool_use_id: 'orphan', content: 'drop' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'answer', cache_control: { type: 'ephemeral' } }] },
      { role: 'user', content: 'follow-up' },
    ], null, false));
    ok(body.messages.length === 5, 'anthropic preserves valid turns and merges adjacent user turns');
    ok(body.messages[2].content.length === 2 && body.messages[2].content[0].type === 'tool_result' && body.messages[2].content[0].tool_use_id === 'tu1' && body.messages[2].content[1].type === 'text',
      'merged user turn places matching tool_result first and drops orphan tool_result');
    let ccCount = (body.system && body.system[0].cache_control) ? 1 : 0;
    for (const m of body.messages) if (Array.isArray(m.content)) for (const b of m.content) if (b.cache_control) ccCount++;
    ok(ccCount === 2, 'stale cache_control stripped; only system + final block carry breakpoints (got ' + ccCount + ')');
    // Never attach cache_control to thinking block
    const thBody = JSON.parse(A._toolBody('anthropic', [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: [{ type: 'text', text: 'ans' }, { type: 'thinking', thinking: 't', signature: 's' }] },
    ], null, false));
    const lastBlocks = thBody.messages[1].content;
    ok(!lastBlocks[1].cache_control && !!lastBlocks[0].cache_control, 'cache_control skips thinking block and attaches to previous cacheable block');
  }

  // 6) SSE: trailing line without \n, data: null keepalive, multi-line data:, \r\n, Responses error event
  {
    const enc = new TextEncoder();
    const ssePayload = ': keepalive\r\n' +
      'data: null\r\n\r\n' +
      'data: {"choices":\r\n' +
      'data: [{"delta":{"content":"Hel"}}]}\r\n\r\n' +
      'data: {"choices":[{"delta":{"content":"lo"}}],"usage":{"prompt_tokens":10,"completion_tokens":2}}';
    const mkResp = (str) => ({
      ok: true,
      body: {
        getReader() {
          let sent = false;
          return {
            async read() { if (sent) return { done: true, value: undefined }; sent = true; return { done: false, value: enc.encode(str) }; },
            cancel() {}, releaseLock() {},
          };
        },
      },
    });
    const origFetch = A._fetchLLM;
    A._fetchLLM = async () => mkResp(ssePayload);
    prefs.apiFormat = 'chat';
    const meta = {};
    let deltas = '';
    const full = await A.callLLMStream([{ role: 'user', content: 'hi' }], (d) => { deltas += d; }, () => false, meta);
    ok(full === 'Hello' && deltas === 'Hello' && meta.inTok === 10 && meta.outTok === 2, 'SSE handles data: null, multi-line data:, \\r\\n, and trailing frame without newline');
    // Split \r + \n across chunks + non-JSON `data: ping` keepalive without blank lines
    const chunks = [
      enc.encode('data: ping\n'),
      enc.encode('data: {"choices":\r'),
      enc.encode('\ndata: [{"delta":{"content":"OK"}}]}\r\n'),
    ];
    A._fetchLLM = async () => ({
      ok: true,
      body: {
        getReader() {
          let i = 0;
          return {
            async read() { return i < chunks.length ? { done: false, value: chunks[i++] } : { done: true, value: undefined }; },
            cancel() {}, releaseLock() {},
          };
        },
      },
    });
    const splitOut = await A.callLLMStream([{ role: 'user', content: 'hi' }], () => {}, () => false, {});
    ok(splitOut === 'OK', 'SSE handles split \\r+\\n across chunks and recovers after non-JSON data: ping');

    A._fetchLLM = async () => mkResp('data: {"type":"response.failed","response":{"error":{"message":"quota boom"}}}\n');
    let respFailed = false;
    try { await A.callLLMStream([{ role: 'user', content: 'hi' }], () => {}, () => false, {}); } catch (e) { respFailed = /quota boom/.test(e.message); }
    ok(respFailed, 'SSE detects OpenAI Responses response.failed error events');
    A._fetchLLM = origFetch;
    prefs.apiFormat = 'auto';
  }

  // 7) read_section truncation, offset pagination, out-of-bounds guard, and deduped _readStore
  {
    const byId = new Map();
    const ids = [];
    for (let i = 0; i < 20; i++) {
      byId.set(i, { id: i, pageLabel: '1', text: 'S' + i + '_' + 'a'.repeat(1000) });
      ids.push(i);
    }
    const c = { sections: [{ index: 0, title: 'LongSec', page: '1', blockIds: ids }], byId, reads: 0, maxReads: 10 };
    const st = { attachment: { key: 'K1' } };
    const r1 = await A._execTool(st, c, { name: 'read_section', args: { index: 0 } });
    const p1 = JSON.parse(r1.output);
    ok(p1.truncated === true && p1.total === 20 && p1.nextOffset === p1.returned, 'read_section signals truncation & nextOffset');
    const r2 = await A._execTool(st, c, { name: 'read_section', args: { index: 0, offset: p1.nextOffset } });
    const p2 = JSON.parse(r2.output);
    ok(p2.offset === p1.nextOffset && p2.sentences[0].id === p1.nextOffset, 'read_section resumes from offset');
    // Re-reading same offset must not duplicate cached text
    const cachedLenBefore = A._readFor('K1').get(0).text.length;
    await A._execTool(st, c, { name: 'read_section', args: { index: 0, offset: p1.nextOffset } });
    ok(A._readFor('K1').get(0).text.length === cachedLenBefore, 'read_section deduplicates repeated offset reads in _readStore');
    // Out-of-bounds offset & prototype property guard
    const rOob = await A._execTool(st, c, { name: 'read_section', args: { index: 0, offset: 999 } });
    ok(JSON.parse(rOob.output).returned === 0 && A._readFor('K1').get(0).text.length === cachedLenBefore, 'out-of-bounds offset does not pollute _readStore');
    const rProto = await A._execTool(st, c, { name: 'read_section', args: { index: 'constructor' } });
    ok(!!JSON.parse(rProto.output).error, 'read_section rejects prototype property names like "constructor"');
  }

  // 8) webFetch SSRF blocking (initial + IPv6 embedded + RFC2544 + redirect), binary rejection, _decodeEntities single-pass, _htmlToText \b
  {
    const badUrls = [
      'http://127.0.0.1:23119/connector/ping',
      'http://localhost:8080/secret',
      'http://localhost../secret',
      'http://ip6-localhost/',
      'http://user:pass@public.example.com/',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.1/admin',
      'http://192.168.1.1/',
      'http://198.18.0.1/clash',
      'http://[::1]:23119/',
      'http://[::127.0.0.1]:23119/',
      'http://[::ffff:127.0.0.1]/',
      'http://[64:ff9b::127.0.0.1]/',
      'http://[64:ff9b:1:7f00:0:100:0808:0808]/',
      'http://[2002:7f00:1::]/',
      'http://[ff02::1]/',
      'http://2130706433/',
      'http://localtest.me../',
    ];
    let allBlocked = true;
    for (const u of badUrls) {
      let threw = false;
      try { A._assertPublicURL(u); } catch (e) { threw = true; }
      if (!threw) { allBlocked = false; console.error('    SSRF NOT BLOCKED:', u); }
    }
    ok(allBlocked && A._isPrivateHost('127.1') === true, '_assertPublicURL blocks localhost.., localtest.me.., RFC8215 64:ff9b:1::/48, 127.1, embedded-IPv4, multicast, credentials');
    ok(A._isPrivateHost('198.18.0.5', { allowTunFakeIP: true }) === false && A._isPrivateHost('198.18.0.1', { allowTunFakeIP: true }) === true,
      '_isPrivateHost allows Clash TUN Fake-IP DNS results while still blocking TUN gateway .0.1/.0.2');

    const origFetch = A._fetchLLM;
    A._fetchLLM = async () => ({ ok: false, status: 302, headers: { get: (h) => (h.toLowerCase() === 'location' ? 'http://127.0.0.1:23119/secret' : null) }, body: { cancel() {} } });
    let redirBlocked = false;
    try { await A.webFetch('https://public.example.com/start'); } catch (e) { redirBlocked = /内网|本机/.test(e.message); }
    ok(redirBlocked, 'webFetch blocks 302 redirect to localhost/private network');

    A._fetchLLM = async () => ({ ok: true, status: 200, url: 'http://127.0.0.1:23119/followed', headers: { get: () => 'text/html' }, body: { cancel() {} } });
    let followedBlocked = false;
    try { await A.webFetch('https://public.example.com/start'); } catch (e) { followedBlocked = /内网|本机/.test(e.message); }
    ok(followedBlocked, 'webFetch blocks Gecko-followed redirect whose final resp.url is private');

    A._fetchLLM = async () => ({ ok: true, status: 200, headers: { get: () => 'application/pdf' }, body: { cancel() {} } });
    let binBlocked = false;
    try { await A.webFetch('https://public.example.com/paper.pdf'); } catch (e) { binBlocked = /非文本/.test(e.message); }
    ok(binBlocked, 'webFetch rejects binary application/pdf responses');
    A._fetchLLM = origFetch;

    const decoded = A._decodeEntities('&amp;lt;script&amp;gt; &#x26;#60; &#0; &#xD800; &#x2014;');
    ok(decoded === '&lt;script&gt; &#60; \uFFFD \uFFFD —', '_decodeEntities is single-pass (no &#x26;#60; double-decode) and replaces NUL/surrogates (got ' + JSON.stringify(decoded) + ')');
    const ht = A._htmlToText('<title>' + 'T'.repeat(2000) + '</title><header>hdr</header><p>Keep <formula>E=mc2</formula>\u0000 body</p><form>f</form><script>unclosed_js');
    ok(ht.title.length === 500 && ht.text.includes('Keep E=mc2 body') && !ht.text.includes('\u0000') && !ht.text.includes('unclosed_js'),
      '_htmlToText caps title to 500 chars, strips raw NUL bytes, preserves <formula> body, and strips truncated <script>');
  }

  // 9) _parseChatDataNote (incl. ProseMirror <code> + hex entities), _capSyncedMessages, async unregisterAll flush, LRU
  {
    const encoded = '<pre data-air-chat="1"><code>{&quot;date&quot;:&quot;2026-01-01&quot;,&quot;messages&quot;:[{&quot;role&quot;:&quot;user&quot;,&quot;content&quot;:&quot;a &amp;quot; b &lt;c&gt; &#x27;d&#x27;&quot;}]}</code></pre>';
    const parsed = A._parseChatDataNote(encoded);
    ok(parsed && parsed.messages[0].content === 'a &quot; b <c> \'d\'', '_parseChatDataNote strips ProseMirror <code> and single-pass decodes hex/named entities');
    const bigHist = Array.from({ length: 10 }, (_, i) => ({ role: 'assistant', content: 'm' + i + '_' + 'x'.repeat(30000) }));
    const capped = A._capSyncedMessages(bigHist, 100000);
    ok(capped.length === 3 && capped[capped.length - 1].content.startsWith('m9_'), '_capSyncedMessages keeps most recent turns under Zotero note limit');
    const quoteHeavy = [{ role: 'assistant', content: '"'.repeat(100000) }];
    const noteHtml = A._chatDataToNote(quoteHeavy);
    ok(noteHtml.length <= 220200, '_chatDataToNote caps final HTML-escaped payload under Zotero 250KB sync limit (got ' + noteHtml.length + ')');
    // Clear epoch invalidates inflight loadChat promise so cleared chat cannot resurrect
    const origLoadChat = A.loadChat;
    const resolvers = [];
    A.loadChat = () => new Promise((r) => { resolvers.push(r); });
    const pLoadA = A._ensureChatLoaded({ key: 'EP1' }, true);
    A._bumpChatEpoch('EP1');
    const pLoadB = A._ensureChatLoaded({ key: 'EP1' }, true);
    resolvers[0]([{ role: 'user', content: 'stale' }]);
    resolvers[1]([]);
    const [hA, hB] = await Promise.all([pLoadA, pLoadB]);
    ok(resolvers.length === 2 && hA.length === 0 && hB.length === 0, '_ensureChatLoaded does not resurrect cleared history via stale inflight promise');
    A.loadChat = origLoadChat;

    let writeCompleted = false;
    const origWrite = A._writeChatSynced;
    A._writeChatSynced = async () => { await new Promise((r) => setTimeout(r, 30)); writeCompleted = true; };
    A._syncChatDebounced({ libraryID: 1, key: 'Z1' }, [{ role: 'user', content: 'hi' }]);
    const p = A.unregisterAll();
    ok(!writeCompleted, 'async sync write is in-flight immediately after unregisterAll() call');
    await p;
    ok(writeCompleted, 'awaiting unregisterAll() waits for pending synced chat write to finish');
    A._writeChatSynced = origWrite;

    const m = new Map();
    A._lruSet(m, 'a', 1, 2); A._lruSet(m, 'b', 2, 2);
    A._lruGet(m, 'a'); // touch 'a' so 'b' becomes LRU
    A._lruSet(m, 'c', 3, 2);
    ok(m.has('a') && !m.has('b') && m.has('c'), '_lruGet refreshes recency so active keys are not evicted');
  }

  // 10) preferences.js auto format detection, dedup, and AbortSignal timeout
  {
    let fetchCalls = [];
    const prefVals = { apiFormat: 'auto', baseURL: 'https://api.anthropic.com', apiKey: 'sk-ant', model: 'claude-sonnet-4' };
    const listeners = {};
    const btn = { addEventListener: (ev, fn) => { listeners[ev] = fn; } };
    const resEl = { textContent: '', style: {} };
    const pctx = {
      Zotero: { debug() {}, Prefs: { get: (k) => prefVals[k.replace(/^aireader\./, '')] } },
      document: { getElementById: (id) => (id === 'aireader-test' ? btn : id === 'aireader-test-result' ? resEl : null) },
      fetch: async (url, opts) => {
        fetchCalls.push({ url, opts });
        await new Promise((r) => setTimeout(r, 15));
        return { ok: true, status: 200, statusText: 'OK', text: async () => JSON.stringify({ model: prefVals.model }) };
      },
      AbortController, setTimeout, clearTimeout, console,
    };
    vm.createContext(pctx);
    vm.runInContext(fs.readFileSync(path.join(repoRoot, 'content/preferences.js'), 'utf8'), pctx, { filename: 'content/preferences.js' });
    listeners.command();
    listeners.click();
    await new Promise((r) => setTimeout(r, 40));
    ok(fetchCalls.length === 1 && fetchCalls[0].url === 'https://api.anthropic.com/v1/messages' && !!fetchCalls[0].opts.signal,
      'preferences test deduplicates command+click, routes claude→/messages, and attaches timeout AbortSignal');
    fetchCalls = [];
    prefVals.model = 'gpt-5'; prefVals.baseURL = 'https://api.openai.com';
    listeners.command();
    await new Promise((r) => setTimeout(r, 40));
    ok(fetchCalls.length === 1 && fetchCalls[0].url === 'https://api.openai.com/v1/responses', 'preferences auto routes gpt-5→/responses');
  }

  // 11) Real element-tree XSS sanitization (embed vs nav split, quoted SVG url("#id"), <use>, CSS escapes)
  {
    const root = mkElem('div', {}, [
      mkElem('script', {}, [], 'alert(1)'),
      mkElem('set', { attributeName: 'href', to: 'javascript:alert(1)' }),
      mkElem('foreignObject', {}, [mkElem('div', {}, [], 'bad')]),
      mkElem('a', { href: 'jav\tascript:alert(1)', onclick: 'evil()', ping: 'https://evil', class: 'keep' }),
      mkElem('img', { src: 'data:image/svg+xml;base64,PHN2Zz4=' }),
      mkElem('img', { src: 'https://evil.example/leak?secret=1' }),
      mkElem('img', { src: 'data:image/png;base64,AAAA', alt: 'ok' }),
      mkElem('a', { href: 'https://arxiv.org/abs/2501.00001' }),
      mkElem('iframe', { srcdoc: '<script>x</script>' }),
      mkElem('div', { style: 'background:url(https://evil.example/track)', formaction: 'https://evil' }),
      mkElem('path', { style: 'marker-end:url("#arrow");fill:url(\'#grad\')' }),
      mkElem('use', { href: '#node1' }),
      mkElem('use', { href: 'https://evil.example/sprite.svg#x' }),
    ]);
    A._sanitize(root);
    ok(!root.children.some((c) => ['SCRIPT', 'SET', 'FOREIGNOBJECT', 'IFRAME'].includes(c.tagName)),
      '_sanitize removes script, SVG <set>, <foreignObject>, <iframe>');
    const linkBad = root.children.find((c) => c.tagName === 'A' && c.getAttribute('class') === 'keep');
    ok(linkBad && !linkBad.getAttribute('href') && !linkBad.getAttribute('onclick') && !linkBad.getAttribute('ping'),
      '_sanitize strips control-char jav\\tascript:, onclick, and ping');
    const imgs = root.children.filter((c) => c.tagName === 'IMG');
    ok(!imgs[0].getAttribute('src') && !imgs[1].getAttribute('src'), '_sanitize blocks data:image/svg+xml and remote https:// auto-load img src');
    ok(imgs[2].getAttribute('src') === 'data:image/png;base64,AAAA', '_sanitize allows raster data:image/png');
    const linkOk = root.children.find((c) => c.tagName === 'A' && c.getAttribute('href'));
    ok(linkOk && linkOk.getAttribute('href') === 'https://arxiv.org/abs/2501.00001', '_sanitize allows passive https:// <a href>');
    const divBad = root.children.find((c) => c.tagName === 'DIV');
    ok(divBad && !divBad.getAttribute('style') && !divBad.getAttribute('formaction'),
      '_sanitize strips external CSS url() style and formaction');
    const pathOk = root.children.find((c) => c.tagName === 'PATH');
    ok(pathOk && /#arrow/.test(pathOk.getAttribute('style') || ''), '_sanitize preserves quoted SVG url("#arrow") and url(\'#grad\')');
    const uses = root.children.filter((c) => c.tagName === 'USE');
    ok(uses.length === 1 && uses[0].getAttribute('href') === '#node1', '_sanitize keeps same-doc <use href="#node1"> and removes external <use>');

    // Artifact sanitizer keeps <style>, preserves quoted url("#grad"), blocks @import, external url(), CSS escapes, image-set(), :host, position:fixed, and quote-comment bypass
    const svgRoot = mkElem('div', {}, [
      mkElem('style', {}, [], ':host{position:fixed;inset:0} @import url("https://evil/a.css"); .a{position:fixed;fill:url("#grad");stroke:url(\'#s\');background:url(https://evil/b.png);content:image-set("https://evil/c.png" 1x)}'),
      mkElem('style', {}, [], '.b{background:\\75rl(https://evil/escape)}'),
      mkElem('div', { style: 'a:"/*"; background:url(https://evil.tld/exfil); b:"*/"' }),
      mkElem('rect', { fill: 'url(https://evil.tld/a.svg#x)', stroke: 'url("#ok")' }),
    ]);
    A._sanitizeArtifact(svgRoot);
    const stText = svgRoot.children[0].textContent;
    const escText = svgRoot.children[1].textContent;
    const trickDiv = svgRoot.children[2];
    const rectEl = svgRoot.children[3];
    ok(!/:host/i.test(stText) && !/position\s*:\s*fixed/i.test(stText) && !/@import/i.test(stText) && !/evil/.test(stText) && /url\("#grad"\)/.test(stText) && /url\("#s"\)/.test(stText) && escText === '',
      '_sanitizeArtifact strips :host, position:fixed, @import, external url(), image-set(), and CSS backslash escapes while keeping #fragment url()');
    ok(!trickDiv.getAttribute('style'), '_sanitizeInlineStyle blocks quote-wrapped /* ... */ comment bypass');
    ok(!rectEl.getAttribute('fill') && /#ok/.test(rectEl.getAttribute('stroke') || ''), '_sanitizeTree strips external SVG fill url() while keeping #fragment stroke url()');

    // _parseSanitizedHTML with DOMParser + non-detaching importNode MUST terminate
    // (regression for infinite OOM loop when importNode clones without removing body.firstChild)
    const n1 = mkElem('p', {}, [], 'one'), n2 = mkElem('p', {}, [], 'two');
    n1.nextSibling = n2; n2.nextSibling = null;
    const fakeBody = mkElem('body', {}, [n1, n2]);
    fakeBody.firstChild = n1;
    let imports = 0;
    const fakeDoc = {
      defaultView: { DOMParser: function () { this.parseFromString = () => ({ body: fakeBody }); } },
      createElementNS: () => mkElem('div'),
      importNode: (node) => {
        imports++;
        if (imports > 10) throw new Error('infinite importNode loop!');
        return mkElem(node.tagName.toLowerCase(), {}, [], node.textContent); // clones WITHOUT detaching from fakeBody
      },
    };
    const outDiv = A._parseSanitizedHTML(fakeDoc, '<p>one</p><p>two</p>', false);
    ok(imports === 2 && outDiv.children.length === 2 && outDiv.children[0].textContent === 'one' && outDiv.children[1].textContent === 'two',
      '_parseSanitizedHTML iterates DOMParser siblings cleanly without infinite importNode loop');
  }

  console.log('');
  if (fails) { console.error(fails + ' FAILED'); process.exit(1); }
  console.log('FIXES OK');
})().catch((e) => { console.error(e); process.exit(1); });
