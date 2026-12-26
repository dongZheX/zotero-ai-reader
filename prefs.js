pref("extensions.zotero.aireader.backend", "http"); // "http" (direct API) | "acp" (local ACP agent)
pref("extensions.zotero.aireader.acpAgentId", "agy");
pref("extensions.zotero.aireader.acpAgents", "[]"); // JSON array of user-defined custom ACP agents
pref("extensions.zotero.aireader.acpAgentPrefs", "{}"); // JSON map: agentId -> { model, thought_level, mode, configValues, commandOverride, argsOverride, env, trusted }
pref("extensions.zotero.aireader.acpPermissionPolicy", "trust-first"); // trust-first | auto-safe | ask | auto-all
pref("extensions.zotero.aireader.acpLightHelpers", true); // use lightArgs (e.g. skip default skills) for popup explain / translate / figure vision
pref("extensions.zotero.aireader.proxyMode", "auto"); // auto (inherit shell/system/Zotero proxy) | manual | direct
pref("extensions.zotero.aireader.proxyURL", ""); // manual proxy URL, e.g. http://127.0.0.1:7890 or socks5://127.0.0.1:7890
pref("extensions.zotero.aireader.noProxy", "127.0.0.1,localhost,::1"); // extra hosts bypassing proxy (loopback is always enforced for local MCP)
pref("extensions.zotero.aireader.apiFormat", "auto");
pref("extensions.zotero.aireader.baseURL", "https://api.openai.com/v1");
pref("extensions.zotero.aireader.apiKey", "");
pref("extensions.zotero.aireader.model", "gpt-4o-mini");
pref("extensions.zotero.aireader.language", "中文");
pref("extensions.zotero.aireader.temperature", ""); // empty = use the model's default (field omitted; some models reject a custom temperature)
pref("extensions.zotero.aireader.maxChars", 60000);
pref("extensions.zotero.aireader.maxTokens", 0);
pref("extensions.zotero.aireader.serperKey", "");
pref("extensions.zotero.aireader.customPrompt", "");
pref("extensions.zotero.aireader.skill", "deep-read");
pref("extensions.zotero.aireader.maxParallelTools", 3);
pref("extensions.zotero.aireader.syncChats", true);
pref("extensions.zotero.aireader.shareTheme", "article-academic"); // 分享引擎 id：article-academic/storytelling/concise（paper-craft 长文）或 deck/deck-pro/deck-mono（frontend-slides 放映）
// Generated-HTML visual self-review: screenshot each share page and let a vision
// model spot & fix layout problems. Needs a multimodal model; degrades to a
// no-op when unavailable (the CSS layout fixes still apply). false = skip loop.
pref("extensions.zotero.aireader.shareVisualReview", true);
// Developer-only eval bridge (off by default). See scripts/zdev.mjs + CLAUDE.md.
pref("extensions.zotero.aireader.devBridge", false);
