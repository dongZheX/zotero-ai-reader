/* tools.js — the agent's capabilities: native tool-calling plumbing (tool
 * declarations/schemas, the tool-call loop _runToolCalls/_execTool, tool-turn
 * message shaping, and the live tool-bubble rendering), the web tools
 * (webSearch/webFetch + HTML→text), and scholarly discovery over free APIs
 * (Semantic Scholar citation graph + Serper). Loaded after aireader.js;
 * Object.assign onto the global AIReader — pure move out of aireader.js, no
 * behavior change. Methods still call this.* siblings in the core.
 * (The banner below is carried over verbatim; the read-&-annotate agent that
 * once shared this section now lives in content/annotate.js.)
 */

Object.assign(AIReader, {
  // ----------------------------------------------- agentic read & annotate
  // Neutral tool declarations (JSON-Schema); shaped per API format by _toolSchemas.
  // Capability-gated tool set. opts (each default true) comes from the document's
  // caps + extracted structure, NOT guessed here:
  //   sections — _buildSections found readable sections (always true once text exists)
  //   figures  — caps.regions: can render a figure region to an image (PDF only)
  //   annotate — caps.annotate: can highlight a region in the doc (PDF only)
  // Position-less docs (HTML/EPUB/snapshot) drop the tools they can't honour so
  // the model never calls a dead tool or re-reads already-injected text.
  _agentTools(opts) {
    const o = opts || {};
    const sections = o.sections !== false, figures = o.figures !== false, annotate = o.annotate !== false;
    const T = [];
    if (sections) {
      T.push(
        { name: "list_sections", description: "列出论文的章节大纲（标题、页码、句子数）。先调用它了解结构。", parameters: { type: "object", properties: {}, required: [] } },
        { name: "read_section", description: "读取某一章节的句子，返回每句的 id、页码、文本。index 来自 list_sections；超长章节若返回 truncated，可传 offset 继续往后读。", parameters: { type: "object", properties: { index: { type: "integer", description: "章节序号" }, offset: { type: "integer", description: "起始句子下标（可选，默认 0，用于续读超长章节）" } }, required: ["index"] } },
      );
    }
    if (annotate) {
      T.push({ name: "highlight", description: "在 PDF 里高亮某一句并加一句话批注。id 必须来自 read_section 返回的 id。", parameters: { type: "object", properties: { id: { type: "integer" }, category: { type: "string", enum: ["contribution", "method", "result", "limitation", "keyterm"] }, reason: { type: "string", description: "一句话理由（作为批注）" } }, required: ["id", "category"] } });
    }
    if (figures) {
      T.push(
        { name: "list_figures", description: "列出论文中的图/表（id、页码、标题）。想看某张图就先用它找到 id。", parameters: { type: "object", properties: {}, required: [] } },
        { name: "view_figure", description: "查看某张图/表的视觉内容：渲染该区域并用多模态模型识读，返回图的文字描述。id 来自 list_figures。", parameters: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] } },
      );
    }
    // Web search needs a Serper key; only offer it when one is configured so the
    // model doesn't waste turns calling a tool it can't use.
    if ((this.getPref("serperKey") || "").trim()) {
      T.push({ name: "web_search", description: "联网搜索（Google via Serper）。当论文之外的背景、最新进展、术语定义、相关工作需要外部信息时使用。返回标题、链接、摘要。", parameters: { type: "object", properties: { query: { type: "string", description: "搜索关键词" }, num: { type: "integer", description: "返回条数，默认 6，最多 10" } }, required: ["query"] } });
    }
    T.push({ name: "web_fetch", description: "抓取某个网页 URL 并返回其正文文本（已去除导航/脚本）。常配合 web_search 使用：先搜索拿到链接，再抓取需要细读的页面。", parameters: { type: "object", properties: { url: { type: "string", description: "http(s) 网址" } }, required: ["url"] } });
    // Scholarly discovery (free APIs, no key needed): look up a paper, trace its
    // references, and find related / follow-up work via the citation graph.
    T.push({ name: "lookup_paper", description: "按标题/DOI/arXiv id/主题查一篇论文的元数据（标题、作者、年份、venue、被引数、摘要、链接）。query 留空=当前论文。用于确认某篇论文是什么、或找某主题的代表作。", parameters: { type: "object", properties: { query: { type: "string", description: "论文标题 / DOI / arXiv id / 主题关键词；留空=当前论文" } }, required: [] } });
    T.push({ name: "find_references", description: "列出一篇论文引用了哪些工作（参考文献）。query 留空=当前论文。用于回答『这篇基于哪些工作』『某条引用的原文是什么』。", parameters: { type: "object", properties: { query: { type: "string", description: "论文标题/DOI/arXiv；留空=当前论文" } }, required: [] } });
    T.push({ name: "related_papers", description: "找与某篇论文相关的工作，以及后续引用了它的新工作。query 留空=当前论文。用于『有哪些相关/后续研究』。", parameters: { type: "object", properties: { query: { type: "string", description: "论文标题/DOI/arXiv；留空=当前论文" } }, required: [] } });
    T.push({ name: "finish", description: "读完并标注完后调用，结束。", parameters: { type: "object", properties: { note: { type: "string" } }, required: [] } });
    return T;
  },
  // Shape a neutral tool list ({name,description,parameters}) into one API
  // format. Shared by _toolSchemas (read&annotate agent) and the share agent.
  _shapeTools(fmt, T) {
    if (fmt === "anthropic") return T.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
    if (fmt === "responses") return T.map((t) => ({ type: "function", name: t.name, description: t.description, parameters: t.parameters }));
    return T.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
  },
  _toolSchemas(fmt, opts) { return this._shapeTools(fmt, this._agentTools(opts)); },
  // Anthropic reads the longest cached *prefix*. A breakpoint on the system
  // block alone caches only the paper/system — the growing conversation is
  // re-read uncached every turn. Add a second, rolling breakpoint on the last
  // message so each turn caches the conversation so far; the next turn hits it
  // and only the new delta is written (incremental multi-turn caching).
  // Clone so we never persist cache_control back into the live history.
  // Build the assistant turn in each format's native shape from {text, calls}
  // (works whether the turn came from a streamed or non-streamed response).
  _pushAssistantToolTurn(fmt, messages, parsed) {
    const calls = parsed.calls || [], text = parsed.text || "", reasoning = parsed.reasoning || [];
    if (fmt === "anthropic") {
      const content = [];
      for (const r of reasoning) content.push(r); // thinking/redacted_thinking FIRST, verbatim (keeps signature)
      if (text) content.push({ type: "text", text });
      for (const c of calls) content.push({ type: "tool_use", id: c.id, name: c.name, input: c.args || {} });
      messages.push({ role: "assistant", content });
      return;
    }
    if (fmt === "responses") {
      for (const r of reasoning) messages.push(r); // reasoning item returned verbatim, before the function_call
      if (text) messages.push({ role: "assistant", content: text });
      for (const c of calls) messages.push({ type: "function_call", call_id: c.id, name: c.name, arguments: JSON.stringify(c.args || {}) });
      return;
    }
    const tool_calls = calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args || {}) } }));
    messages.push({ role: "assistant", content: text || null, tool_calls });
  },
  // A tool's `output` is normally a JSON/text STRING. For multimodal tools it
  // may instead be `{ text, images:[dataURI] }` so the model can SEE the result
  // (e.g. render_preview returns the real rendered screenshot). Anthropic takes
  // image blocks natively inside tool_result.content (verified: Sonnet reads
  // them); chat/responses tool messages are text-only, so there we degrade to
  // the text part. Plain-string outputs are passed through unchanged.
  _toolResultAnthropic(out) {
    if (!out || typeof out !== "object" || !Array.isArray(out.images)) return out; // plain string
    const arr = [];
    if (out.text) arr.push({ type: "text", text: String(out.text) });
    for (const uri of out.images) {
      const m = /^data:(image\/[a-z.+-]+);base64,([\s\S]*)$/i.exec(String(uri || ""));
      if (m) arr.push({ type: "image", source: { type: "base64", media_type: m[1], data: m[2] } });
    }
    return arr.length ? arr : (out.text || "（已生成截图，但无法内联）");
  },
  _toolResultText(out) {
    if (!out || typeof out !== "object" || !Array.isArray(out.images)) return out; // plain string
    return out.text || "（已生成截图；当前 API 格式不支持在工具结果里回传图片）";
  },
  _pushToolResults(fmt, messages, results) {
    if (fmt === "anthropic") { messages.push({ role: "user", content: results.map((r) => ({ type: "tool_result", tool_use_id: r.id, content: this._toolResultAnthropic(r.output) })) }); return; }
    if (fmt === "responses") { for (const r of results) messages.push({ type: "function_call_output", call_id: r.id, output: this._toolResultText(r.output) }); return; }
    for (const r of results) messages.push({ role: "tool", tool_call_id: r.id, content: this._toolResultText(r.output) });
  },

  // Group blocks into sections by preceding heading. index == array position.
  // Text blocks WITHOUT a position are kept (HTML/web-snapshot/EPUB attachments
  // have no page geometry but their text is still readable + navigable by anchor);
  // only truly text-less blocks and image/math blocks are skipped. read_section
  // works off text, and snapshot navigation jumps by text anchor — neither needs
  // page rects — so a position-less doc now yields real, readable sections.
  _buildSections(blocks) {
    const sections = []; let cur = null;
    const start = (title, page) => { cur = { index: 0, title, page, blockIds: [] }; sections.push(cur); };
    for (const b of blocks || []) {
      if (b.type === "heading") { start((b.text || "（无标题）").slice(0, 80), b.pageLabel); continue; }
      if (b.type === "image" || b.type === "math") continue;
      if (!b.text) continue;
      if (!cur) start("前言 / 摘要", b.pageLabel);
      cur.blockIds.push(b.id);
    }
    const kept = sections.filter((s) => s.blockIds.length);
    kept.forEach((s, i) => { s.index = i; });
    return kept;
  },

  // Build one collapsible tool block (borrowed from cc_manager's tool-timeline):
  // arrow/dot + name + brief + outcome; click to expand body (read/list) or jump
  // to the sentence (highlight). Returns the element (caller appends).
  _buildToolBlock(state, r) {
    const doc = state.doc;
    const block = this._el(doc, "div", "aireader-tool");
    const header = this._el(doc, "div", "aireader-tool-header");
    if (r.cat) { const dot = this._el(doc, "span", "aireader-tool-dot"); dot.style.background = this.colorForCategory(r.cat); header.appendChild(dot); }
    else header.appendChild(this._el(doc, "span", "aireader-tool-arrow", "›"));
    header.appendChild(this._el(doc, "span", "aireader-tool-name", r.label));
    if (r.brief) header.appendChild(this._el(doc, "span", "aireader-tool-brief", r.brief));
    if (r.outcome) header.appendChild(this._el(doc, "span", "aireader-tool-outcome", r.outcome));
    block.appendChild(header);
    if (r.bodyText) {
      block.appendChild(this._el(doc, "div", "aireader-tool-body", r.bodyText));
      header.style.cursor = "pointer";
      header.addEventListener("click", () => block.classList.toggle("aireader-tool-open"));
    } else if (r.jumpId != null) {
      header.style.cursor = "pointer";
      header.addEventListener("click", () => { const blk = (state.blocks || []).find((x) => x.id === r.jumpId); if (blk) this.navigateTo(state.attachment.id, blk); });
    }
    return block;
  },
  _renderToolBlock(state, wrap, r) { const b = this._buildToolBlock(state, r); wrap.appendChild(b); return b; },

  // Append a tool block, compressing a run of same-type calls into a collapsible
  // group ("读取章节 × N"): the first of a kind shows inline; once a second of
  // the same kind arrives the group header appears and the body collapses.
  _appendToolGrouped(state, wrap, grp, r) {
    const doc = state.doc;
    const block = this._buildToolBlock(state, r);
    if (grp.label !== r.label || !grp.group) {
      const group = this._el(doc, "div", "aireader-toolgroup");
      const header = this._el(doc, "div", "aireader-toolgroup-header");
      header.style.display = "none";
      header.appendChild(this._el(doc, "span", "aireader-tool-arrow", "›"));
      header.appendChild(this._el(doc, "span", "aireader-tool-name", r.label));
      const countEl = this._el(doc, "span", "aireader-toolgroup-count", "");
      header.appendChild(countEl);
      const body = this._el(doc, "div", "aireader-toolgroup-body");
      group.appendChild(header); group.appendChild(body);
      wrap.appendChild(group);
      header.addEventListener("click", () => group.classList.toggle("aireader-toolgroup-open"));
      grp.label = r.label; grp.group = group; grp.header = header; grp.body = body; grp.countEl = countEl; grp.count = 0;
    }
    grp.body.appendChild(block); grp.count++;
    if (grp.count >= 2) { grp.header.style.display = "flex"; grp.countEl.textContent = "× " + grp.count; grp.group.classList.add("aireader-toolgroup-multi"); }
    return block;
  },

  // Execute one tool call against the paper. c = {sections, byId, run, tally, reads}.
  // Returns { output (string for the model), render (tool-block spec), finish? }.
  // Session-scoped cache of what the model has already read (sections) and seen
  // (figures) for the current paper, so later turns reuse it instead of calling
  // the same read_section / view_figure again — a continuous reading context.
  // Global (per attachment key) caches of what has been read/viewed, so the
  // selection-popup Explain — which has no panel state — can also see them, and
  // so the "通读并标注" agent (which has no live conversation) can reuse them.
  _readFor(key) { let v = this._lruGet(this._readStore, key); if (!v) { v = new Map(); this._lruSet(this._readStore, key, v, 50); } return v; },
  _figFor(key) { let v = this._lruGet(this._figStore, key); if (!v) { v = new Map(); this._lruSet(this._figStore, key, v, 50); } return v; },
  _priorContextForKey(key) {
    if (!key) return "";
    const parts = [];
    for (const [, s] of (this._readStore.get(key) || new Map())) parts.push("## " + s.title + "\n" + s.text);
    for (const [id, f] of (this._figStore.get(key) || new Map())) parts.push("## 图/表 B" + id + "（p" + f.page + "）\n" + f.desc);
    if (!parts.length) return "";
    let body = parts.join("\n\n");
    const CAP = 40000;
    if (body.length > CAP) body = "…（较早内容略）…\n" + body.slice(body.length - CAP); // keep most recent
    return "\n\n【本会话已读资料（已为你读取，可直接引用；不要再 read_section / view_figure 已在此列出的章节/图表）】\n" + body;
  },
  // Run one round's tool calls, returning results aligned with `calls`.
  // Read-only calls (reading sections, viewing figures, web) run concurrently up
  // to maxParallelTools (default 3; set 1 to force serial if your API rejects
  // parallel requests); side-effecting calls (highlight/finish) stay serial and
  // in order. Per-call failures become an error result, never crash the round.
  async _runToolCalls(state, c, calls) {
    const RO = new Set(["list_sections", "read_section", "list_figures", "view_figure", "web_search", "web_fetch", "lookup_paper", "find_references", "related_papers"]);
    // The share agent supplies its own executor (write_unit/render_preview/
    // finalize) via c.execTool; those side-effecting tools stay out of RO so
    // they run serially & in order (so write_unit lands before its render_preview).
    const exec = (c && c.execTool) || this._execTool;
    const limit = Math.max(1, parseInt(this.getPref("maxParallelTools"), 10) || 3);
    const slots = new Array(calls.length);
    const ab = (state && typeof this._abortGuard === "function") ? this._abortGuard(() => !!(state && state.cancel)) : null;
    const sig = ab ? ab.signal : undefined;
    const run1 = async (i) => {
      if ((state && state.cancel) || (sig && sig.aborted)) { slots[i] = { output: JSON.stringify({ error: "已取消" }), render: { label: calls[i].name, outcome: "✕ 已取消" } }; return; }
      try { slots[i] = await exec.call(this, state, c, calls[i], sig); }
      catch (e) {
        const cancelled = (sig && sig.aborted) || (state && state.cancel) || (e && e._cancelled);
        slots[i] = { output: JSON.stringify({ error: cancelled ? "已取消" : String((e && e.message) || e) }), render: { label: calls[i].name, outcome: cancelled ? "✕ 已取消" : "✕ 失败" } };
      }
    };
    try {
      const ro = [], wr = [];
      calls.forEach((call, i) => (RO.has(call.name) ? ro : wr).push(i));
      let p = 0;
      const worker = async () => { while (p < ro.length) { await run1(ro[p++]); } };
      await Promise.all(Array.from({ length: Math.min(limit, ro.length) }, () => worker()));
      for (const i of wr) await run1(i); // side effects serial + in order
      return slots;
    } finally {
      if (ab) ab.dispose();
    }
  },
  async _execTool(state, c, call, sig) {
    const name = call.name, args = call.args || {};
    const isCancelled = (e) => !!( (sig && sig.aborted) || (state && state.cancel) || (e && e._cancelled) );
    const attKey = state && state.attachment && state.attachment.key;
    if (name === "list_sections") {
      return { output: JSON.stringify(c.sections.map((s) => ({ index: s.index, title: s.title, page: s.page, sentences: s.blockIds.length }))),
        render: { label: "列出章节", outcome: "→ " + c.sections.length + " 节", bodyText: c.sections.map((s) => "[" + s.index + "] " + s.title + "  (p" + s.page + " · " + s.blockIds.length + " 句)").join("\n") } };
    }
    if (name === "read_section") {
      const idx = (typeof args.index === "number" && Number.isInteger(args.index))
        ? args.index
        : (/^\d+$/.test(String(args.index)) ? parseInt(args.index, 10) : -1);
      if (idx < 0 || idx >= c.sections.length) return { output: JSON.stringify({ error: "no such section " + args.index }), render: { label: "读取章节", brief: "index " + args.index, outcome: "✕ 无此节" } };
      const s = c.sections[idx];
      const startOff = Math.max(0, parseInt(args.offset, 10) || 0);
      if (s.blockIds.length === 0 && startOff === 0) {
        return { output: JSON.stringify([]), render: { label: "读取章节", brief: s.title, outcome: "→ 0 句", bodyText: "" } };
      }
      if (startOff >= s.blockIds.length) {
        return {
          output: JSON.stringify({ sentences: [], offset: startOff, returned: 0, total: s.blockIds.length, truncated: false, nextOffset: null }),
          render: { label: "读取章节", brief: s.title, outcome: "→ 已到节尾" },
        };
      }
      if (c.maxReads && (c.reads || 0) >= c.maxReads) return { output: JSON.stringify({ error: "read limit reached" }), render: { label: "读取章节", brief: "index " + idx, outcome: "✕ 已达上限" } };
      c.reads = (c.reads || 0) + 1;
      const lines = []; let total = 0; let endIdx = startOff;
      for (let i = startOff; i < s.blockIds.length; i++) {
        const b = c.byId.get(s.blockIds[i]);
        endIdx = i + 1;
        if (!b) continue;
        lines.push({ id: b.id, page: b.pageLabel, text: b.text });
        total += (b.text || "").length;
        if (total > 9000) break;
      }
      const truncated = endIdx < s.blockIds.length;
      if (c && typeof c.onReadBlockIds === "function") {
        try { c.onReadBlockIds(lines.map((l) => l.id)); } catch (e) {}
      }
      const btext = lines.map((l) => "[B" + l.id + " p" + l.page + "] " + l.text).join("\n");
      if (attKey) {
        const prev = this._readFor(attKey).get(idx);
        const seen = (prev && prev._ids) ? new Set(prev._ids) : new Set();
        const extra = [];
        for (const l of lines) {
          if (!seen.has(l.id)) { seen.add(l.id); extra.push("[B" + l.id + " p" + l.page + "] " + l.text); }
        }
        let mergedText = prev ? prev.text : "";
        if (extra.length) mergedText = mergedText ? (mergedText + "\n" + extra.join("\n")) : extra.join("\n");
        const SEC_CAP = 24000;
        if (mergedText.length > SEC_CAP) mergedText = mergedText.slice(0, SEC_CAP) + "\n…（本节缓存已截断）";
        this._readFor(attKey).set(idx, { title: s.title, text: mergedText, _ids: seen });
      } // keep for later turns / popup
      const payload = (startOff > 0 || truncated)
        ? { sentences: lines, offset: startOff, returned: lines.length, total: s.blockIds.length, truncated, nextOffset: truncated ? endIdx : null }
        : lines;
      const outcome = truncated
        ? ("→ " + lines.length + "/" + s.blockIds.length + " 句（已截断，可传 offset=" + endIdx + " 续读）")
        : ("→ " + lines.length + " 句");
      return { output: JSON.stringify(payload), render: { label: "读取章节", brief: s.title, outcome, bodyText: btext } };
    }
    if (name === "highlight") {
      if (c.maxAnn && c.run && c.run.keys.length >= c.maxAnn) return { output: JSON.stringify({ error: "annotation limit reached" }), render: { label: "高亮", outcome: "✕ 已达上限" } };
      const b = c.byId.get(args.id);
      if (!b || !b.position) return { output: JSON.stringify({ error: "no such sentence id " + args.id }), render: { label: "高亮", brief: "id " + args.id, outcome: "✕ 无此句" } };
      const cat = args.category || "keyterm";
      if (this._existingAIKeyAt(state.attachment, b)) return { output: JSON.stringify({ ok: true, note: "already highlighted" }), render: { label: "高亮", cat, brief: (this.CATEGORY_LABELS[cat] || cat), outcome: "· 已存在", jumpId: b.id } };
      const r = await this._docReader(state.attachment).annotate(state.attachment, b, { type: "highlight", comment: args.reason || "", color: this.colorForCategory(cat) });
      c.run.keys.push(r.key); c.run.applied.push({ key: r.key, category: cat, blockId: b.id, pageLabel: b.pageLabel, comment: args.reason || "", color: this.colorForCategory(cat) });
      c.tally[cat] = (c.tally[cat] || 0) + 1;
      return { output: JSON.stringify({ ok: true, key: r.key }), render: { label: "高亮", cat, brief: (this.CATEGORY_LABELS[cat] || cat) + (args.reason ? " · " + args.reason : ""), outcome: "p" + b.pageLabel, jumpId: b.id } };
    }
    if (name === "list_figures") {
      const figs = this._docReader(state.attachment).figuresIn(state.blocks); // [] for position-less docs (Null Object)
      return { output: JSON.stringify(figs.map((f) => ({ id: f.id, page: f.pageLabel, kind: this.figKind(f.type), caption: (f.text || "").slice(0, 80) }))),
        render: { label: "列出图表", outcome: "→ " + figs.length + " 个", bodyText: figs.map((f) => "[B" + f.id + " p" + f.pageLabel + "] " + this.figKind(f.type) + (f.text ? ": " + f.text.slice(0, 60) : "")).join("\n") || "（无图表）" } };
    }
    if (name === "get_paper_info") {
      const info = (typeof this._paperInfo === "function") ? this._paperInfo(state) : {};
      const caps = (typeof this._docCaps === "function") ? this._docCaps(state.attachment) : {};
      const payload = Object.assign({}, info, {
        docType: caps.label || "PDF",
        sectionsCount: (c.sections || []).length,
        blocksCount: (state.blocks || []).length,
        capabilities: { regions: !!caps.regions, annotate: !!caps.annotate, navigate: caps.navigate || "none" },
      });
      return {
        output: JSON.stringify(payload),
        render: { label: "论文信息", brief: (info.title || "").slice(0, 40), outcome: "→ 元数据", bodyText: JSON.stringify(payload, null, 2) },
      };
    }
    if (name === "get_user_annotations") {
      const anns = (typeof this.getUserAnnotations === "function" && state && state.attachment)
        ? await this.getUserAnnotations(state.attachment)
        : [];
      return {
        output: JSON.stringify({ count: anns.length, annotations: anns }),
        render: { label: "我的标注", outcome: "→ " + anns.length + " 条", bodyText: anns.join("\n") || "（暂无用户高亮/批注）" },
      };
    }
    if (name === "view_figure") {
      const figId = Number(args.id);
      const b = c.byId.get(figId);
      if (!b || !b.position) return { output: JSON.stringify({ error: "no such figure id " + args.id }), render: { label: "看图", brief: "id " + args.id, outcome: "✕ 无此图" } };
      try {
        const dataURI = await this._docReader(state.attachment).renderRegion(state.attachment, b);
        if (!dataURI) return { output: JSON.stringify({ error: "this document has no renderable figure regions" }), render: { label: "看图", brief: "id " + args.id, outcome: "✕ 不支持" } };
        // In multimodal ACP mode, hand the rendered PNG directly to the active
        // ACP agent via MCP ImageContent (faster, lossless, zero nested sub-call).
        if (c && c.multimodalFigure) {
          const text = "第 " + b.pageLabel + " 页的" + this.figKind(b.type) + "（[B" + figId + "]）真实渲染图像如下" +
            (b.text ? "，题注：" + b.text.slice(0, 200) : "") +
            "。请直接结合图像内容分析坐标轴、数值、趋势与结论。";
          return {
            output: { text, images: [dataURI] },
            render: { label: "看图", brief: this.figKind(b.type) + " p" + b.pageLabel, outcome: "→ 已传原图", jumpId: b.id },
          };
        }
        const lang = this.getPref("language") || "中文";
        const vm = this.buildVisionMessages(this._fmt(), lang, "请详细描述这张" + this.figKind(b.type) + "（第" + b.pageLabel + "页）展示的内容、坐标轴/变量、关键趋势与结论。", dataURI);
        const desc = (await this.callLLM(vm, sig ? { abortSignal: sig } : undefined)).trim();
        if (attKey) this._figFor(attKey).set(figId, { page: b.pageLabel, kind: this.figKind(b.type), desc }); // keep for later turns / popup
        return { output: JSON.stringify({ description: desc }), render: { label: "看图", brief: this.figKind(b.type) + " p" + b.pageLabel, outcome: "→ 已识读", bodyText: desc, jumpId: b.id } };
      } catch (e) { return { output: JSON.stringify({ error: isCancelled(e) ? "已取消" : String(e.message || e) }), render: { label: "看图", brief: "p" + b.pageLabel, outcome: isCancelled(e) ? "✕ 已取消" : "✕ 失败" } }; }
    }
    if (name === "web_search") {
      const q = (args.query || "").trim();
      if (!q) return { output: JSON.stringify({ error: "empty query" }), render: { label: "联网搜索", outcome: "✕ 空查询" } };
      try {
        const results = await this.webSearch(q, args.num, sig);
        return { output: JSON.stringify(results),
          render: { label: "联网搜索", brief: q, outcome: "→ " + results.length + " 条", bodyText: results.map((r, i) => (i + 1) + ". " + r.title + "\n   " + r.link + "\n   " + (r.snippet || "")).join("\n") || "（无结果）" } };
      } catch (e) { return { output: JSON.stringify({ error: isCancelled(e) ? "已取消" : String(e.message || e) }), render: { label: "联网搜索", brief: q, outcome: isCancelled(e) ? "✕ 已取消" : "✕ 失败" } }; }
    }
    if (name === "web_fetch") {
      const url = (args.url || "").trim();
      if (!/^https?:\/\//i.test(url)) return { output: JSON.stringify({ error: "url must start with http(s)://" }), render: { label: "抓取网页", brief: url || "(空)", outcome: "✕ 非法 URL" } };
      try {
        const { title, text } = await this.webFetch(url, sig);
        return { output: JSON.stringify({ url, title, text }),
          render: { label: "抓取网页", brief: this._urlHost(url), outcome: "→ " + text.length + " 字", bodyText: (title ? title + "\n\n" : "") + text.slice(0, 2000) } };
      } catch (e) { return { output: JSON.stringify({ error: isCancelled(e) ? "已取消" : String(e.message || e) }), render: { label: "抓取网页", brief: this._urlHost(url), outcome: isCancelled(e) ? "✕ 已取消" : "✕ 失败" } }; }
    }
    if (name === "lookup_paper") {
      const label = "查论文", brief = (args.query || "当前论文");
      try { const r = await this.scholarLookup(state, args.query, sig); const list = r.results || [];
        return { output: JSON.stringify(list), render: { label, brief, outcome: "→ " + list.length + " 条", bodyText: this._fmtPaperList(list) } };
      } catch (e) { return { output: JSON.stringify({ error: isCancelled(e) ? "已取消" : String(e.message || e) }), render: { label, brief, outcome: isCancelled(e) ? "✕ 已取消" : "✕ 失败" } }; }
    }
    if (name === "find_references") {
      const label = "找参考文献", brief = (args.query || "当前论文");
      try { const list = await this.scholarReferences(state, args.query, sig);
        return { output: JSON.stringify(list), render: { label, brief, outcome: "→ " + list.length + " 条", bodyText: this._fmtPaperList(list) } };
      } catch (e) { return { output: JSON.stringify({ error: isCancelled(e) ? "已取消" : String(e.message || e) }), render: { label, brief, outcome: isCancelled(e) ? "✕ 已取消" : "✕ 失败" } }; }
    }
    if (name === "related_papers") {
      const label = "相关论文", brief = (args.query || "当前论文");
      try { const r = await this.scholarRelated(state, args.query, sig);
        const body = "【相关】\n" + this._fmtPaperList(r.related) + "\n\n【后续引用】\n" + this._fmtPaperList(r.citedBy);
        return { output: JSON.stringify(r), render: { label, brief, outcome: "→ " + (r.related.length + r.citedBy.length) + " 条", bodyText: body } };
      } catch (e) { return { output: JSON.stringify({ error: isCancelled(e) ? "已取消" : String(e.message || e) }), render: { label, brief, outcome: isCancelled(e) ? "✕ 已取消" : "✕ 失败" } }; }
    }
    if (name === "finish") return { output: JSON.stringify({ ok: true }), render: { label: "完成", outcome: "✓" }, finish: true };
    return { output: JSON.stringify({ error: "unknown tool " + name }), render: { label: name, outcome: "✕ 未知工具" } };
  },

  _urlHost(u) { try { return new URL(u).host; } catch (e) { return (u || "").slice(0, 40); } },

  // Google search via Serper (serper.dev). Needs the serperKey pref.
  async webSearch(query, num, abortSignal) {
    const key = (this.getPref("serperKey") || "").trim();
    if (!key) throw new Error("未配置 Serper API Key（设置 → AI Reader）。");
    const n = Math.max(1, Math.min(10, parseInt(num, 10) || 6));
    const resp = await this._fetchLLM("https://google.serper.dev/search",
      { method: "POST", headers: { "X-API-KEY": key, "Content-Type": "application/json" }, body: JSON.stringify({ q: query, num: n }) },
      { timeoutMs: 20000, retries: 1, abortSignal });
    const raw = await resp.text();
    if (!resp.ok) throw new Error("Serper " + resp.status + "：" + raw.slice(0, 200));
    const data = this._parseOrThrow(raw);
    const out = [];
    if (data.answerBox && (data.answerBox.answer || data.answerBox.snippet)) out.push({ title: data.answerBox.title || "Answer", link: data.answerBox.link || "", snippet: data.answerBox.answer || data.answerBox.snippet });
    for (const r of (data.organic || [])) { out.push({ title: r.title || "", link: r.link || "", snippet: r.snippet || "" }); if (out.length >= n) break; }
    return out;
  },

  // SSRF guard: reject loopback, link-local, RFC1918/ULA, CGNAT, RFC2544
  // (Clash/Mihomo TUN fake-IP 198.18.0.0/15), cloud metadata, IPv6 embedded-IPv4
  // & multicast ranges, and local Zotero endpoints (127.0.0.1:23119).
  _isPrivateIPv4Octets(a, b, c, d, opts) {
    if (a < 0 || a > 255 || b < 0 || b > 255 || c < 0 || c > 255 || d < 0 || d > 255) return true;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 0 && c === 0) return true; // IETF protocol assignments
    if (a === 192 && b === 168) return true;
    // RFC 2544 (198.18.0.0/15): always reject literal URLs and TUN gateway
    // (.0.1 / .0.2); when allowTunFakeIP is set (DNS result of a public domain
    // under Clash/Mihomo TUN Fake-IP mode), allow non-gateway Fake-IP addresses.
    if (a === 198 && (b === 18 || b === 19)) {
      if (!(opts && opts.allowTunFakeIP) || (b === 18 && c === 0 && (d === 1 || d === 2))) return true;
    }
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast / reserved
    return false;
  },
  _parseIPv6Words(ip) {
    if (ip.includes("%")) return null; // zone ID → always treat as local/unsafe
    let s = ip.toLowerCase();
    // Handle trailing dotted IPv4 (e.g. ::ffff:127.0.0.1 or ::127.0.0.1)
    const lastColon = s.lastIndexOf(":");
    const tail = s.slice(lastColon + 1);
    if (tail.includes(".")) {
      const m4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(tail);
      if (!m4) return null;
      const o = [+m4[1], +m4[2], +m4[3], +m4[4]];
      if (o.some((x) => x > 255)) return null;
      s = s.slice(0, lastColon + 1) + ((o[0] << 8) | o[1]).toString(16) + ":" + ((o[2] << 8) | o[3]).toString(16);
    }
    const halves = s.split("::");
    if (halves.length > 2) return null;
    const left = halves[0] ? halves[0].split(":") : [];
    const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
    if (halves.length === 1 && left.length !== 8) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 0) return null;
    const parts = halves.length === 2 ? left.concat(new Array(missing).fill("0"), right) : left;
    const words = [];
    for (const p of parts) {
      if (!/^[0-9a-f]{1,4}$/.test(p)) return null;
      words.push(parseInt(p, 16));
    }
    return words.length === 8 ? words : null;
  },
  _isPrivateHost(host, opts) {
    let h = String(host || "").toLowerCase().trim();
    if (!h) return true;
    if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
    h = h.replace(/\.+$/, ""); // strip ALL trailing dots (prevents `localhost..` bypass)
    if (!h) return true;
    if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") ||
        h === "ip6-localhost" || h === "ip6-loopback" || h === "0.0.0.0" || h === "::" || h === "::1") return true;
    // Reject bare integer, hex, or shorthand IPv4 literals (e.g. 2130706433, 0x7f000001, 127.1)
    if (/^\d+$/.test(h) || /^0x[0-9a-f]+$/i.test(h) || /^\d+(?:\.\d+){1,2}$/.test(h)) return true;
    const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
    if (v4) {
      // Reject leading zeros (octal ambiguity like 0177.0.0.1)
      for (let i = 1; i <= 4; i++) if (v4[i].length > 1 && v4[i][0] === "0") return true;
      return this._isPrivateIPv4Octets(+v4[1], +v4[2], +v4[3], +v4[4], opts);
    }
    if (h.includes(":")) {
      const w = this._parseIPv6Words(h);
      if (!w) return true; // malformed or zone-ID IPv6 → fail closed
      const allZero6 = w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0;
      const allZero5 = w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0;
      if (allZero6 && w[6] === 0 && (w[7] === 0 || w[7] === 1)) return true; // :: and ::1
      if ((w[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
      if ((w[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
      if ((w[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
      if (w[0] === 0x0100 && w[1] === 0 && w[2] === 0 && w[3] === 0) return true; // 100::/64 discard
      if (w[0] === 0x2001 && (w[1] === 0x0000 || w[1] === 0x0db8)) return true; // Teredo / documentation
      if (w[0] === 0x0064 && w[1] === 0xff9b && w[2] === 0x0001) return true; // RFC 8215 local-use NAT64 64:ff9b:1::/48 (unconditionally non-global)
      // Embedded IPv4 checks: ::/96 (IPv4-compatible), ::ffff:0:0/96 (IPv4-mapped),
      // ::ffff:0:0:0/96 (translated), 64:ff9b::/96 (well-known NAT64)
      if (allZero6 || (allZero5 && w[5] === 0xffff) ||
          (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0xffff && w[5] === 0) ||
          (w[0] === 0x0064 && w[1] === 0xff9b && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0)) {
        return this._isPrivateIPv4Octets((w[6] >> 8) & 0xff, w[6] & 0xff, (w[7] >> 8) & 0xff, w[7] & 0xff, opts);
      }
      // 6to4 (2002::/16): embedded IPv4 in words 1..2
      if (w[0] === 0x2002) {
        return this._isPrivateIPv4Octets((w[1] >> 8) & 0xff, w[1] & 0xff, (w[2] >> 8) & 0xff, w[2] & 0xff, opts);
      }
      return false;
    }
    return false;
  },
  _assertPublicURL(rawUrl) {
    let u;
    try { u = new URL(String(rawUrl || "").trim()); } catch (e) { throw new Error("非法 URL：" + rawUrl); }
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("仅允许 http(s) 协议");
    if (u.username || u.password) throw new Error("禁止包含认证信息的 URL");
    if (/\.\.+$/ .test(u.hostname)) throw new Error("非法主机名：" + u.hostname);
    if (this._isPrivateHost(u.hostname)) throw new Error("已拦截本机/内网地址：" + u.hostname);
    return u.toString();
  },
  // Best-effort Gecko DNS resolution check so domains pointing to 127.0.0.1 /
  // RFC1918 (e.g. localtest.me, *.nip.io) are rejected before connecting.
  // Bounded by a 5s timeout and cancellable via abortSignal.
  async _checkDnsPublic(hostname, abortSignal) {
    const cleanHost = String(hostname || "").replace(/\.$/, "");
    if (!cleanHost || cleanHost.includes(":") || /^\d+\.\d+\.\d+\.\d+$/.test(cleanHost)) return;
    if (typeof Services === "undefined" || !Services || !Services.dns || typeof Services.dns.asyncResolve !== "function") return;
    if (abortSignal && abortSignal.aborted) { const e = new Error("已取消"); e._cancelled = true; throw e; }
    const ips = await new Promise((resolve, reject) => {
      let done = false, req = null, timer = null;
      const cleanup = () => {
        if (timer != null) { try { clearTimeout(timer); } catch (e) {} timer = null; }
        if (abortSignal && onAbort) { try { abortSignal.removeEventListener("abort", onAbort); } catch (e) {} }
      };
      const fin = (arr) => { if (!done) { done = true; cleanup(); resolve(arr || []); } };
      const cancelReq = () => {
        try { if (req && typeof req.cancel === "function") req.cancel((typeof Cr !== "undefined" && Cr.NS_ERROR_ABORT) || 0x80004004); } catch (e) {}
      };
      const onAbort = () => {
        if (!done) { done = true; cleanup(); cancelReq(); const e = new Error("已取消"); e._cancelled = true; reject(e); }
      };
      if (abortSignal) {
        try { abortSignal.addEventListener("abort", onAbort, { once: true }); } catch (e) {}
      }
      try { timer = setTimeout(() => { cancelReq(); fin([]); }, 5000); } catch (e) {}
      const listener = {
        onLookupComplete(_req, record, _status) {
          const out = [];
          try {
            if (record) {
              if (typeof record.QueryInterface === "function" && typeof Ci !== "undefined" && Ci.nsIDNSAddrRecord) {
                try { record = record.QueryInterface(Ci.nsIDNSAddrRecord); } catch (e) {}
              }
              while (record.hasMore && record.hasMore()) { out.push(record.getNextAddrAsString()); }
            }
          } catch (e) {}
          fin(out);
        },
      };
      try {
        const mainThread = Services.tm && Services.tm.currentThread;
        req = Services.dns.asyncResolve(cleanHost, Services.dns.RESOLVE_TYPE_DEFAULT || 0, 0, null, listener, mainThread || null, {});
      } catch (e) {
        try { req = Services.dns.asyncResolve(cleanHost, 0, listener, Services.tm && Services.tm.currentThread, {}); } catch (e2) { fin([]); }
      }
    });
    for (const ip of ips) {
      if (this._isPrivateHost(ip, { allowTunFakeIP: true })) {
        throw new Error("已拦截解析至本机/内网的域名：" + cleanHost + " (" + ip + ")");
      }
    }
  },
  _cancelBodySafe(bodyOrReader) {
    try {
      if (bodyOrReader && typeof bodyOrReader.cancel === "function") {
        Promise.resolve(bodyOrReader.cancel()).catch(() => {});
      }
    } catch (e) {}
  },

  // Gecko-native channel fetch with pre-connect per-hop redirect SSRF validation
  // (nsIChannelEventSink.asyncOnChannelRedirect) + post-connect remoteAddress
  // check (defeats blind redirect SSRF and TTL=0 DNS Rebinding).
  _webFetchGecko(startUrl, abortSignal) {
    const MAX_BYTES = 2 * 1024 * 1024;
    const self = this;
    return new Promise((resolve, reject) => {
      let finished = false, activeChan = null, hops = 0, timer = null;
      let ctype = "", mime = "", dec = null, seen = 0, chunks = "";
      const abortCode = (typeof Cr !== "undefined" && Cr.NS_ERROR_ABORT) || 0x80004004;
      const cleanup = () => {
        if (timer != null) { try { clearTimeout(timer); } catch (e) {} timer = null; }
        if (abortSignal && onAbort) { try { abortSignal.removeEventListener("abort", onAbort); } catch (e) {} }
      };
      const fail = (err) => {
        if (finished) return;
        finished = true; cleanup();
        try { if (activeChan) activeChan.cancel(abortCode); } catch (e) {}
        reject(err);
      };
      const ok = (val) => { if (!finished) { finished = true; cleanup(); resolve(val); } };
      const onAbort = () => { const e = new Error("已取消"); e._cancelled = true; fail(e); };
      if (abortSignal) {
        if (abortSignal.aborted) { onAbort(); return; }
        try { abortSignal.addEventListener("abort", onAbort, { once: true }); } catch (e) {}
      }
      try { timer = setTimeout(() => fail(new Error("抓取网页超时")), 25000); } catch (e) {}

      try {
        const uri = Services.io.newURI(startUrl);
        const chan = Services.io.newChannelFromURI(
          uri, null,
          Services.scriptSecurityManager.getSystemPrincipal(),
          null,
          Ci.nsILoadInfo.SEC_ALLOW_CROSS_ORIGIN_SEC_CONTEXT_IS_NULL,
          Ci.nsIContentPolicy.TYPE_OTHER
        ).QueryInterface(Ci.nsIHttpChannel);
        activeChan = chan;
        // Strip site cookies & HTTP auth (keeps Proxy-Authorization intact) so
        // untrusted web_fetch calls never leak Zotero cookies or pollute Cookie Jar.
        if (Ci.nsIRequest && Ci.nsIRequest.LOAD_ANONYMOUS) chan.loadFlags |= Ci.nsIRequest.LOAD_ANONYMOUS;
        chan.setRequestHeader("User-Agent", "Mozilla/5.0 (ZoteroAIReader)", false);
        chan.setRequestHeader("Accept", "text/html,application/xhtml+xml,text/plain,*/*", false);

        // Verify EVERY redirect target BEFORE Gecko opens a socket to it.
        chan.notificationCallbacks = {
          QueryInterface: ChromeUtils.generateQI ? ChromeUtils.generateQI(["nsIInterfaceRequestor", "nsIChannelEventSink"]) : function () { return this; },
          getInterface(iid) { if (iid.equals(Ci.nsIChannelEventSink)) return this; throw Components.Exception("", Cr.NS_ERROR_NO_INTERFACE); },
          asyncOnChannelRedirect(_oldChan, newChan, _flags, callback) {
            let cbCalled = false;
            const reply = (code) => {
              if (cbCalled) return;
              cbCalled = true;
              try { callback.onRedirectVerifyCallback(code); } catch (e) {}
            };
            if (finished) { reply(abortCode); return; }
            hops++;
            if (hops > 5) {
              reply(abortCode);
              fail(new Error("重定向次数过多"));
              return;
            }
            const nextSpec = newChan && newChan.URI && newChan.URI.spec;
            Promise.resolve().then(async () => {
              const valid = self._assertPublicURL(nextSpec);
              await self._checkDnsPublic(new URL(valid).hostname, abortSignal);
              if (finished || (abortSignal && abortSignal.aborted)) {
                reply(abortCode);
                return;
              }
              activeChan = newChan;
              if (Ci.nsIRequest && Ci.nsIRequest.LOAD_ANONYMOUS) {
                try { newChan.loadFlags |= Ci.nsIRequest.LOAD_ANONYMOUS; } catch (e) {}
              }
              reply(Cr.NS_OK);
            }).catch((err) => {
              reply(abortCode);
              fail(err);
            });
          },
        };

        const binStream = Components.classes["@mozilla.org/binaryinputstream;1"].createInstance(Ci.nsIBinaryInputStream);
        chan.asyncOpen({
          onStartRequest(req) {
            if (finished) return;
            try {
              const http = req.QueryInterface(Ci.nsIHttpChannel);
              // Verify actual peer IP on direct connections (defeats TTL=0 DNS Rebinding).
              // When going through a system/campus HTTP/SOCKS proxy (e.g. Clash 127.0.0.1:7890),
              // remoteAddress is the proxy's IP, not the destination server's IP — skip peer check
              // since every hop's URL & DNS were already validated pre-connect.
              let proxied = false;
              try {
                if (Ci.nsIProxiedChannel) {
                  const pi = req.QueryInterface(Ci.nsIProxiedChannel).proxyInfo;
                  proxied = !!(pi && pi.type && pi.type !== "direct");
                }
              } catch (e) {}
              if (!proxied) {
                try {
                  const internal = req.QueryInterface(Ci.nsIHttpChannelInternal);
                  const peer = internal && internal.remoteAddress;
                  if (peer && self._isPrivateHost(peer, { allowTunFakeIP: true })) {
                    fail(new Error("已拦截本机/内网目标 IP：" + peer));
                    return;
                  }
                } catch (e) {}
              }
              if (http.URI && http.URI.spec) self._assertPublicURL(http.URI.spec);
              if (http.responseStatus < 200 || http.responseStatus >= 300) {
                fail(new Error("HTTP " + http.responseStatus));
                return;
              }
              try { ctype = http.getResponseHeader("Content-Type") || ""; } catch (e) { ctype = ""; }
              mime = ctype.split(";")[0].trim().toLowerCase();
              const isTextual = !mime || mime.startsWith("text/") || mime === "application/json" ||
                mime === "application/xml" || mime === "application/xhtml+xml" || /\+(?:json|xml)$/.test(mime);
              if (!isTextual) { fail(new Error("不支持的非文本内容类型：" + mime)); return; }
              const cm = /charset\s*=\s*["']?([^\s;"']+)/i.exec(ctype);
              try { dec = new TextDecoder(cm ? cm[1] : "utf-8", { fatal: false }); }
              catch (e) { dec = new TextDecoder("utf-8", { fatal: false }); }
            } catch (e) { fail(e); }
          },
          onDataAvailable(_req, inputStream, _offset, count) {
            if (finished || count <= 0) return;
            try {
              binStream.setInputStream(inputStream);
              const take = Math.min(count, MAX_BYTES - seen);
              if (take > 0) {
                const arr = new Uint8Array(take);
                binStream.readArrayBuffer(take, arr.buffer);
                seen += take;
                chunks += dec.decode(arr, { stream: true });
              }
              if (count > take) {
                try { activeChan.cancel(abortCode); } catch (e) {}
              }
            } catch (e) { fail(e); }
          },
          onStopRequest(_req, statusCode) {
            if (finished) return;
            if (abortSignal && abortSignal.aborted) { onAbort(); return; }
            const okStatus = (typeof Components !== "undefined" && Components.isSuccessCode) ? Components.isSuccessCode(statusCode) : (statusCode === 0);
            if (!okStatus && seen < MAX_BYTES) { fail(new Error("抓取失败（0x" + (statusCode >>> 0).toString(16) + "）")); return; }
            try {
              chunks += dec ? dec.decode() : "";
              const clean = chunks.replace(/\u0000/g, "").slice(0, MAX_BYTES);
              if (mime === "application/json" || /\+json$/.test(mime)) ok({ title: "", text: clean.slice(0, 16000) });
              else ok(self._htmlToText(clean));
            } catch (e) { fail(e); }
          },
        });
      } catch (e) { fail(e); }
    });
  },

  // Fetch a public web page and reduce it to readable plain text.
  // In real Zotero (Gecko), uses _webFetchGecko (nsIChannel + per-hop redirect
  // SSRF validation + remoteAddress DNS-rebinding check). In non-Gecko / Node
  // environments, falls back to _fetchLLM with full URL + DNS + MIME + abort checks.
  async webFetch(url, abortSignal) {
    let cur = this._assertPublicURL(url);
    await this._checkDnsPublic(new URL(cur).hostname, abortSignal);
    if (typeof Services !== "undefined" && Services && Services.io && typeof Services.io.newChannelFromURI === "function" &&
        typeof Ci !== "undefined" && Ci.nsIChannelEventSink && typeof Components !== "undefined" && Components.classes &&
        typeof ChromeUtils !== "undefined") {
      return await this._webFetchGecko(cur, abortSignal);
    }
    let resp = null;
    for (let hop = 0; hop < 5; hop++) {
      resp = await this._fetchLLM(cur, {
        method: "GET",
        headers: { "User-Agent": "Mozilla/5.0 (ZoteroAIReader)", "Accept": "text/html,application/xhtml+xml,text/plain,*/*" },
      }, { timeoutMs: 25000, retries: 1, abortSignal });
      if (resp && (resp.status === 301 || resp.status === 302 || resp.status === 303 || resp.status === 307 || resp.status === 308)) {
        const loc = resp.headers && resp.headers.get && resp.headers.get("location");
        this._cancelBodySafe(resp.body);
        if (!loc) throw new Error("HTTP " + resp.status);
        cur = this._assertPublicURL(new URL(loc, cur).toString());
        await this._checkDnsPublic(new URL(cur).hostname, abortSignal);
        if (hop === 4) throw new Error("重定向次数过多");
        continue;
      }
      break;
    }
    if (resp && resp.url) {
      try {
        const finalUrl = this._assertPublicURL(resp.url);
        await this._checkDnsPublic(new URL(finalUrl).hostname, abortSignal);
      } catch (e) { this._cancelBodySafe(resp.body); throw e; }
    }
    if (!resp.ok) { this._cancelBodySafe(resp.body); throw new Error("HTTP " + resp.status); }
    const ctype = (resp.headers && resp.headers.get && resp.headers.get("content-type")) || "";
    const mime = ctype.split(";")[0].trim().toLowerCase();
    const isTextual = !mime || mime.startsWith("text/") || mime === "application/json" ||
      mime === "application/xml" || mime === "application/xhtml+xml" || /\+(?:json|xml)$/.test(mime);
    if (!isTextual) {
      this._cancelBodySafe(resp.body);
      throw new Error("不支持的非文本内容类型：" + mime);
    }
    const MAX_BYTES = 2 * 1024 * 1024;
    const cm = /charset\s*=\s*["']?([^\s;"']+)/i.exec(ctype);
    let dec;
    try { dec = new TextDecoder(cm ? cm[1] : "utf-8", { fatal: false }); }
    catch (e) { dec = new TextDecoder("utf-8", { fatal: false }); }
    let body = "";
    if (resp.body && typeof resp.body.getReader === "function") {
      const reader = resp.body.getReader();
      let seen = 0;
      const onAbort = () => this._cancelBodySafe(reader);
      if (abortSignal) {
        if (abortSignal.aborted) { onAbort(); const e = new Error("已取消"); e._cancelled = true; throw e; }
        try { abortSignal.addEventListener("abort", onAbort, { once: true }); } catch (e) {}
      }
      try {
        while (true) {
          if (abortSignal && abortSignal.aborted) { this._cancelBodySafe(reader); const e = new Error("已取消"); e._cancelled = true; throw e; }
          const { done, value } = await reader.read();
          // Re-check right after read(): reader.cancel() resolves {done:true}
          // per WHATWG Streams spec and must NOT be mistaken for normal EOF.
          if (abortSignal && abortSignal.aborted) { const e = new Error("已取消"); e._cancelled = true; throw e; }
          if (done) break;
          if (value && value.byteLength) {
            const take = Math.min(value.byteLength, MAX_BYTES - seen);
            const slice = take < value.byteLength ? value.subarray(0, take) : value;
            seen += slice.byteLength;
            body += dec.decode(slice, { stream: true });
            if (seen >= MAX_BYTES) { this._cancelBodySafe(reader); break; }
          }
        }
        body += dec.decode();
      } finally {
        if (abortSignal) { try { abortSignal.removeEventListener("abort", onAbort); } catch (e) {} }
        try { reader.releaseLock(); } catch (e) {}
      }
    } else {
      const clen = parseInt((resp.headers && resp.headers.get && resp.headers.get("content-length")) || "0", 10);
      if (clen > MAX_BYTES * 2) throw new Error("页面体积过大（" + Math.round(clen / 1048576) + "MB）");
      body = (await resp.text()).slice(0, MAX_BYTES);
    }
    if (abortSignal && abortSignal.aborted) { const e = new Error("已取消"); e._cancelled = true; throw e; }
    body = body.replace(/\u0000/g, "");
    if (body.length > MAX_BYTES) body = body.slice(0, MAX_BYTES);
    if (mime === "application/json" || /\+json$/.test(mime)) return { title: "", text: body.slice(0, 16000) };
    return this._htmlToText(body);
  },

  _safeCodePoint(cp) {
    if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) return "\uFFFD";
    try { return String.fromCodePoint(cp); } catch (e) { return "\uFFFD"; }
  },
  _decodeEntities(s) {
    // Single-pass decode of named, hex, and decimal entities (prevents double-
    // decoding sequences like `&#x26;#60;` or `&amp;lt;` and avoids N intermediate strings).
    const MAP = { nbsp: " ", lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
    return String(s || "").replace(/&(?:(nbsp|lt|gt|quot|apos|amp)|#x([0-9a-f]+)|#(\d+));/gi, (_m, name, hex, dec) =>
      name ? MAP[name.toLowerCase()] : this._safeCodePoint(hex ? parseInt(hex, 16) : parseInt(dec, 10))
    );
  },
  // Strip scripts/styles/markup and collapse whitespace into readable text.
  // Uses inert DOMParser in Gecko (O(N), zero regex backtracking); falls back
  // to linear backreference-free regexes in headless/Node environments.
  _htmlToText(html, maxLen) {
    const cap = maxLen != null ? maxLen : 16000;
    const raw = String(html || "").replace(/\u0000/g, "");
    const win = (typeof Zotero !== "undefined" && Zotero.getMainWindow) ? Zotero.getMainWindow() : null;
    const DP = (win && win.DOMParser) || (typeof DOMParser === "function" ? DOMParser : null);
    if (DP) {
      try {
        const doc = new DP().parseFromString(raw, "text/html");
        const title = String((doc && doc.title) || "").replace(/\s+/g, " ").trim().slice(0, 500);
        if (doc && doc.body) {
          doc.querySelectorAll("script,style,noscript,svg,head,nav,footer,header,form,aside").forEach((n) => n.remove());
          const BLOCKS = new Set(["P", "DIV", "LI", "TR", "H1", "H2", "H3", "H4", "H5", "H6", "SECTION", "ARTICLE", "BLOCKQUOTE", "PRE"]);
          const parts = [];
          const walk = (node) => {
            if (!node) return;
            if (node.nodeType === 3) { parts.push(node.nodeValue || ""); return; }
            if (node.nodeType !== 1) return;
            const tn = String(node.tagName || "").toUpperCase();
            if (tn === "BR") { parts.push("\n"); return; }
            if (tn === "LI") parts.push("• ");
            for (let c = node.firstChild; c; c = c.nextSibling) walk(c);
            if (BLOCKS.has(tn)) parts.push("\n");
          };
          walk(doc.body);
          let txt = parts.join("").replace(/\u0000/g, "").replace(/[ \t\u00a0]+/g, " ").replace(/\n{3,}/g, "\n\n").replace(/^\s+|\s+$/gm, "").trim();
          return { title, text: cap > 0 ? txt.slice(0, cap) : txt };
        }
      } catch (e) {}
    }
    let s = raw;
    const tm = s.match(/<title\b[^>]*>([^<]{0,2000})<\/title\s*>/i);
    const title = tm ? this._decodeEntities(tm[1].replace(/\s+/g, " ").trim()).slice(0, 500) : "";
    s = s.replace(/<!--[\s\S]*?-->/g, " ");
    // Linear per-tag removal with NO `\1` backreference (eliminates O(N^2) ReDoS
    // on unclosed tags) and EOF termination for truncated `<script>`/`<style>`.
    for (const tag of ["script", "style", "noscript", "svg", "head"]) {
      s = s.replace(new RegExp("<" + tag + "\\b[^>]*>[\\s\\S]*?(?:<\\/" + tag + "\\s*>|$)", "gi"), " ");
    }
    for (const tag of ["nav", "footer", "header", "form", "aside"]) {
      s = s.replace(new RegExp("<" + tag + "\\b[^>]*>(?:(?!<" + tag + "\\b)[\\s\\S])*?<\\/" + tag + "\\s*>", "gi"), " ");
    }
    s = s.replace(/<br\s*\/?>/gi, "\n");
    s = s.replace(/<\/(p|div|li|tr|h[1-6]|section|article)>/gi, "\n");
    s = s.replace(/<li[^>]*>/gi, "• ");
    s = s.replace(/<[^>]+>/g, " ");
    s = this._decodeEntities(s);
    s = s.replace(/\u0000/g, "").replace(/[ \t\u00a0]+/g, " ").replace(/\n{3,}/g, "\n\n").replace(/^\s+|\s+$/gm, "").trim();
    return { title, text: cap > 0 ? s.slice(0, cap) : s };
  },

  // ---- scholarly discovery (references + related work) via free APIs ----
  // Semantic Scholar (keyless) for the citation graph; Google Scholar via the
  // user's existing Serper key for keyword search. Results are kept small and
  // errors are soft (S2's anonymous pool throttles under load) so the model can
  // fall back instead of hard-failing.
  _scholarCache(key) { if (!this._scholarStore) this._scholarStore = new Map(); let v = this._lruGet(this._scholarStore, key); if (!v) { v = {}; this._lruSet(this._scholarStore, key, v, 50); } return v; },
  _s2Fields: "title,authors,year,venue,citationCount,externalIds,url",
  _currentPaperMeta(state) {
    let it = state && state.item;
    try { if (it && it.isAttachment && it.isAttachment() && it.parentItem) it = it.parentItem; } catch (e) {}
    const get = (f) => { try { return (it && it.getField && it.getField(f)) || ""; } catch (e) { return ""; } };
    const title = get("title");
    const doi = (get("DOI") || "").trim();
    const am = /arxiv[:/ ]?\s*(\d{4}\.\d{4,5})/i.exec((get("extra") || "") + " " + (get("url") || ""));
    return { title, doi, arxiv: am ? am[1] : "" };
  },
  async _s2Get(path, abortSignal) {
    const resp = await this._fetchLLM("https://api.semanticscholar.org" + path, { method: "GET", headers: { Accept: "application/json" } }, { timeoutMs: 20000, retries: 1, abortSignal });
    if (resp.status === 429 || resp.status === 503) throw new Error("Semantic Scholar 暂时限流，稍后再试");
    if (!resp.ok) throw new Error("Semantic Scholar HTTP " + resp.status);
    return this._parseOrThrow(await resp.text());
  },
  _normS2(p) {
    if (!p) return null;
    const ids = p.externalIds || {};
    return { title: p.title || "(无标题)", authors: (p.authors || []).map((a) => a && a.name).filter(Boolean), year: p.year || null, venue: p.venue || "", citations: p.citationCount != null ? p.citationCount : null, doi: ids.DOI || "", arxiv: ids.ArXiv || "", url: (ids.ArXiv ? "https://arxiv.org/abs/" + ids.ArXiv : (p.url || (ids.DOI ? "https://doi.org/" + ids.DOI : ""))), abstract: p.abstract || "" };
  },
  // Turn a query/DOI/arXiv into an id the S2 graph endpoints accept (DOI:… /
  // ARXIV:… pass straight through; a title is matched to its paperId).
  async _s2ResolveId(q, abortSignal) {
    q = (q || "").trim();
    if (/^10\.\d{4,9}\//.test(q) || /doi\.org\//i.test(q)) return "DOI:" + q.replace(/^.*doi\.org\//i, "").trim();
    const am = /(\d{4}\.\d{4,5})(v\d+)?$/.exec(q);
    if (/arxiv/i.test(q) && am) return "ARXIV:" + am[1];
    const j = await this._s2Get("/graph/v1/paper/search/match?query=" + encodeURIComponent(q) + "&fields=title", abortSignal);
    const hit = j && j.data && j.data[0];
    if (!hit || !hit.paperId) throw new Error("没有找到匹配的论文：" + q);
    return hit.paperId;
  },
  async _paperIdFor(state, query, abortSignal) {
    const q = (query || "").trim();
    if (q) return await this._s2ResolveId(q, abortSignal);
    const key = state && state.attachment && state.attachment.key;
    const cache = key ? this._scholarCache(key) : {};
    if (cache.id) return cache.id;
    if (cache.idPromise) return await cache.idPromise;
    const meta = this._currentPaperMeta(state);
    const seed = meta.doi || (meta.arxiv ? "arxiv:" + meta.arxiv : meta.title);
    if (!seed) throw new Error("无法确定当前论文（缺少标题/DOI）");
    const p = this._s2ResolveId(seed, abortSignal).then((id) => {
      if (key) { cache.id = id; delete cache.idPromise; }
      return id;
    }, (e) => {
      if (key) delete cache.idPromise;
      throw e;
    });
    if (key) cache.idPromise = p;
    return await p;
  },
  async _scholarSearchSerper(query, num, abortSignal) {
    const key = (this.getPref("serperKey") || "").trim();
    if (!key) throw new Error("未配置 Serper Key");
    const n = Math.max(1, Math.min(20, num || 10));
    const resp = await this._fetchLLM("https://google.serper.dev/scholar", { method: "POST", headers: { "X-API-KEY": key, "Content-Type": "application/json" }, body: JSON.stringify({ q: query, num: n }) }, { timeoutMs: 20000, retries: 1, abortSignal });
    if (!resp.ok) throw new Error("Serper HTTP " + resp.status);
    const data = this._parseOrThrow(await resp.text());
    return (data.organic || []).map((r) => ({ title: r.title || "", url: r.link || "", year: r.year || null, citations: r.citedBy != null ? r.citedBy : null, pdf: r.pdfUrl || "", info: r.publicationInfo || "", abstract: r.snippet || "", authors: [] }));
  },
  async scholarLookup(state, query, abortSignal) {
    const q = (query || "").trim() || this._currentPaperMeta(state).title;
    if (!q) throw new Error("没有可查的论文（请给标题/DOI/arXiv，或先选中一篇论文）");
    const hasKey = !!(this.getPref("serperKey") || "").trim();
    const isId = /^10\.\d{4,9}\//.test(q) || /arxiv/i.test(q);
    if (hasKey && !isId) return { source: "scholar", results: await this._scholarSearchSerper(q, 8, abortSignal) };
    const j = await this._s2Get("/graph/v1/paper/search?query=" + encodeURIComponent(q) + "&limit=8&fields=" + this._s2Fields + ",abstract", abortSignal);
    return { source: "s2", results: (j.data || []).map((p) => this._normS2(p)).filter(Boolean) };
  },
  async scholarReferences(state, query, abortSignal) {
    const id = await this._paperIdFor(state, query, abortSignal);
    const j = await this._s2Get("/graph/v1/paper/" + encodeURIComponent(id) + "/references?limit=25&fields=" + this._s2Fields, abortSignal);
    return (j.data || []).map((d) => this._normS2(d.citedPaper)).filter(Boolean);
  },
  async scholarRelated(state, query, abortSignal) {
    const id = await this._paperIdFor(state, query, abortSignal);
    if (abortSignal && abortSignal.aborted) { const e = new Error("已取消"); e._cancelled = true; throw e; }
    const [rRes, cRes] = await Promise.allSettled([
      this._s2Get("/recommendations/v1/papers/forpaper/" + encodeURIComponent(id) + "?limit=12&fields=" + this._s2Fields, abortSignal),
      this._s2Get("/graph/v1/paper/" + encodeURIComponent(id) + "/citations?limit=15&fields=" + this._s2Fields, abortSignal),
    ]);
    if (abortSignal && abortSignal.aborted) { const e = new Error("已取消"); e._cancelled = true; throw e; }
    let related = [], citedBy = [];
    if (rRes.status === "fulfilled") related = (rRes.value.recommendedPapers || []).map((p) => this._normS2(p)).filter(Boolean);
    else this.log("related recs: " + rRes.reason);
    if (cRes.status === "fulfilled") citedBy = (cRes.value.data || []).map((d) => this._normS2(d.citingPaper)).filter(Boolean);
    else this.log("related cites: " + cRes.reason);
    if (!related.length && !citedBy.length) throw new Error("没有找到相关/后续论文");
    return { related, citedBy };
  },
  _fmtPaperList(list) {
    if (!list || !list.length) return "（无结果）";
    return list.slice(0, 15).map((p, i) => {
      const au = (p.authors || []).slice(0, 3).join(", ") + ((p.authors || []).length > 3 ? " 等" : "");
      const meta = [au, p.year, p.venue, p.info].filter(Boolean).join(" · ");
      const cite = p.citations != null ? "  被引 " + p.citations : "";
      const link = p.url || p.pdf || (p.doi ? "https://doi.org/" + p.doi : "");
      return (i + 1) + ". " + (p.title || "") + (meta ? "\n   " + meta : "") + cite + (link ? "\n   " + link : "");
    }).join("\n");
  },

});
