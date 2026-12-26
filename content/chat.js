/* chat.js — the conversational core: the continuous agentic conversation (live
 * message history, compaction, send/regenerate/retry flow), the multi-paper
 * compare "basket", and all persistence (block cache + chat history, local file
 * copy + the synced "AI Reader Chat Data" note). Loaded after aireader.js;
 * Object.assign onto the global AIReader — pure move out of aireader.js, no
 * behavior change. Methods still call this.* siblings in the core / other
 * modules (e.g. this.enhanceMessage in ui, this.callLLMStream in net).
 */

Object.assign(AIReader, {
  // ---- continuous agentic conversation (live message history + compaction) ----
  // A "real user" turn marks a round boundary. NB: Anthropic tool_result turns are
  // also role:"user" but their content is an array — those are NOT boundaries.
  _isUserTurn(m) { return m && m.role === "user" && typeof m.content === "string"; },
  _liveChars(messages) {
    let n = 0;
    for (const m of messages) { try { n += (typeof m.content === "string" ? m.content : JSON.stringify(m.content || m)).length; } catch (e) {} }
    return n;
  },
  // Rebuild the live history from the persisted text hist when it's missing, or
  // when the attachment / API format changed (tool-turn structure is format- and
  // session-specific, so we don't carry it across those).
  _ensureLive(state) {
    const key = state.attachment && state.attachment.key;
    const fmt = this._fmt();
    if (state.live && state.live.key === key && state.live.fmt === fmt) return;
    const hist = this._chatStore.get(key) || [];
    const messages = hist.filter((m) => m && m.role && typeof m.content === "string").map((m) => ({ role: m.role, content: m.content }));
    state.live = { key, fmt, messages };
  },
  // Regenerate: drop everything after (and including the assistant for) the last
  // real user turn, keeping that user turn so it can be answered again.
  _rollbackLiveToLastUser(state) {
    if (!state.live) return;
    const msgs = state.live.messages;
    let lastU = -1;
    for (let i = msgs.length - 1; i >= 0; i--) if (this._isUserTurn(msgs[i])) { lastU = i; break; }
    if (lastU >= 0) msgs.splice(lastU + 1); // keep the user turn, drop its answer + tool turns
  },
  // Compact the live history like an agent harness: summarise the oldest whole
  // rounds (prose + what was read/seen) into one note, keep the recent rounds
  // intact. Rounds are split on real user turns so tool_use/tool_result pairs
  // are never severed.
  async _compactLive(state, meta) {
    if (!state.live) return;
    const msgs = state.live.messages;
    const TRIGGER = 120000, KEEPCHARS = 60000;
    if (this._liveChars(msgs) < TRIGGER) return;
    // user-turn boundaries
    const bounds = [];
    for (let i = 0; i < msgs.length; i++) if (this._isUserTurn(msgs[i])) bounds.push(i);
    if (bounds.length < 2) return; // need at least one older + one recent round
    // find the earliest boundary such that the kept tail is under KEEPCHARS
    let cut = bounds[bounds.length - 1];
    for (let bi = bounds.length - 1; bi >= 1; bi--) {
      if (this._liveChars(msgs.slice(bounds[bi])) > KEEPCHARS) { cut = bounds[bi + 1] != null ? bounds[bi + 1] : cut; break; }
      cut = bounds[bi];
    }
    const older = msgs.slice(0, cut);
    if (!older.length) return;
    if (meta) this.setStatus(state, "整理上下文…", "busy");
    try {
      const sum = await this.callLLM([
        { role: "system", content: "把下面这段『阅读对话 + 工具读取』压缩成要点笔记，务必保留：已读过哪些章节及其关键内容与数据、已识读的图表结论、用户问过/关注的问题、已得出的结论。简洁中文、分条，便于后续继续引用，避免重复读取。" },
        { role: "user", content: this._turnsToText(older) },
      ]);
      const note = { role: "user", content: "【早期阅读与对话摘要（供连续参考，无需重复读取已覆盖的章节/图表）】\n" + (sum || "").trim() };
      state.live.messages = [note].concat(msgs.slice(cut));
    } catch (e) { this.log("live compact error: " + e); } // leave as-is on failure
  },
  // Flatten a slice of the live history (incl. tool turns, any API format) into
  // readable text for summarisation.
  _turnsToText(messages) {
    const out = [];
    for (const m of messages) {
      if (this._isUserTurn(m)) { out.push("用户：" + m.content); continue; }
      if (m.role === "assistant" && typeof m.content === "string") { if (m.content.trim()) out.push("助手：" + m.content); continue; }
      if (m.role === "tool") { out.push("（工具结果：" + String(m.content || "").slice(0, 1200) + "）"); continue; } // openai chat
      if (m.type === "function_call") { out.push("（调用 " + m.name + "）"); continue; } // responses
      if (m.type === "function_call_output") { out.push("（工具结果：" + String(m.output || "").slice(0, 1200) + "）"); continue; }
      if (Array.isArray(m.content)) { // anthropic blocks
        for (const b of m.content) {
          if (b.type === "text") out.push((m.role === "assistant" ? "助手：" : "") + (b.text || ""));
          else if (b.type === "tool_use") out.push("（调用 " + b.name + "）");
          else if (b.type === "tool_result") out.push("（工具结果：" + String(typeof b.content === "string" ? b.content : JSON.stringify(b.content)).slice(0, 1200) + "）");
        }
        continue;
      }
      if (m.role === "assistant" && typeof m.content === "string") out.push("助手：" + m.content);
    }
    return out.join("\n");
  },

  _regen(state, msg, question) {
    try { msg.remove(); } catch (e) {}
    const hist = this._chatStore.get(state.attachment.key) || [];
    if (hist.length && hist[hist.length - 1].role === "assistant") hist.pop();
    this._send(state, question, { skipUser: true, broad: false });
  },

  // A failed turn leaves the error bubble with a "重试" button. Re-run the same
  // question with the same options, cleaning up the failed turn first: nothing
  // was committed to hist (that happens only on success), and the live history
  // is rolled back so the model doesn't see the aborted attempt.
  _addRetry(state, errMsg, userMsg, text, opts) {
    try {
      const row = this._el(state.doc, "div", "aireader-actions");
      const btn = this._el(state.doc, "span", "aireader-action", "重试");
      btn.addEventListener("click", () => {
        if (state.streaming) return;
        try { errMsg.remove(); } catch (e) {}
        if (!opts.skipUser) {
          try { if (userMsg) userMsg.remove(); } catch (e) {}
        }
        // state.live was already rolled back cleanly in _send's catch block.
        this._send(state, text, opts);
      });
      row.appendChild(btn);
      errMsg.querySelector && errMsg.querySelector(".aireader-bubble") ? errMsg.querySelector(".aireader-bubble").appendChild(row) : errMsg.appendChild(row);
    } catch (e) { this.log("addRetry error: " + e); }
  },

  onChatSend(body, forcedText, opts) {
    const state = this._bodyState.get(body);
    if (!state || !state.attachment) return;
    const q = forcedText != null ? forcedText : (state.input.value || "").trim();
    if (!q) return;
    if (forcedText == null) state.input.value = "";
    opts = opts || { broad: false };
    // 跨论文 mode (toggle on + at least 2 papers once the current one is folded in).
    if (state.multiMode && this._basketList(state).length >= 2) opts = Object.assign({}, opts, { multi: true });
    return this._send(state, q, opts);
  },

  // Coalesced chat loader: shares one array instance across concurrent callers
  // for the same attachment, and respects clear epochs so an in-flight disk
  // read can never resurrect a conversation the user just cleared.
  _getChatEpoch(key) {
    return (this._chatEpochs && this._chatEpochs.get(key)) || 0;
  },
  _bumpChatEpoch(key) {
    this._chatEpochs = this._chatEpochs || new Map();
    this._chatEpochs.set(key, (this._chatEpochs.get(key) || 0) + 1);
    if (this._chatLoadInflight) this._chatLoadInflight.delete(key);
  },
  async _ensureChatLoaded(attachment, cacheEmpty) {
    const key = attachment && attachment.key;
    if (!key) return [];
    const hit = this._lruGet(this._chatStore, key);
    if (hit) return hit;
    this._chatEpochs = this._chatEpochs || new Map();
    this._chatLoadInflight = this._chatLoadInflight || new Map();
    const startEpoch = this._getChatEpoch(key);
    let entry = this._chatLoadInflight.get(key);
    if (!entry || entry.epoch !== startEpoch) {
      const p = Promise.resolve(this.loadChat(attachment))
        .catch(() => null)
        .finally(() => {
          const cur = this._chatLoadInflight.get(key);
          if (cur && cur.p === p) this._chatLoadInflight.delete(key);
        });
      entry = { p, epoch: startEpoch };
      this._chatLoadInflight.set(key, entry);
    }
    const loaded = (await entry.p) || [];
    // Re-check after await: another caller may have populated or cleared it.
    const existing = this._lruGet(this._chatStore, key);
    if (existing) return existing;
    const cleared = this._getChatEpoch(key) !== entry.epoch;
    const hist = cleared ? [] : loaded;
    if (cacheEmpty || hist.length) this._lruSet(this._chatStore, key, hist, 80);
    return hist;
  },

  async _send(state, text, opts) {
    opts = opts || {};
    if (!state || !state.attachment) return;
    if (!this.requireKey(state)) return;
    if (state.streaming) return;
    state.streaming = true; state.cancel = false; this.updateSendButton(state);
    let userMsg = null, msg = null, bubble = null;
    const meta = {};
    let liveStartLen = null;
    const rollbackCancelledLive = () => {
      if (!state.live) return;
      if (opts.skipUser) this._rollbackLiveToLastUser(state);
      else if (liveStartLen != null) state.live.messages.splice(liveStartLen);
    };
    try {
      const key = state.attachment.key;
      const hist = await this._ensureChatLoaded(state.attachment, true);
      userMsg = !opts.skipUser ? this.appendUserMsg(state, text) : null;
      const appended = this.appendAssistantMsg(state);
      msg = appended.msg; bubble = appended.bubble;
      bubble.classList.add("aireader-streaming");
      await this.ensureBlocks(state);
      // Do NOT call _compactHistory here — that mutates & truncates the saved
      // UI history. Live context size is managed non-destructively by
      // _compactLive below.
      const sumNote = this._histSummary.get(key);
      const deep = !!this._deepRead;
      if (this._isACP && this._isACP()) {
        this.setStatus(state, "生成中…", "busy");
        await this._sendACP(state, text, opts, { meta, hist, msg, bubble, userMsg, key, deep, sumNote });
        return;
      }
      let sys;
      if (opts.multi) {
        // Multi-paper mode: assemble retrieved excerpts from every paper in the
        // comparison basket. No single-paper agent tools (section/figure/highlight
        // are per-document); citations are textual (论文i · p页), not [B id] badges.
        this.setStatus(state, "正在整理多篇论文…", "busy");
        const mctx = await this._buildMultiContext(state, text);
        meta.ctxChars = mctx.length;
        sys = this._multiSystemPrompt(mctx, this._basketList(state).length) + this._skillDirective() + (sumNote ? "\n\n【早期对话要点】\n" + sumNote : "");
      } else {
        let ctx = opts.broad ? this.buildContextBounded(state.blocks) : this.buildRetrievedContext(state.blocks, text);
        if (opts.annos) {
          const ua = await this.getUserAnnotations(state.attachment);
          if (ua.length) ctx = "【用户在 PDF 中的高亮与批注】（按出现顺序，优先结合这些回答）：\n" + ua.join("\n") + "\n\n——\n\n论文正文：\n" + ctx;
          else this.setStatus(state, "这篇论文还没有你的高亮/批注。", "muted");
        }
        if (opts.withFigures) {
          this.setStatus(state, "正在识读图表…", "busy");
          try { const fd = await this._figureDigest(state, 2); if (fd) ctx = fd + "——\n\n论文正文：\n" + ctx; } catch (e) { this.log("withFigures: " + e); }
        }
        meta.ctxChars = ctx.length;
        const hasSerper = !!(this.getPref("serperKey") || "").trim();
        const webNote = (hasSerper
          ? "需要论文之外的背景、最新进展、术语或相关工作时，可用 web_search 联网搜索、web_fetch 抓取网页正文。"
          : "需要抓取某个网页正文时可用 web_fetch。");
        // What the tools can actually do is decided by the document's capabilities
        // (docreader) + whether we found sections — not guessed here. Position-less
        // docs (HTML/EPUB/snapshot) have no figure/highlight regions; the tool note
        // only advertises what's available so the model never calls a dead tool.
        const caps = this._docCaps(state.attachment);
        const hasSections = this._buildSections(state.blocks).length > 0;
        const scholarNote = "涉及参考文献、相关工作或后续研究时，可用 lookup_paper 查某篇论文、find_references 看本文引用了哪些工作、related_papers 找相关/后续论文（query 留空即当前论文）。";
        let toolNote;
        if (hasSections && caps.regions) {
          toolNote = "\n\n上面的论文正文可能是节选。你可以调用工具查阅更多内容：list_sections 看章节结构；read_section 读取某一章拿到每句 id；" +
            "list_figures 列出图表；view_figure 识读某张图/表的视觉内容" + (caps.annotate ? "；highlight 高亮某个句子 id（给 category 和一句话 reason）。" : "。") + webNote + scholarNote +
            (deep
              ? "【深读模式】回答前请主动用 list_sections + read_section 读取所有相关章节，并对相关图/表 view_figure，确保基于充分证据作答。"
              : "当注入的正文不足以准确回答、或问题涉及具体数据/图表时，请主动调用 read_section / view_figure 查阅后再答；普通问题可直接作答。");
        } else if (hasSections) {
          toolNote = "\n\n这是" + (caps.label || "网页") + "文档，没有页面坐标（没有图表/高亮工具）。正文已按章节给出，需要更多内容时可 read_section 读取某一章。" + webNote + scholarNote;
        } else {
          toolNote = "\n\n上面给出的正文即可直接作答，本文档没有可用的章节/图表工具。" + webNote + scholarNote;
        }
        sys = this.systemPrompt(ctx) + toolNote + this._skillDirective() + (sumNote ? "\n\n【早期对话要点】\n" + sumNote : "");
      }
      this.setStatus(state, "生成中…", "busy");
      // Continuous agentic context: one live message history (incl. tool turns)
      // persists across questions; compact it when it grows too large. The read
      // tool results already live in `convo`, so we no longer inject _priorContext.
      this._ensureLive(state);
      if (opts.skipUser) {
        this._rollbackLiveToLastUser(state); // regen: redo the last question
      } else {
        // Drop any dangling unanswered user turn left by a previously failed
        // regen so it never leaks into a brand-new question.
        const lm = state.live.messages;
        while (lm.length && this._isUserTurn(lm[lm.length - 1])) lm.pop();
      }
      await this._compactLive(state, meta);
      const convo = state.live.messages;
      liveStartLen = convo.length;
      if (!opts.skipUser) convo.push({ role: "user", content: text });
      const withSys = () => [{ role: "system", content: sys }, ...convo];

      // Stream the answer; if the model issues tool calls mid-stream, execute
      // them (shown as collapsible tool blocks) and continue — so tool use is a
      // general capability of normal chat, not just the "通读并标注" button.
      const fmt0 = this._fmt();
      const tc = { sections: this._buildSections(state.blocks), byId: new Map((state.blocks || []).map((b) => [b.id, b])), run: { keys: [], applied: [] }, tally: {}, reads: 0 };
      // multi-paper mode: context pre-assembled, no single-paper tools. Otherwise
      // gate tools by document capability: sections need text, figures/highlight
      // need page geometry (PDF only) — see content/docreader.js.
      const dcaps = this._docCaps(state.attachment);
      const tools = opts.multi ? null : this._toolSchemas(fmt0, { sections: tc.sections.length > 0, figures: dcaps.regions, annotate: dcaps.annotate });
      const toolLog = this._el(state.doc, "div", "aireader-toollog"); let toolLogAdded = false; const grp = {};
      const ensureToolLog = () => { if (!toolLogAdded) { bubble.appendChild(toolLog); toolLogAdded = true; } };
      let answerEl = this._el(state.doc, "div", "aireader-answer"); bubble.appendChild(answerEl);
      let full = "";
      const MAX_ROUNDS = deep ? 20 : 10;
      for (let round = 0; round < MAX_ROUNDS && !state.cancel; round++) {
        let acc = "", lastR = 0, lastRendered = null;
        const turnEl = answerEl;
        // Stream: once a diagram fence (```svg etc.) opens, hide its raw source and
        // show a "正在绘制…" animation instead; keep rendering the prose before it.
        const paint = (text, force) => {
          const cut = this._artifactCut(text);
          if (cut == null) { this._clearDrawing(turnEl); if (force || text !== lastRendered) { try { this.renderRich(state, turnEl, text); } catch (e) { turnEl.textContent = text; } lastRendered = text; } }
          else { if (force || cut !== lastRendered) { try { this.renderRich(state, turnEl, cut); } catch (e) { turnEl.textContent = cut; } lastRendered = cut; } this._showDrawing(state, turnEl); }
        };
        this._startWait(state, round === 0 ? "正在思考…" : "继续生成…"); // ticks until the first token arrives
        const res = await this._streamAnswer(withSys(), tools, (d) => {
          this._stopWait(state);
          acc += d;
          const el = state.chatMsgs;
          const stick = (el.scrollHeight - el.scrollTop - el.clientHeight) < 60;
          const now = Date.now();
          if (now - lastR > 140) { lastR = now; paint(acc); }
          this.setStatus(state, "生成中… " + acc.length + " 字", "busy");
          if (stick) el.scrollTop = el.scrollHeight;
        }, () => state.cancel, meta);
        this._stopWait(state);
        paint(res.text || "", true); // still hide any in-progress diagram source (final SVG is drawn by enhanceMessage below)
        if (res.calls && res.calls.length && !state.cancel) {
          this._pushAssistantToolTurn(fmt0, convo, { text: res.text, calls: res.calls, reasoning: res.reasoning });
          ensureToolLog();
          const hasVision = res.calls.some((c) => c.name === "view_figure");
          this._startWait(state, hasVision ? "正在识读图表…" : "调用工具中…"); // vision is a blocking sub-call; show it's working
          const results = [];
          const slots = await this._runToolCalls(state, tc, res.calls);
          this._stopWait(state);
          res.calls.forEach((call, i) => { const r = slots[i]; this._appendToolGrouped(state, toolLog, grp, r.render); results.push({ id: call.id, name: call.name, output: r.output }); });
          this._pushToolResults(fmt0, convo, results);
          answerEl = this._el(state.doc, "div", "aireader-answer"); bubble.appendChild(answerEl);
          try { state.chatMsgs.scrollTop = state.chatMsgs.scrollHeight; } catch (e) {}
          continue;
        }
        full = res.text || ""; break;
      }

      // Ran out of tool rounds without a final answer (model kept calling tools) —
      // ask once more WITHOUT tools so it must write the answer, instead of
      // leaving an empty bubble ("卡住").
      if (!full && !state.cancel) {
        convo.push({ role: "user", content: "请基于以上读取到的内容，给出完整、充分的回答。" });
        const fin = answerEl; let acc2 = "", lastR2 = 0, lastRend2 = null;
        const paint2 = (t, force) => {
          const cut = this._artifactCut(t);
          if (cut == null) { this._clearDrawing(fin); if (force || t !== lastRend2) { try { this.renderRich(state, fin, t); } catch (e) { fin.textContent = t; } lastRend2 = t; } }
          else { if (force || cut !== lastRend2) { try { this.renderRich(state, fin, cut); } catch (e) { fin.textContent = cut; } lastRend2 = cut; } this._showDrawing(state, fin); }
        };
        try {
          this._startWait(state, "整理回答…");
          const res2 = await this._streamAnswer(withSys(), null, (d) => { this._stopWait(state); acc2 += d; const now = Date.now(); if (now - lastR2 > 140) { lastR2 = now; paint2(acc2); } this.setStatus(state, "整理回答… " + acc2.length + " 字", "busy"); if (state.chatMsgs) state.chatMsgs.scrollTop = state.chatMsgs.scrollHeight; }, () => state.cancel, meta);
          this._stopWait(state);
          paint2(res2.text || acc2, true);
          full = res2.text || acc2 || "";
        } catch (e) { this.log("final wrap-up failed: " + e); }
      }

      bubble.classList.remove("aireader-streaming");
      if (state.cancel) {
        // Unconditionally roll back state.live on cancel so no orphan tool_use,
        // tool_calls, or unsigned thinking block can poison subsequent turns.
        rollbackCancelledLive();
        if (!full) {
          bubble.textContent = "（已停止）";
        } else {
          this.enhanceMessage(state, answerEl, full + "\n\n（已停止）");
        }
        this.setStatus(state, "", "");
        return;
      }
      this.enhanceMessage(state, answerEl, full);
      this.addAssistantActions(state, msg, full, text);
      this.addMetaLine(state, msg, meta, full);
      if (tc.run.keys.length) { state._lastRun = tc.run; this._renderAgentSummary(state, bubble, tc.tally, tc.run.keys.length, false); }
      this.setStatus(state, "", "");
      convo.push({ role: "assistant", content: full }); // final text turn into the live history
      if (!opts.skipUser) hist.push({ role: "user", content: text });
      hist.push({ role: "assistant", content: full });
      this.saveChat(state.attachment, hist).catch(() => {});
      if (opts.autoApply) {
        if (!this._docCaps(state.attachment).annotate) { this.setStatus(state, "这是" + (this._docCaps(state.attachment).label || "网页") + "文档，没有页面坐标，无法在原文上高亮（已照常给出文字回答）。", "muted"); }
        else { const { count } = await this.autoApplyDirectives(state, full); this.setStatus(state, count ? ("已自动高亮 " + count + " 处。") : "未识别到可高亮的句子。", count ? "ok" : "muted"); }
      }
    } catch (e) {
      if (bubble) bubble.classList.remove("aireader-streaming");
      // Always roll back the failed/cancelled turn from state.live so neither
      // Retry nor a subsequent brand-new prompt sees an orphaned user/tool turn.
      rollbackCancelledLive();
      if (bubble) bubble.textContent = (state.cancel ? "（已停止）" : this._friendlyError(e));
      if (!state.cancel && msg) this._addRetry(state, msg, userMsg, text, opts);
    } finally {
      this._stopWait(state);
      state.streaming = false; this.updateSendButton(state);
    }
  },

  // Build the ACP toolset for single-paper chat: capability-gated Zotero paper
  // tools PLUS on-demand `get_paper_info` & `get_user_annotations` so any ACP
  // agent can inspect bibliographic metadata and live PDF highlights anytime.
  _acpChatTools(sections, dcaps) {
    const base = this._agentTools({ sections: sections.length > 0, figures: dcaps.regions, annotate: dcaps.annotate })
      .filter((t) => t.name !== "finish");
    const extra = [
      { name: "get_paper_info", description: "获取当前论文的元数据（标题、作者、年份、会议/期刊、DOI、arXiv、摘要、文档类型与可用能力）。", parameters: { type: "object", properties: {}, required: [] } },
      { name: "get_user_annotations", description: "读取用户在当前 PDF 中已做的全部高亮、下划线与批注（按页码顺序）。用户提到「我的高亮/批注/笔记」时调用。", parameters: { type: "object", properties: {}, required: [] } },
    ];
    return extra.concat(base);
  },

  // Expose live Zotero paper state & reading skills as standard MCP Resources
  // and MCP Prompts on the in-process `zotero_reader` MCP server.
  _acpMcpResourcesAndPrompts(state, tc, dcaps) {
    const self = this;
    const getResources = () => {
      const list = [
        { uri: "zotero://paper/info", name: "Paper Metadata", description: "Current paper bibliographic metadata and document capabilities", mimeType: "application/json" },
        { uri: "zotero://paper/outline", name: "Section Outline", description: "Paper section headings, page numbers, and sentence counts", mimeType: "application/json" },
        { uri: "zotero://paper/annotations", name: "User PDF Annotations", description: "User's live highlights, underlines, and notes on this paper", mimeType: "text/plain" },
        { uri: "zotero://reader/harness", name: "Active Reader Harness & Skill", description: "Active Zotero reading skill, deep-read mode, language, and custom instructions", mimeType: "text/markdown" },
      ];
      if (dcaps && dcaps.regions) {
        list.splice(2, 0, { uri: "zotero://paper/figures", name: "Figures & Tables Index", description: "Renderable figure and table block IDs and captions", mimeType: "application/json" });
      }
      return list;
    };
    const readResource = async (uri) => {
      if (uri === "zotero://paper/info") {
        const info = (typeof self._paperInfo === "function") ? self._paperInfo(state) : {};
        return { uri, mimeType: "application/json", text: JSON.stringify(Object.assign({}, info, { docType: (dcaps && dcaps.label) || "PDF", sectionsCount: tc.sections.length, blocksCount: (state.blocks || []).length }), null, 2) };
      }
      if (uri === "zotero://paper/outline") {
        const outline = tc.sections.map((s) => ({ index: s.index, title: s.title, page: s.page, sentences: s.blockIds.length }));
        return { uri, mimeType: "application/json", text: JSON.stringify(outline, null, 2) };
      }
      if (uri === "zotero://paper/figures") {
        const figs = (state.attachment && self._docReader) ? self._docReader(state.attachment).figuresIn(state.blocks) : [];
        const data = figs.map((f) => ({ id: f.id, page: f.pageLabel, kind: self.figKind(f.type), caption: (f.text || "").slice(0, 120) }));
        return { uri, mimeType: "application/json", text: JSON.stringify(data, null, 2) };
      }
      if (uri === "zotero://paper/annotations") {
        const anns = (state.attachment && typeof self.getUserAnnotations === "function") ? await self.getUserAnnotations(state.attachment) : [];
        return { uri, mimeType: "text/plain", text: anns.join("\n") || "（暂无用户高亮/批注）" };
      }
      if (uri === "zotero://reader/harness") {
        const s = self.currentSkill();
        const text = [
          "# Active Zotero AI Reader Harness",
          "- Language: " + (self.getPref("language") || "中文"),
          "- Active Skill: " + s.id + " (" + s.label + ")",
          "- Deep Read: " + (self._deepRead ? "ON" : "OFF"),
          "",
          self._skillDirective().trim(),
          self._customPrompt().trim(),
        ].filter(Boolean).join("\n");
        return { uri, mimeType: "text/markdown", text };
      }
      return null;
    };
    const getPrompts = () => (self.SKILLS || []).map((s) => ({
      name: "zotero-" + s.id,
      description: s.label + (s.desc ? " — " + s.desc : ""),
      arguments: [{ name: "question", description: "Optional user question to apply this reading skill to", required: false }],
    }));
    const getPrompt = (name, args) => {
      const id = String(name || "").replace(/^zotero-/, "");
      const s = (self.SKILLS || []).find((x) => x.id === id);
      if (!s) return null;
      const q = args && args.question ? ("\n\n用户问题：" + String(args.question)) : "";
      return {
        description: s.label + (s.desc ? " — " + s.desc : ""),
        messages: [{ role: "user", content: { type: "text", text: "【阅读技能：" + s.label + "】\n" + (s.inject || "") + q } }],
      };
    };
    return { getResources, readResource, getPrompts, getPrompt };
  },

  // Compact, reusable Zotero Reader Harness for ACP sessions (~2.5k chars).
  // NEVER bakes a 60k raw paper excerpt into `systemPrompt.append` — paper text
  // is streamed incrementally per turn via `_acpBuildTurnPaperDelta` + MCP tools.
  _acpBuildSessionHarness(state, tc, dcaps, opts) {
    opts = opts || {};
    const lang = this.getPref("language") || "中文";
    const deep = !!opts.deep;
    if (opts.multi) {
      const n = this._basketList(state).length;
      return [
        "你是运行在 Zotero AI Reader 中的多论文对比阅读助手，用" + lang + "回答。当前处于隔离的 Zotero 工作区，不要扫描或修改本地磁盘代码。",
        "每次提问会附带 " + n + " 篇论文的相关片段（按『【论文 i · 标题】』分节）。",
        "1) 明确区分每篇论文的观点、方法与数据，不要混淆来源。",
        "2) 引用某篇时写（论文i · p页），不要用单篇 [B<id>] 徽标。",
        "3) 信息不足时如实说明，不臆造；适合时用表格并列对比。",
        "4) 需要示意图时输出 ```svg 代码块（根 <svg viewBox>、宽 ≤ 600、不用 mermaid）。",
        "",
        this._styleGuide().trim(),
        this._customPrompt().trim(),
        this._skillDirective().trim(),
      ].filter(Boolean).join("\n");
    }

    const info = (typeof this._paperInfo === "function") ? this._paperInfo(state) : {};
    const hasSerper = !!(this.getPref("serperKey") || "").trim();
    const hasSections = tc.sections.length > 0;
    const outlineLines = tc.sections.slice(0, 28).map((s) => "  [" + s.index + "] " + s.title + " (p" + s.page + " · " + s.blockIds.length + "句)");
    if (tc.sections.length > 28) outlineLines.push("  …（共 " + tc.sections.length + " 节，可用 list_sections 查看完整目录）");
    const figs = (dcaps && dcaps.regions && state.attachment && this._docReader) ? this._docReader(state.attachment).figuresIn(state.blocks) : [];

    const headerLines = [];
    if (info.title) headerLines.push("标题：" + info.title);
    const authorsStr = Array.isArray(info.authors) ? info.authors.slice(0, 12).join(", ") : String(info.authors || "");
    if (authorsStr) headerLines.push("作者：" + authorsStr);
    if (info.year || info.venue) headerLines.push("发表：" + [info.venue, info.year].filter(Boolean).join(" · "));
    if (info.doi || info.arxiv) headerLines.push("标识：" + [info.doi ? "DOI " + info.doi : "", info.arxiv ? "arXiv:" + info.arxiv : ""].filter(Boolean).join(" · "));
    if (info.abstract) headerLines.push("摘要：" + String(info.abstract).replace(/\s+/g, " ").slice(0, 500));
    headerLines.push("文档类型：" + ((dcaps && dcaps.label) || "PDF") + " · 文本块 " + (state.blocks ? state.blocks.length : 0) + " · 章节 " + tc.sections.length + (dcaps && dcaps.regions ? (" · 图表 " + figs.length) : ""));
    if (outlineLines.length) headerLines.push("章节目录：\n" + outlineLines.join("\n"));

    let toolGuide;
    if (hasSections && dcaps.regions) {
      toolGuide = "所有论文与 Zotero 工具由 `zotero_reader` MCP 服务器提供：\n" +
        "- `list_sections` / `read_section({index, offset?})`：按章节读取每句 `[B<id> p页码]` 原文；超长章节按 `nextOffset` 续读。\n" +
        "- `list_figures` / `view_figure({id})`：列出并直接查看图表真实渲染图像（支持识图时直接回传原图 PNG）。\n" +
        (dcaps.annotate ? "- `highlight({id, category, reason})`：在 PDF 中高亮并批注指定句子 id（类别：contribution/method/result/limitation/keyterm）。\n" : "") +
        "- `get_paper_info` / `get_user_annotations`：随时查看论文元数据与用户在 PDF 里的高亮/批注。\n" +
        "- `lookup_paper` / `find_references` / `related_papers`：查论文元数据、参考文献与相关/后续工作（query 留空=当前论文）。\n" +
        "- " + (hasSerper ? "`web_search` / `web_fetch`" : "`web_fetch`") + "：需要论文外背景或网页正文时使用（若你自身具备联网搜索能力也可使用）。\n" +
        (deep
          ? "【深读模式已开启】回答重要问题前请主动用 `read_section` 读全相关章节，并用 `view_figure` 看关键图表，基于充分证据作答。"
          : "简单寒暄或已有片段已足以回答时直接作答，不必多余调用工具；需要核对具体细节、数据、公式或图表时请主动调用 `read_section` / `view_figure`。");
    } else if (hasSections) {
      toolGuide = "当前是" + ((dcaps && dcaps.label) || "网页") + "文档（无页面坐标，无图表/高亮工具）。由 `zotero_reader` MCP 提供 `get_paper_info`、`list_sections`、`read_section`、`lookup_paper`、`find_references`、`related_papers`、" + (hasSerper ? "`web_search`、`web_fetch`" : "`web_fetch`") + "。";
    } else {
      toolGuide = "当前文档无章节/图表工具，由 `zotero_reader` MCP 提供 `get_paper_info`、`lookup_paper`、`find_references`、`related_papers`、" + (hasSerper ? "`web_search`、`web_fetch`" : "`web_fetch`") + "。";
    }

    return [
      "你是运行在 Zotero AI Reader 中的学术论文阅读助手，用" + lang + "回答。",
      "【工作区边界】当前目录是 Zotero 隔离工作区而非代码仓库；除非用户明确要求，否则不要扫描/修改本地磁盘文件或运行无关 shell 命令，所有论文阅读均通过 `<paper_excerpts>` 与 `zotero_reader` MCP 工具完成。",
      "",
      "【Zotero 阅读协议】",
      "1) 严格基于论文作答；论文未涉及的明确说明，不臆造数字与结论。",
      "2) 关键论断后用 `[B<id>]` 标注来源块 id（可多个，如 `[B12][B18]`），Zotero 会渲染为可点击回跳原文的徽章。",
      "3) 对话中建议高亮时可输出 `[[hl:<id>]]` 或 `[[note:<id>|一句话理由]]`（渲染为一键应用按钮）；需要直接写入 PDF 时调用 `highlight` 工具。",
      "4) 需要图示（架构/流程/脉络/关系）时输出 ```svg 代码块：根 `<svg>` 必须带 `viewBox`（不写固定像素宽高，宽度建议 ≤ 600），框与文字不重叠、箭头对齐、配色克制无 emoji。禁止输出 mermaid（本环境无法渲染）。",
      "",
      "【可用工具与资源】",
      toolGuide,
      "",
      this._styleGuide().trim(),
      this._customPrompt().trim(),
      this._skillDirective().trim(),
      opts.sumNote ? ("【早期对话要点】\n" + opts.sumNote) : "",
      "【当前论文概览】\n" + headerLines.join("\n"),
    ].filter(Boolean).join("\n\n");
  },

  // Zero-duplication incremental paper context for each ACP turn:
  // - Short conversational greetings on Turn 1 ("nihao", "你好", "hi") don't
  //   dump 60k chars (the session harness already carries title/abstract/outline).
  // - Short papers fit in one pass and are NEVER re-sent on Turn 2+.
  // - Long papers send only block IDs not yet in `ps.sentBlockIds` (whether sent
  //   on an earlier turn or already read via `read_section`).
  _acpBuildTurnPaperDelta(state, ps, text, opts) {
    const blocks = state.blocks || [];
    if (!blocks.length) return "";
    const sent = ps.sentBlockIds || (ps.sentBlockIds = new Set());
    const q = String(text || "").trim();

    // Detect brief conversational greetings/acks with zero paper-term overlap so
    // "nihao" / "你好" doesn't blow 60k chars of fallback context on Turn 1.
    const isShortSmalltalk = !opts.broad && !opts.annos && !opts.withFigures
      && q.length <= 24
      && /^(hi|hey|hello|nihao|thanks?|thx|ok|okay|你好|您好|哈喽|嗨|在吗|谢谢|好的|收到|明白)[\s!！?？.。~～]*$/i.test(q);
    if (isShortSmalltalk) return "";

    if (ps.fullPaperSent) return "";

    const rawMax = Number(this.getPref("maxChars"));
    const maxChars = rawMax > 0 ? rawMax : 60000;
    const textBlocks = blocks.filter((b) => b.type !== "image" && b.type !== "math" && b.text);
    const fullBodyLen = textBlocks.reduce((s, b) => s + ("[B" + b.id + " p" + b.pageLabel + "] " + b.text).length + 1, 0);

    // If the entire paper fits within budget and hasn't been sent yet, send it once.
    if (fullBodyLen <= Math.floor(maxChars * 0.85) && sent.size === 0) {
      const full = this.buildContextBounded(blocks, maxChars);
      for (const b of textBlocks) sent.add(b.id);
      ps.fullPaperSent = true;
      return full;
    }

    const candidate = opts.broad
      ? this.buildContextBounded(blocks, maxChars)
      : this.buildRetrievedContext(blocks, q);

    // Filter out `[B<id> ...]` lines whose block ID was already sent or read via MCP.
    const outLines = [];
    const newlySent = [];
    let hasNewBlock = false;
    let inFigIndex = false;
    for (const line of String(candidate || "").split("\n")) {
      if (/^Figures\/tables\/formulas index:/i.test(line)) {
        if (ps.figIndexSent) { inFigIndex = true; continue; }
        ps.figIndexSent = true;
        inFigIndex = false;
        outLines.push(line);
        continue;
      }
      if (inFigIndex) continue;
      const m = /^\[B(\d+)\b/.exec(line);
      if (m) {
        const id = Number(m[1]);
        if (sent.has(id)) continue;
        newlySent.push(id);
        hasNewBlock = true;
        outLines.push(line);
      } else if (line.trim()) {
        outLines.push(line);
      }
    }
    if (!hasNewBlock) return "";
    for (const id of newlySent) sent.add(id);
    return outLines.join("\n").trim();
  },

  _acpPendingToolLabel(name, args) {
    args = args || {};
    if (name === "list_sections") return "列出章节…";
    if (name === "read_section") return "读取章节" + (args.index != null ? (" #" + args.index) : "") + "…";
    if (name === "list_figures") return "列出图表…";
    if (name === "view_figure") return "查看图表" + (args.id != null ? (" #" + args.id) : "") + "…";
    if (name === "highlight") return "高亮批注…";
    if (name === "get_paper_info") return "读取论文信息…";
    if (name === "get_user_annotations") return "读取我的标注…";
    if (name === "lookup_paper") return "查找论文…";
    if (name === "find_references") return "查找参考文献…";
    if (name === "related_papers") return "查找相关论文…";
    if (name === "web_search") return "联网搜索" + (args.query ? (" · " + String(args.query).slice(0, 24)) : "") + "…";
    if (name === "web_fetch") return "抓取网页…";
    return "调用 " + name + "…";
  },

  // ACP-backed conversational send: maintains a persistent per-paper (or
  // multi-paper) ACP session, delivers Zotero's full harness + skills across
  // workspace files + MCP resources/prompts + compact session harness + zero-
  // duplication per-turn deltas, rebinds MCP callbacks to the CURRENT turn's
  // bubble on every turn, streams prose + collapsible thinking + live tool
  // progress + inline permission cards, and handles instant cancel.
  async _sendACP(state, text, opts, ctx) {
    const { meta, hist, msg, bubble, key, deep, sumNote } = ctx;
    const tc = {
      sections: this._buildSections(state.blocks),
      byId: new Map((state.blocks || []).map((b) => [b.id, b])),
      run: { keys: [], applied: [] },
      tally: {},
      reads: 0,
      multimodalFigure: false,
      onReadBlockIds: null,
    };
    const dcaps = this._docCaps(state.attachment);
    const mcpTools = opts.multi ? [] : this._acpChatTools(tc.sections, dcaps);

    const toolLog = this._el(state.doc, "div", "aireader-toollog");
    let toolLogAdded = false;
    const grp = {};
    const extTools = new Map();
    const pendingRows = new Map(); // callId -> pending indicator element inside THIS turn's toolLog
    const ensureToolLog = () => {
      if (!toolLogAdded) {
        if (answerEl && answerEl.parentNode === bubble) bubble.insertBefore(toolLog, answerEl);
        else bubble.appendChild(toolLog);
        toolLogAdded = true;
      }
    };
    const answerEl = this._el(state.doc, "div", "aireader-answer");
    bubble.appendChild(answerEl);

    const sessionKey = opts.multi
      ? ("multi:" + this._basketList(state).map((p) => p.key).sort().join(","))
      : key;

    const harness = this._acpBuildSessionHarness(state, tc, dcaps, { multi: !!opts.multi, deep, sumNote });
    const resPrompts = (!opts.multi) ? this._acpMcpResourcesAndPrompts(state, tc, dcaps) : {};

    const mcpSpec = (!opts.multi && mcpTools.length) ? Object.assign({
      tools: mcpTools,
      execTool: (name, args) => this._execTool(state, tc, { name, args }),
      onToolStart: (name, args, callId) => {
        ensureToolLog();
        const label = this._acpPendingToolLabel(name, args);
        const row = this._el(state.doc, "div", "aireader-tool aireader-tool-pending");
        const hdr = this._el(state.doc, "div", "aireader-tool-header");
        hdr.appendChild(this._el(state.doc, "span", "aireader-tool-spin", "◌"));
        hdr.appendChild(this._el(state.doc, "span", "aireader-tool-name", label));
        row.appendChild(hdr);
        toolLog.appendChild(row);
        if (callId != null) pendingRows.set(callId, row);
        this._startWait(state, name === "view_figure" ? "正在识读图表…" : label);
        try {
          const el = state.chatMsgs;
          if (el && (el.scrollHeight - el.scrollTop - el.clientHeight) < 120) el.scrollTop = el.scrollHeight;
        } catch (e) {}
      },
      onToolEnd: (_name, _args, res, callId) => {
        this._stopWait(state);
        if (callId != null && pendingRows.has(callId)) {
          try { pendingRows.get(callId).remove(); } catch (e) {}
          pendingRows.delete(callId);
        }
        if (res && res.render) {
          ensureToolLog();
          this._appendToolGrouped(state, toolLog, grp, res.render);
          try {
            const el = state.chatMsgs;
            if (el && (el.scrollHeight - el.scrollTop - el.clientHeight) < 120) el.scrollTop = el.scrollHeight;
          } catch (e) {}
        }
      },
    }, resPrompts) : null;

    const curSkill = this._skillId();
    const curCustom = (this.getPref("customPrompt") || "").trim();
    const curLang = this.getPref("language") || "中文";

    this._startWait(state, "连接 ACP Agent…");
    const ps = await this.acpEnsurePaperSession(sessionKey, {
      attachment: opts.multi ? null : state.attachment,
      mcpSpec,
      mcpTools,
      systemAppend: harness,
      skillId: curSkill,
      deepRead: deep,
      customPrompt: curCustom,
      language: curLang,
    });
    this._acpRefreshAllModelPills();

    // Enable native multimodal MCP ImageContent for view_figure whenever the
    // active ACP agent supports image inputs, and track read_section block IDs
    // so later turns never re-inject already-read sections.
    tc.multimodalFigure = !!(this._acpSupportsImagePrompt && this._acpSupportsImagePrompt(ps.conn));
    tc.onReadBlockIds = (ids) => {
      if (!ps.sentBlockIds) ps.sentBlockIds = new Set();
      for (const id of ids) ps.sentBlockIds.add(id);
    };

    const safeCtx = (s) => (this._acpIsAntigravityConn && this._acpIsAntigravityConn(ps.conn)) ? this._acpEscapeContextCommands(s) : s;
    const promptParts = [];
    let injectedChars = 0;

    if (!ps.systemSent) {
      if (!ps.systemViaMeta) {
        promptParts.push("<zotero_reader_harness>\n" + safeCtx(harness) + "\n</zotero_reader_harness>");
      }
      if (!ps.resumed && hist && hist.length) {
        const recent = hist.slice(-6).map((m) => (m.role === "user" ? "用户：" : "助手：") + String(m.content || "").slice(0, 1200)).join("\n\n");
        promptParts.push("<prior_conversation_recap>\n" + safeCtx(recent) + "\n</prior_conversation_recap>");
      }
      ps.systemSent = true;
      ps.skillId = curSkill;
      ps.deepRead = deep;
      ps.customPrompt = curCustom;
      ps.language = curLang;
    } else {
      // Crisp mode/skill/settings delta — NEVER re-dump the entire 60k prompt!
      const deltas = [];
      if (ps.skillId !== curSkill) { deltas.push("【切换阅读技能】" + this._skillDirective().trim()); ps.skillId = curSkill; }
      if (ps.deepRead !== deep) {
        deltas.push(deep
          ? "【开启深读模式】回答前请主动用 read_section 读全相关章节，并用 view_figure 看关键图表。"
          : "【关闭深读模式】按需调用工具即可，不必遍历全部章节。");
        ps.deepRead = deep;
      }
      if (ps.language !== curLang) { deltas.push("【切换输出语言】请改用 " + curLang + " 回答。"); ps.language = curLang; }
      if (ps.customPrompt !== curCustom) {
        deltas.push(curCustom ? ("【更新用户自定义指令】\n" + curCustom) : "【用户自定义指令已清空】");
        ps.customPrompt = curCustom;
      }
      if (deltas.length) {
        promptParts.push("<zotero_harness_update>\n" + safeCtx(deltas.join("\n\n")) + "\n</zotero_harness_update>");
      }
    }

    if (opts.multi) {
      this.setStatus(state, "正在整理多篇论文…", "busy");
      const mctx = await this._buildMultiContext(state, text);
      injectedChars += mctx.length;
      promptParts.push("<multi_paper_excerpts>\n" + safeCtx(mctx) + "\n</multi_paper_excerpts>");
    } else {
      if (opts.annos) {
        const ua = await this.getUserAnnotations(state.attachment);
        if (ua.length) {
          const joined = ua.join("\n");
          const sig = ua.length + ":" + joined.length;
          if (ps.lastAnnosSig !== sig) {
            ps.lastAnnosSig = sig;
            injectedChars += joined.length;
            promptParts.push("<user_pdf_annotations>\n" + safeCtx(joined) + "\n</user_pdf_annotations>");
          }
        } else {
          this.setStatus(state, "这篇论文还没有你的高亮/批注。", "muted");
        }
      }
      if (opts.withFigures && !ps.figureDigestSent) {
        // When agent supports multimodal view_figure natively, prompt it to
        // inspect key figures via list_figures + view_figure; otherwise run digest.
        if (tc.multimodalFigure) {
          promptParts.push("<zotero_turn_hint>请结合正文与关键图表作答：先用 list_figures 查看图表清单，并用 view_figure 直接查看最关键的 1-3 张架构/实验图。</zotero_turn_hint>");
        } else {
          this.setStatus(state, "正在识读图表…", "busy");
          try {
            const fd = await this._figureDigest(state, 2);
            if (fd) { injectedChars += fd.length; promptParts.push("<figure_digest>\n" + safeCtx(fd) + "\n</figure_digest>"); }
          } catch (e) { this.log("withFigures: " + e); }
        }
        ps.figureDigestSent = true;
      }
      const deltaCtx = this._acpBuildTurnPaperDelta(state, ps, text, opts);
      if (deltaCtx) {
        injectedChars += deltaCtx.length;
        promptParts.push("<paper_excerpts>\n" + safeCtx(deltaCtx) + "\n</paper_excerpts>");
      }
    }
    meta.ctxChars = injectedChars;

    if (opts.skipUser) {
      promptParts.push("（请重新回答以下问题，给出更准确、清晰或完整的版本。）\n" + text);
    } else {
      promptParts.push(text);
    }
    const promptText = promptParts.join("\n\n");

    let acc = "", lastR = 0, lastRendered = null;
    const paint = (t, force) => {
      const cut = this._artifactCut(t);
      if (cut == null) {
        this._clearDrawing(answerEl);
        if (force || t !== lastRendered) {
          try { this.renderRich(state, answerEl, t); } catch (e) { answerEl.textContent = t; }
          lastRendered = t;
        }
      } else {
        if (force || cut !== lastRendered) {
          try { this.renderRich(state, answerEl, cut); } catch (e) { answerEl.textContent = cut; }
          lastRendered = cut;
        }
        this._showDrawing(state, answerEl);
      }
    };

    let res;
    try {
      this._startWait(state, "正在思考…");
      res = await this.acpPromptSession(ps.conn, ps.sessionId, [{ type: "text", text: promptText }], {
        meta,
        shouldStop: () => state.cancel,
        onThought: (dt) => {
          const tb = this._ensureThoughtBox(state, bubble, toolLogAdded ? toolLog : answerEl);
          tb.text += dt;
          tb.body.textContent = tb.text;
          tb.label.textContent = "💭 思考过程（" + tb.text.length + " 字）";
        },
        onDelta: (d) => {
          this._stopWait(state);
          acc += d;
          const el = state.chatMsgs;
          const stick = (el.scrollHeight - el.scrollTop - el.clientHeight) < 60;
          const now = Date.now();
          if (now - lastR > 140) { lastR = now; paint(acc); }
          this.setStatus(state, "生成中… " + acc.length + " 字", "busy");
          if (stick) el.scrollTop = el.scrollHeight;
        },
        onToolCall: (u) => {
          this._acpRenderExternalTool(state, toolLog, extTools, u, ensureToolLog);
        },
        onToolUpdate: (u) => {
          this._acpRenderExternalTool(state, toolLog, extTools, u, ensureToolLog);
        },
        onConfigUpdate: () => {
          this._acpRefreshAllModelPills();
        },
        onStatus: (statusMsg) => {
          this._stopWait(state);
          const label = this._acpAgentDisplayName ? this._acpAgentDisplayName(ps.conn, ps.agentId) : ps.agentId;
          this.setStatus(state, label + " · " + statusMsg, "busy");
        },
        onPermission: (params, info) => this._renderAcpPermissionCard(state, bubble, params, info),
      });
    } finally {
      // Unbind UI callbacks & clear any leftover pending spinners so no late
      // tool event can EVER mutate a finished bubble.
      if (ps && ps.mcpReg && typeof ps.mcpReg.clearUiHandlers === "function") ps.mcpReg.clearUiHandlers();
      for (const row of pendingRows.values()) { try { row.remove(); } catch (e) {} }
      pendingRows.clear();
    }
    this._stopWait(state);
    const full = (res && res.text) || acc || "";
    paint(full, true);

    bubble.classList.remove("aireader-streaming");
    if (state.cancel) {
      if (!full) bubble.textContent = "（已停止）";
      else this.enhanceMessage(state, answerEl, full + "\n\n（已停止）");
      this.setStatus(state, "", "");
      return;
    }
    this.enhanceMessage(state, answerEl, full);
    this.addAssistantActions(state, msg, full, text);
    this.addMetaLine(state, msg, meta, full);
    if (tc.run.keys.length) {
      state._lastRun = tc.run;
      this._renderAgentSummary(state, bubble, tc.tally, tc.run.keys.length, false);
    }
    this.setStatus(state, "", "");
    if (!opts.skipUser) hist.push({ role: "user", content: text });
    hist.push({ role: "assistant", content: full });
    this.saveChat(state.attachment, hist).catch(() => {});
    if (opts.autoApply) {
      if (!this._docCaps(state.attachment).annotate) {
        this.setStatus(state, "这是" + (this._docCaps(state.attachment).label || "网页") + "文档，没有页面坐标，无法在原文上高亮（已照常给出文字回答）。", "muted");
      } else {
        const { count } = await this.autoApplyDirectives(state, full);
        this.setStatus(state, count ? ("已自动高亮 " + count + " 处。") : "未识别到可高亮的句子。", count ? "ok" : "muted");
      }
    }
  },

  // Small per-message line: token usage (if the API reported it) + context size.
  addMetaLine(state, msg, meta, full) {
    try {
      const doc = state.doc;
      const outTok = meta.outTok != null ? meta.outTok : Math.round([...(full || "")].length / 3);
      const inTok = meta.inTok != null ? ("⬆ " + meta.inTok + " ") : "";
      const approx = meta.outTok != null ? "" : "~";
      const kfmt = (n) => (n >= 1000 ? (n / 1000).toFixed(1) + "k" : String(n));
      const ctxk = meta.ctxChars != null ? (" · 上下文 " + kfmt(meta.ctxChars) + " 字") : "";
      // Show both cache read (multi-turn hit) and cache write (first turn, the
      // cache being created) so prompt caching is visible either way.
      let cache = "";
      if (meta.cacheRead) cache += " · 命中缓存 " + kfmt(meta.cacheRead);
      if (meta.cacheWrite) cache += " · 写缓存 " + kfmt(meta.cacheWrite);
      if (meta.thoughtTok) cache += " · 思考 " + kfmt(meta.thoughtTok);
      if (meta.ctxUsed && meta.ctxSize) cache += " · 窗口 " + Math.round((meta.ctxUsed / meta.ctxSize) * 100) + "%";
      if (meta.costUsd) cache += " · $" + meta.costUsd.toFixed(meta.costUsd < 0.01 ? 4 : 3);
      const line = this._el(doc, "div", "aireader-meta", inTok + "⬇ " + approx + outTok + " tok" + cache + ctxk);
      msg.appendChild(line);
    } catch (e) {}
  },

  // ---------------------------------------------------------- 多篇对比（对比篮子）
  // Session-only "basket" of papers to ask across. The currently-open paper is
  // always folded in (so you add the OTHER papers, not the one you're reading).
  _basketList(state) {
    const list = (state.basket || []).slice();
    const curKey = state.attachment && state.attachment.key;
    if (curKey && !list.some((p) => p.key === curKey)) {
      const meta = this._currentPaperMeta(state);
      list.unshift({ key: curKey, id: state.attachment.id, libraryID: state.attachment.libraryID, title: meta.title || "当前论文" });
    }
    return list;
  },
  _basketToggle(state) {
    if (!state.attachment) return;
    const key = state.attachment.key;
    const i = (state.basket || []).findIndex((p) => p.key === key);
    if (i >= 0) state.basket.splice(i, 1);
    else {
      const meta = this._currentPaperMeta(state);
      state.basket.push({ key, id: state.attachment.id, libraryID: state.attachment.libraryID, title: meta.title || "未命名论文" });
    }
    this._renderBasket(state);
    const inB0 = state.attachment && (state.basket || []).some((p) => p.key === state.attachment.key);
    this.setStatus(state, inB0 ? "已加入对比篮子。" : "已移出对比篮子。", "muted");
  },
  _toggleMulti(state) {
    state.multiMode = !state.multiMode;
    const n = this._basketList(state).length;
    if (state.multiMode && n < 2) this.setStatus(state, "跨论文已开：在「选项 ▾ · 加入对比篮子」把要对比的论文加进来（至少 2 篇）。", "muted");
    else if (state.multiMode) this.setStatus(state, "跨论文已开：提问将综合 " + n + " 篇论文。", "muted");
    else this.setStatus(state, "跨论文已关。", "muted");
    this._renderBasket(state);
  },
  _renderBasket(state) {
    const bar = state.basketBar; if (!bar) return;
    const doc = state.doc;
    bar.textContent = "";
    if (!(state.basket && state.basket.length)) { bar.style.display = "none"; return; }
    bar.style.display = "";
    bar.appendChild(this._el(doc, "span", "aireader-basket-label", "对比(" + state.basket.length + ")" + (state.multiMode ? " · 跨论文已开" : "")));
    state.basket.forEach((p) => {
      const chip = this._el(doc, "span", "aireader-basket-chip");
      chip.appendChild(this._el(doc, "span", "aireader-basket-chip-t", (p.title || "未命名").slice(0, 32)));
      const x = this._el(doc, "span", "aireader-basket-x", "✕");
      x.title = "移除";
      x.addEventListener("click", () => {
        const i = state.basket.findIndex((q) => q.key === p.key);
        if (i >= 0) state.basket.splice(i, 1);
        this._renderBasket(state);
      });
      chip.appendChild(x);
      bar.appendChild(chip);
    });
    const clear = this._el(doc, "span", "aireader-basket-clear", "清空对比");
    clear.addEventListener("click", () => { state.basket = []; this._renderBasket(state); });
    bar.appendChild(clear);
  },
  // Blocks for any basket paper: current paper uses live blocks, others come
  // from the in-memory store, then disk cache, then a fresh extraction (cached).
  async _basketBlocks(state, p) {
    if (state.attachment && p.key === state.attachment.key && state.blocks && state.blocks.length) return state.blocks;
    let blocks = this._lruGet(this._blockStore, p.key);
    if (blocks && blocks.length) return blocks;
    try {
      const att = Zotero.Items.get(p.id);
      if (att) { const disk = await this.loadCache(att); if (disk && disk.blocks && disk.blocks.length) blocks = disk.blocks; }
    } catch (e) {}
    if (!(blocks && blocks.length)) { try { blocks = await this.extractBlocks(p.id); } catch (e) { this.log("basket extract " + p.key + ": " + e); } }
    if (blocks && blocks.length) this._lruSet(this._blockStore, p.key, blocks, 40);
    return blocks || [];
  },
  // Assemble a labelled multi-document context: for each basket paper, the most
  // query-relevant excerpt (budget = maxChars/N). Block ids collide across
  // papers, so strip the [B<id> …] prefix and keep only the page → textual cites.
  async _buildMultiContext(state, query) {
    const list = this._basketList(state);
    const N = list.length || 1;
    const maxChars = Number(this.getPref("maxChars")) || 60000;
    const per = Math.max(2000, Math.floor(maxChars / N) - 200);
    const parts = [];
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      const blocks = await this._basketBlocks(state, p);
      let body;
      if (!blocks.length) body = "（无法提取正文）";
      else {
        let ex = this.buildRetrievedContext(blocks, query);
        ex = ex.replace(/\[B\d+\s+(p[^\]]*)\]/g, "($1)"); // drop colliding ids, keep page
        if (ex.length > per) ex = ex.slice(0, per) + "\n…（略）";
        body = ex;
      }
      parts.push("【论文 " + (i + 1) + " · " + (p.title || "未命名") + "】\n" + body);
    }
    return parts.join("\n\n———\n\n");
  },

  // ----------------------------------------------------------------- cache
  cachePath(attachment) { const dir = PathUtils.join(Zotero.DataDirectory.dir, "aireader"); return { dir, path: PathUtils.join(dir, attachment.libraryID + "-" + attachment.key + ".json") }; },
  chatPath(attachment) { const dir = PathUtils.join(Zotero.DataDirectory.dir, "aireader"); return { dir, path: PathUtils.join(dir, attachment.libraryID + "-" + attachment.key + "-chat.json") }; },

  async loadCache(attachment) {
    try {
      const { path } = this.cachePath(attachment);
      if (!(await IOUtils.exists(path))) return null;
      const obj = JSON.parse(await IOUtils.readUTF8(path));
      // Reject caches from an older block schema so they get re-extracted with
      // the current code (e.g. snapshot blocks gained a text `anchor` in v4 —
      // without this, a doc cached by an older build keeps anchorless blocks and
      // its citations stay unclickable).
      if (obj.version !== this.BLOCK_CACHE_VERSION) return null;
      const hash = await attachment.attachmentHash;
      if (hash && obj.hash && hash !== obj.hash) return null;
      return obj;
    } catch (e) { return null; }
  },

  async saveCache(attachment, blocks) {
    try {
      const { dir, path } = this.cachePath(attachment);
      await IOUtils.makeDirectory(dir, { ignoreExisting: true });
      const hash = await attachment.attachmentHash;
      await IOUtils.writeUTF8(path, JSON.stringify({ version: this.BLOCK_CACHE_VERSION, hash: hash || null, date: new Date().toISOString(), blocks }));
    } catch (e) { this.log("saveCache error: " + e); }
  },

  async _loadChatLocal(attachment) {
    try {
      const { path } = this.chatPath(attachment);
      if (!(await IOUtils.exists(path))) return null;
      const obj = JSON.parse(await IOUtils.readUTF8(path));
      return Array.isArray(obj.messages) ? { date: obj.date || "", messages: obj.messages } : null;
    } catch (e) { return null; }
  },

  async loadChat(attachment) {
    const local = await this._loadChatLocal(attachment);
    // Multi-machine sync: a Zotero note (which DOES sync) may hold a newer copy
    // written on another machine. Take whichever is newer and backfill local.
    let synced = null;
    if (this.getPref("syncChats") !== false) { try { synced = await this._loadChatSynced(attachment); } catch (e) { this.log("loadChatSynced: " + e); } }
    const pick = this._newerChat(local, synced);
    if (pick.fromSync && pick.bundle) this._writeChatLocal(attachment, pick.bundle.messages).catch(() => {});
    return (pick.bundle && pick.bundle.messages) || null;
  },

  // Pick the newer of local vs synced chat bundles by ISO date; ties keep local.
  _newerChat(local, synced) {
    if (!synced) return { bundle: local, fromSync: false };
    if (!local) return { bundle: synced, fromSync: true };
    const ls = Date.parse(local.date || "") || 0;
    const ss = Date.parse(synced.date || "") || 0;
    return ss > ls ? { bundle: synced, fromSync: true } : { bundle: local, fromSync: false };
  },

  async _writeChatLocal(attachment, hist) {
    const { dir, path } = this.chatPath(attachment);
    await IOUtils.makeDirectory(dir, { ignoreExisting: true });
    await IOUtils.writeUTF8(path, JSON.stringify({ version: 1, date: new Date().toISOString(), messages: hist }));
  },

  async saveChat(attachment, hist) {
    try { await this._writeChatLocal(attachment, hist); } catch (e) { this.log("saveChat error: " + e); }
    // Mirror to a synced Zotero note (debounced — note writes are heavier than a
    // file write and happen on every turn).
    if (this.getPref("syncChats") !== false) this._syncChatDebounced(attachment, hist);
  },

  // ---- synced copy: a dedicated "AI Reader Chat Data"-tagged note under the
  // parent item. Its body is the chat JSON, HTML-escaped inside <pre>. Zotero
  // notes sync across machines; this note is separate from the user-readable
  // "存为笔记" note so the two never collide. ----
  // Non-destructive copy trimmed to stay safely under Zotero's ~250KB note
  // sync limit (keeps most recent messages; truncates an oversized single
  // message copy and enforces final HTML-escaped budget <= 220KB).
  _capSyncedMessages(hist, maxChars) {
    const cap = maxChars || 180000;
    const arr = Array.isArray(hist) ? hist : [];
    const out = [];
    let used = 0;
    for (let i = arr.length - 1; i >= 0; i--) {
      let item = arr[i];
      let s = "";
      try { s = JSON.stringify(item); } catch (e) { continue; }
      if (!out.length && s.length > cap && item && typeof item.content === "string") {
        // Truncate a single oversized message copy so it still syncs under Zotero's limit.
        const keep = Math.max(1000, cap - 512);
        item = Object.assign({}, item, { content: item.content.slice(0, keep) + "\n…（过长已截断，完整内容保留在本地缓存）" });
        try { s = JSON.stringify(item); } catch (e) { continue; }
      }
      if (out.length && used + s.length > cap) break;
      out.unshift(item);
      used += s.length + 1;
    }
    return out;
  },
  _chatDataToNote(hist) {
    const MAX_ESCAPED = 220000;
    let capped = this._capSyncedMessages(hist, 160000);
    let escaped = "";
    const encode = (msgs) => this._escapeHTML(JSON.stringify({ version: 1, date: new Date().toISOString(), messages: msgs }));
    escaped = encode(capped);
    while (escaped.length > MAX_ESCAPED && capped.length > 1) {
      capped = capped.slice(1);
      escaped = encode(capped);
    }
    if (escaped.length > MAX_ESCAPED && capped.length === 1 && capped[0] && typeof capped[0].content === "string") {
      // Shrink single remaining message content until HTML-escaped payload fits.
      let len = capped[0].content.length;
      while (escaped.length > MAX_ESCAPED && len > 500) {
        len = Math.floor(len * 0.65);
        capped = [Object.assign({}, capped[0], { content: capped[0].content.slice(0, len) + "\n…（过长已截断）" })];
        escaped = encode(capped);
      }
    }
    return "<p>AI Reader 对话记录（自动同步，请勿编辑）</p>\n<pre data-air-chat=\"1\">" + escaped + "</pre>";
  },
  _parseChatDataNote(html) {
    try {
      const m = /<pre[^>]*data-air-chat[^>]*>([\s\S]*?)<\/pre>/i.exec(html || "");
      if (!m) return null;
      // Strip optional ProseMirror <code>...</code> wrapper and single-pass
      // unescape named, decimal, and hex entities (never double-unescapes).
      const inner = m[1].trim().replace(/^<code[^>]*>/i, "").replace(/<\/code>$/i, "");
      const MAP = { nbsp: " ", lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
      const json = inner.replace(/&(?:(nbsp|lt|gt|quot|apos|amp)|#x([0-9a-f]+)|#(\d+));/gi, (_w, name, hex, dec) => {
        if (name) return MAP[name.toLowerCase()];
        const cp = hex ? parseInt(hex, 16) : parseInt(dec, 10);
        if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) return "\uFFFD";
        return String.fromCodePoint(cp);
      });
      const obj = JSON.parse(json);
      return Array.isArray(obj.messages) ? { date: obj.date || "", messages: obj.messages } : null;
    } catch (e) { return null; }
  },
  _parentOf(attachment) {
    try { return (attachment && attachment.parentItem) || null; } catch (e) { return null; }
  },
  async _findChatDataNote(parent) {
    try {
      if (!parent || !parent.getNotes) return null;
      for (const id of (parent.getNotes() || [])) {
        const n = Zotero.Items.get(id);
        if (n && n.hasTag && n.hasTag("AI Reader Chat Data")) return n;
      }
    } catch (e) {}
    return null;
  },
  async _loadChatSynced(attachment) {
    const parent = this._parentOf(attachment);
    if (!parent) return null;
    const note = await this._findChatDataNote(parent);
    if (!note) return null;
    return this._parseChatDataNote(note.getNote());
  },
  // Per-key serialized sync write queue so concurrent timers/flushes can never
  // create duplicate synced notes or let an older snapshot overwrite a newer one.
  _enqueueChatWrite(key, attachment, snap) {
    this._syncChatInFlight = this._syncChatInFlight || new Map();
    const prev = this._syncChatInFlight.get(key) || Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(() => this._writeChatSynced(attachment, snap))
      .catch((e) => this.log("writeChatSynced: " + e))
      .finally(() => {
        if (this._syncChatInFlight.get(key) === next) this._syncChatInFlight.delete(key);
      });
    this._syncChatInFlight.set(key, next);
    return next;
  },
  _syncChatDebounced(attachment, hist) {
    try {
      this._syncChatTimers = this._syncChatTimers || new Map();
      const key = attachment.libraryID + "-" + attachment.key;
      const prev = this._syncChatTimers.get(key);
      if (prev) { try { clearTimeout(prev.timer); } catch (e) {} }
      let snap = [];
      try { snap = JSON.parse(JSON.stringify(Array.isArray(hist) ? hist : [])); } catch (e) { snap = Array.isArray(hist) ? hist.slice() : []; }
      const timer = setTimeout(() => {
        this._syncChatTimers.delete(key);
        this._enqueueChatWrite(key, attachment, snap);
      }, 4000);
      if (timer && timer.unref) timer.unref();
      this._syncChatTimers.set(key, { timer, attachment, hist: snap });
    } catch (e) { this.log("syncChatDebounced: " + e); }
  },
  // Flush any pending debounced chat-sync timers AND wait for all in-flight
  // serialized note writes (awaited on shutdown / unregisterAll).
  _flushSyncedChats() {
    const jobs = [];
    if (this._syncChatTimers && this._syncChatTimers.size) {
      const entries = Array.from(this._syncChatTimers.entries());
      this._syncChatTimers.clear();
      for (const [key, item] of entries) {
        try { clearTimeout(item.timer); } catch (e) {}
        try { jobs.push(this._enqueueChatWrite(key, item.attachment, item.hist)); } catch (e) {}
      }
    }
    if (this._syncChatInFlight && this._syncChatInFlight.size) {
      for (const p of this._syncChatInFlight.values()) jobs.push(p);
    }
    return jobs.length ? Promise.allSettled(jobs) : Promise.resolve();
  },
  async _writeChatSynced(attachment, hist) {
    const parent = this._parentOf(attachment);
    if (!parent) return; // standalone attachment: nothing to hang a synced note on
    const body = this._chatDataToNote(hist);
    const existing = await this._findChatDataNote(parent);
    if (existing) { existing.setNote(body); await existing.saveTx(); return existing; }
    const note = new Zotero.Item("note");
    note.libraryID = parent.libraryID;
    if (parent.isRegularItem && parent.isRegularItem()) note.parentID = parent.id;
    note.setNote(body);
    try { note.addTag("AI Reader Chat Data"); } catch (e) {}
    await note.saveTx();
    return note;
  },
});
