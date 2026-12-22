// web_search backend selection: Serper stays the default; Keenable only when the
// user picks it (a Keenable key alone changes nothing). Keyed → /v1/search,
// blank key → keyless /v1/search/public with an app-name header.
function assert(c, m) { if (!c) { console.error('ASSERT FAIL:', m); process.exit(1); } }

const prefs = {};
const ctx = {
  Zotero: {
    debug: () => {},
    Prefs: { get: (k) => prefs[k] },
    getMainWindow: () => null,
    ItemPaneManager: { registerSection() {}, unregisterSection() {} },
    Reader: { registerEventListener() {}, unregisterEventListener() {} },
    PreferencePanes: { register: async () => 'p', unregister() {} },
  },
  PathUtils: {}, IOUtils: {}, console, setTimeout, TextDecoder, TextEncoder,
};
const A = require('./_load').loadInto(ctx);
const names = () => A._agentTools().map((t) => t.name);
const wsDesc = () => (A._agentTools().find((t) => t.name === 'web_search') || {}).description || '';
let calls = [];
const reply = (status, body) => ({ ok: status === 200, status, async text() { return JSON.stringify(body); } });

(async () => {
  // 1) defaults: no keys → no web_search; provider resolves to serper
  assert(A._webSearchProvider() === 'serper', 'provider defaults to serper');
  assert(!names().includes('web_search'), 'no web_search without any configuration');

  // 2) a Keenable key alone does not switch the backend or enable web_search
  prefs['aireader.keenableKey'] = 'kn-test';
  assert(A._webSearchProvider() === 'serper', 'keenable key alone keeps serper');
  assert(!names().includes('web_search'), 'keenable key alone does not add web_search');

  // 3) Serper key set (existing users): Serper endpoint, unchanged behaviour
  prefs['aireader.serperKey'] = 'sp-test';
  A._fetchLLM = async (url, opts) => { calls.push({ url, opts }); return reply(200, { organic: [{ title: 'S', link: 'http://s', snippet: 'ss' }] }); };
  assert(names().includes('web_search') && /Serper/.test(wsDesc()), 'web_search via Serper when serper key set');
  let rs = await A.webSearch('q', 3);
  assert(/google\.serper\.dev/.test(calls[0].url) && calls[0].opts.headers['X-API-KEY'] === 'sp-test', 'serper request');
  assert(rs[0].link === 'http://s', 'serper results mapped');

  // 4) user picks Keenable with a key → keyed endpoint, results mapped to {title, link, snippet}
  prefs['aireader.webSearchProvider'] = 'keenable';
  calls = [];
  A._fetchLLM = async (url, opts) => { calls.push({ url, opts }); return reply(200, { results: [{ title: 'K1', url: 'https://k1', snippet: 'a' }, { title: 'K2', url: 'https://k2', snippet: 'b' }, { title: 'K3', url: 'https://k3' }] }); };
  assert(/Keenable/.test(wsDesc()), 'tool description names Keenable when selected');
  rs = await A.webSearch('vacuum rlhf', 2);
  const body = JSON.parse(calls[0].opts.body);
  assert(calls[0].url === 'https://api.keenable.ai/v1/search', 'keyed keenable endpoint');
  assert(calls[0].opts.headers['X-API-Key'] === 'kn-test' && !('X-Keenable-Title' in calls[0].opts.headers), 'keyed header');
  assert(body.query === 'vacuum rlhf' && body.max_results === 2 && !('q' in body) && !('num' in body), 'keenable body');
  assert(rs.length === 2 && rs[0].title === 'K1' && rs[0].link === 'https://k1' && rs[1].snippet === 'b', 'keenable results mapped');

  // 5) Keenable with a blank key → keyless endpoint with app name, still offered as a tool
  prefs['aireader.keenableKey'] = '  ';
  delete prefs['aireader.serperKey'];
  calls = [];
  assert(names().includes('web_search'), 'keenable selected: web_search offered without any key');
  await A.webSearch('x');
  assert(calls[0].url === 'https://api.keenable.ai/v1/search/public', 'keyless keenable endpoint');
  assert(calls[0].opts.headers['X-Keenable-Title'] === 'Zotero AI Reader' && !('X-API-Key' in calls[0].opts.headers), 'keyless headers');
  assert(JSON.parse(calls[0].opts.body).max_results === 6, 'default num → 6');

  // 6) errors surface with the provider name
  A._fetchLLM = async () => reply(429, { error: 'rate limited' });
  let msg = ''; try { await A.webSearch('x'); } catch (e) { msg = String(e.message || e); }
  assert(/^Keenable 429/.test(msg), 'keenable HTTP error surfaced');

  // 7) unknown provider value falls back to serper
  prefs['aireader.webSearchProvider'] = 'bing';
  assert(A._webSearchProvider() === 'serper', 'unknown provider → serper');

  console.log('WEBSEARCH OK');
})().catch((e) => { console.error(e); process.exit(1); });
