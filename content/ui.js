/* ui.js — the entire panel UI + rendering layer: panel skeleton/sizing/CSS, the
 * generate/options/model/skill menus, the chat UI (append/actions/history/
 * artifact buttons), message rendering (Markdown+KaTeX, model-drawn SVG, the
 * fallback line renderer, tables/inline), figure vision UI, and the reader
 * selection popup ("quote"/"ask"/"explain"). Also carries the shared UI
 * primitives _el / setStatus / requireKey (DOM factory + status line + key
 * gating), which every module calls via this.*. Loaded LAST after aireader.js;
 * Object.assign onto the global AIReader — pure move out of aireader.js, no
 * behavior change.
 */

Object.assign(AIReader, {
  // ------------------------------------------------------------------- UI
  injectCSS(doc) {
    const add = (id, href) => {
      if (doc.getElementById(id)) return;
      const link = doc.createElementNS("http://www.w3.org/1999/xhtml", "link");
      link.id = id; link.rel = "stylesheet"; link.href = href;
      (doc.head || doc.documentElement).appendChild(link);
    };
    add("aireader-katex", this.rootURI + "content/vendor/katex/katex.min.css");
    // Cache-bust so a reinstall/restart always loads the current stylesheet
    // (Gecko aggressively caches file:// resources by URL).
    add("aireader-style", this.rootURI + "content/style.css?v=" + (this.version || "") + "-" + Date.now());
  },

  // Theme-aware, explicit colours so the popup menu is legible even when
  // Zotero's CSS custom props (--fill-primary, etc.) are undefined in the
  // reader panel. Returns hardcoded hex values, never a var().
  _menuColors(doc) {
    let dark = false;
    try { dark = !!(doc.defaultView && doc.defaultView.matchMedia("(prefers-color-scheme: dark)").matches); } catch (e) {}
    return dark
      ? { fg: "#e6edf3", muted: "#9aa6bb", bg: "#22272e", border: "#3a434f", hover: "rgba(255,255,255,.08)", accent: "#5a9bff" }
      : { fg: "#1a1d21", muted: "#6b7280", bg: "#ffffff", border: "#d7dbe0", hover: "rgba(59,125,221,.12)", accent: "#3b7ddd" };
  },

  _UIFONT: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", Helvetica, Arial, sans-serif',

  // Zotero's main window is a XUL document, so a bare doc.createElement("div")
  // produces a XUL element whose text content renders with a fallback/symbol
  // font ("乱码"). HTML elements must be created in the XHTML namespace.
  // (Same thing zotero-plugin-toolkit's createElement does.)
  _el(doc, tag, cls, text) {
    const e = doc.createElementNS("http://www.w3.org/1999/xhtml", tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  },

  renderSkeleton(body, item, doc) {
    const old = this._bodyState.get(body);
    if (old) {
      this.closeModelMenu(old);
      this.closeSkillMenu(old);
      this._closePopMenu(old);
      if (old._ro) { try { old._ro.disconnect(); } catch (e) {} old._ro = null; }
      if (old._onWinResize) { try { old.doc.defaultView.removeEventListener("resize", old._onWinResize); } catch (e) {} old._onWinResize = null; }
    }
    this.injectCSS(doc);
    body.textContent = "";
    body.classList.add("aireader-root");

    const top = this._el(doc, "div", "aireader-top");
    const agentBtn = this._el(doc, "div", "aireader-top-btn aireader-top-agent", "✨ 通读并标注");
    agentBtn.title = "让 AI 通读全文，自动按类别高亮+批注（可一键撤销）";
    agentBtn.addEventListener("click", () => { const st = this._bodyState.get(body); if (st) this.agentAnnotate(st); });
    // reading-skill selector: switches the injected method + the quick chips.
    const skillBtn = this._el(doc, "div", "aireader-top-btn aireader-skillbtn", "技能 ▾");
    skillBtn.title = "选择阅读技能：切换方法与下方快捷按钮";
    skillBtn.addEventListener("click", (ev) => { ev.stopPropagation(); this.toggleSkillMenu(body); });
    // Consolidated menus (keeps the row short): 生成 = export/produce actions,
    // 选项 = toggles/modes.
    const genBtn = this._el(doc, "div", "aireader-top-btn aireader-genbtn", "生成 ▾");
    genBtn.title = "存为笔记 / 一页总结 / HTML 分享页 / 全文翻译";
    genBtn.addEventListener("click", (ev) => { ev.stopPropagation(); this.toggleGenMenu(body); });
    const optBtn = this._el(doc, "div", "aireader-top-btn aireader-optbtn", "选项 ▾");
    optBtn.title = "深读模式 / 对比篮子 / 跨论文提问";
    optBtn.addEventListener("click", (ev) => { ev.stopPropagation(); this.toggleOptMenu(body); });
    top.appendChild(agentBtn);
    top.appendChild(skillBtn);
    top.appendChild(genBtn);
    top.appendChild(optBtn);
    // (the button row is appended just above the composer below, not at the top,
    //  so the input area is the visual focus)

    const status = this._el(doc, "div", "aireader-status");
    body.appendChild(status);

    const chatMsgs = this._el(doc, "div", "aireader-chat-msgs");
    body.appendChild(chatMsgs);

    const basketBar = this._el(doc, "div", "aireader-basketbar"); // comparison set, filled by _renderBasket
    basketBar.style.display = "none";
    body.appendChild(basketBar);

    const chips = this._el(doc, "div", "aireader-chips"); // filled by renderChips(state) below
    body.appendChild(chips);

    const composer = this._el(doc, "div", "aireader-composer");
    const input = this._el(doc, "textarea", "aireader-chat-input");
    input.setAttribute("rows", "1");
    input.setAttribute("data-l10n-id", "aireader-chat-placeholder");
    input.setAttribute("placeholder", "有什么尽管问我…");
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.shiftKey) { ev.preventDefault(); this.onChatSend(body); }
      else if (ev.key === "Escape") { const st = this._bodyState.get(body); if (st && st.streaming) { ev.preventDefault(); st.cancel = true; } }
    });
    input.addEventListener("input", () => { input.style.height = "auto"; input.style.height = Math.min(140, input.scrollHeight) + "px"; });
    const send = this._el(doc, "button", "aireader-send", "↑");
    send.title = "Send";
    send.addEventListener("click", () => {
      const st = this._bodyState.get(body);
      if (st && st.streaming) { st.cancel = true; }
      else { this.onChatSend(body); }
    });
    composer.appendChild(input); composer.appendChild(send);

    // Footer (model switcher + clear) sits just ABOVE the composer so the input
    // box is the bottom-most row of the panel.
    const footer = this._el(doc, "div", "aireader-footer");
    const modelPill = this._el(doc, "button", "aireader-modelpill");
    modelPill.addEventListener("click", (ev) => { ev.stopPropagation(); this.toggleModelMenu(body); });
    footer.appendChild(modelPill);
    footer.appendChild(this._el(doc, "div", "aireader-foot-spacer"));
    const clear = this._el(doc, "button", "aireader-foot-btn", "清空");
    clear.addEventListener("click", () => this.onClear(body));
    footer.appendChild(clear);
    body.appendChild(footer);

    body.appendChild(top); // button row sits right above the input area
    body.appendChild(composer);

    const preview = this._el(doc, "div", "aireader-preview");
    preview.style.display = "none";
    body.appendChild(preview);

    const state = {
      item, attachment: null, blocks: null, doc, body,
      status, chatMsgs, input, send, modelPill, skillBtn, chips, composer, footer, preview,
      genBtn, optBtn, agentBtn, basketBar, basket: [], multiMode: false,
      modelMenu: null, modelList: null, skillMenu: null, popMenu: null, _onDoc: null, _onSkillDoc: null, _onPopDoc: null, streaming: false, cancel: false,
    };
    this._bodyState.set(body, state);
    this.updateModelPill(state);
    this.updateSkillPill(state);
    this.renderChips(state);

    // Scroll containment (lightweight): let the messages area and any scrollable
    // child scroll NATIVELY — overscroll-behavior:contain (CSS) stops the scroll
    // from chaining out to the window when it reaches a boundary. We only
    // preventDefault wheel over NON-scrollable regions (top bar, chips, empty
    // space) so those don't chain to the window/other apps. Doing it this way
    // keeps normal scroll-up-to-history working (a full manual trap broke it).
    const win = doc.defaultView;
    body.addEventListener("wheel", (ev) => {
      let el = ev.target;
      while (el && el !== body && el.nodeType === 1) {
        if (el.scrollHeight - el.clientHeight > 1) {
          let oy = ""; try { oy = win.getComputedStyle(el).overflowY; } catch (e) {}
          if (oy === "auto" || oy === "scroll") return; // native scroll handles it
        }
        el = el.parentNode;
      }
      ev.preventDefault(); // over a non-scrollable area → don't chain out
    }, { passive: false });

    // Measure the panel's real height = window height - our top offset, instead
    // of guessing a reserve. The flex layout (messages flex:1) then keeps the
    // chips/composer visible. CSS calc() is only the pre-measurement fallback.
    try {
      const win2 = doc.defaultView;
      const size = () => this._sizeRoot(state);
      if (win2 && win2.requestAnimationFrame) win2.requestAnimationFrame(size); else size();
      // Several delayed re-measures: when the section is first revealed the panel
      // may not be laid out yet (height 0 / wrong top), so the first pass gets a
      // bad value and — until now — nothing re-ran until the user dragged the
      // sidebar slider (a resize). Catch the late layout with staged retries.
      if (win2 && win2.setTimeout) { win2.setTimeout(size, 50); win2.setTimeout(size, 150); win2.setTimeout(size, 400); }
      if (win2 && win2.addEventListener) { state._onWinResize = size; win2.addEventListener("resize", size); }
      // A ResizeObserver on the CONTAINER (not root — whose height we set, which
      // would loop) re-measures on any layout change: the section expanding from
      // collapsed, the item pane first showing us, or the sidebar being resized.
      // This is what makes the "drag the slider to fix the layout" step unnecessary.
      const RO = win2 && win2.ResizeObserver;
      const container = state.body && state.body.parentNode;
      if (RO && container) {
        try { if (state._ro) state._ro.disconnect(); } catch (e) {}
        state._ro = new RO(() => { if (win2.requestAnimationFrame) win2.requestAnimationFrame(size); else size(); });
        state._ro.observe(container);
      }
    } catch (e) { this.log("sizeRoot setup error: " + e); }

    // Safety: clear any stale full-height attribute from older versions so the
    // panel can never get stranded blank.
    try { state.doc.documentElement.removeAttribute("data-air-view"); } catch (e) {}
  },

  // Set the panel's height to the measured available space (window bottom minus
  // our top). Precise, not a guessed reserve. Flex handles the rest.
  _sizeRoot(state) {
    try {
      const root = state && state.body;
      const win = root && root.ownerDocument && root.ownerDocument.defaultView;
      if (!root || !win) return;
      const top = root.getBoundingClientRect().top;
      const h = (win.innerHeight || 0) - top - 6;
      if (h > 140) { root.style.height = h + "px"; root.style.maxHeight = h + "px"; }
    } catch (e) {}
  },

  setComposerEnabled(state, on) {
    if (state.input) state.input.disabled = !on;
    if (state.send) state.send.disabled = !on;
  },

  updateSendButton(state) {
    if (!state.send) return;
    state.send.textContent = state.streaming ? "■" : "↑";
    state.send.classList && state.send.classList.toggle("aireader-send-stop", !!state.streaming);
  },

  // ---- reading skills: selected method injected into the prompt + its chips ----
  // (_skillId / currentSkill / _skillDirective moved to content/prompts.js)
  updateSkillPill(state) {
    if (state && state.skillBtn) state.skillBtn.textContent = "技能 · " + this.currentSkill().label + " ▾";
  },
  // (Re)render the quick chips: the current skill's presets + the always-on ones.
  renderChips(state) {
    if (!state || !state.chips) return;
    const doc = state.doc, body = state.body;
    state.chips.textContent = "";
    // Hide chips that need a capability this document lacks (auto-highlight needs
    // page geometry). Default to allowed until the attachment type is known.
    const caps = state.attachment ? this._docCaps(state.attachment) : null;
    for (const p of this.currentSkill().presets.concat(this.COMMON_PRESETS)) {
      if (p.autoApply && caps && !caps.annotate) continue; // 自动高亮: no region to highlight
      const c = this._el(doc, "button", "aireader-chip", p.label);
      c.addEventListener("click", () => this.onChatSend(body, p.q, { broad: p.broad, autoApply: p.autoApply, annos: p.annos, withFigures: p.withFigures }));
      state.chips.appendChild(c);
    }
  },
  toggleSkillMenu(body) {
    const state = this._bodyState.get(body);
    if (!state) return;
    if (state.skillMenu) { this.closeSkillMenu(state); return; }
    this.closeModelMenu(state);
    const doc = state.doc;
    const C = this._menuColors(doc);
    const menu = this._el(doc, "div", "aireader-skillmenu");
    menu.style.cssText += ";background:" + C.bg + ";color:" + C.fg + ";border:1px solid " + C.border + ";font-family:" + this._UIFONT + ";";
    const cur = this._skillId();
    for (const s of this.SKILLS) {
      const on = s.id === cur;
      const it = this._el(doc, "div", "aireader-skillitem" + (on ? " aireader-skillitem-on" : ""));
      const t = this._el(doc, "div", "aireader-skillitem-t", s.label);
      const d = this._el(doc, "div", "aireader-skillitem-d", s.desc || "");
      it.appendChild(t); it.appendChild(d);
      it.style.cssText += ";padding:6px 10px;cursor:pointer;color:" + (on ? C.accent : C.fg) + ";font-family:" + this._UIFONT + ";" + (on ? "font-weight:600;" : "");
      d.style.cssText += ";color:" + C.muted + ";font-size:11px;font-weight:400;";
      it.addEventListener("mouseenter", () => { it.style.background = C.hover; });
      it.addEventListener("mouseleave", () => { it.style.background = "transparent"; });
      it.addEventListener("click", (ev) => { ev.stopPropagation(); Zotero.Prefs.set("aireader.skill", s.id); this.updateSkillPill(state); this.renderChips(state); this.closeSkillMenu(state); });
      menu.appendChild(it);
    }
    state.skillMenu = menu;
    body.appendChild(menu);
    this._positionMenu(state, menu, state.skillBtn);
    const onDoc = (ev) => { if (state.skillMenu && !state.skillMenu.contains(ev.target) && ev.target !== state.skillBtn) this.closeSkillMenu(state); };
    state._onSkillDoc = onDoc;
    setTimeout(() => doc.addEventListener("click", onDoc), 0);
  },
  closeSkillMenu(state) {
    if (state._onSkillDoc) { try { state.doc.removeEventListener("click", state._onSkillDoc); } catch (e) {} state._onSkillDoc = null; }
    if (state.skillMenu) { state.skillMenu.remove(); state.skillMenu = null; }
  },

  // ---- consolidated 生成 / 选项 dropdowns ----
  // Generic popup anchored to a button; items = {label, desc?, checked?, onClick}.
  _openPopMenu(state, anchor, items) {
    this._closePopMenu(state);
    this.closeModelMenu(state); this.closeSkillMenu(state);
    const doc = state.doc;
    const C = this._menuColors(doc);
    const menu = this._el(doc, "div", "aireader-skillmenu aireader-sharemenu");
    menu.style.cssText += ";background:" + C.bg + ";color:" + C.fg + ";border:1px solid " + C.border + ";font-family:" + this._UIFONT + ";";
    for (const item of items) {
      const it = this._el(doc, "div", "aireader-skillitem");
      const lbl = (item.checked === undefined ? "" : (item.checked ? "☑ " : "☐ ")) + item.label;
      const t = this._el(doc, "div", "aireader-skillitem-t", lbl);
      it.appendChild(t);
      if (item.desc) { const d = this._el(doc, "div", "aireader-skillitem-d", item.desc); d.style.cssText += ";color:" + C.muted + ";font-size:11px;font-weight:400;"; it.appendChild(d); }
      it.style.cssText += ";padding:6px 10px;cursor:pointer;color:" + C.fg + ";font-family:" + this._UIFONT + ";";
      it.addEventListener("mouseenter", () => { it.style.background = C.hover; });
      it.addEventListener("mouseleave", () => { it.style.background = "transparent"; });
      it.addEventListener("click", (ev) => { ev.stopPropagation(); this._closePopMenu(state); item.onClick(); });
      menu.appendChild(it);
    }
    state.popMenu = menu;
    state.body.appendChild(menu);
    this._positionMenu(state, menu, anchor);
    const onDoc = (ev) => { if (state.popMenu && !state.popMenu.contains(ev.target) && ev.target !== anchor) this._closePopMenu(state); };
    state._onPopDoc = onDoc;
    setTimeout(() => doc.addEventListener("click", onDoc), 0);
  },
  _closePopMenu(state) {
    if (!state) return;
    if (state._onPopDoc) { try { state.doc.removeEventListener("click", state._onPopDoc); } catch (e) {} state._onPopDoc = null; }
    if (state.popMenu) { state.popMenu.remove(); state.popMenu = null; }
  },
  toggleGenMenu(body) {
    const state = this._bodyState.get(body);
    if (!state) return;
    if (state.popMenu) { this._closePopMenu(state); return; }
    this._openPopMenu(state, state.genBtn, [
      { label: "存为笔记", desc: "把当前对话存为 Zotero 笔记", onClick: () => this.saveNote(body) },
      { label: "一页总结", desc: "结构化 Markdown，适合存笔记", onClick: () => this.generateShare(state, "onepager") },
      { label: "分享页 ▸", desc: "深度长文 / 可放映幻灯片（内嵌开源 skill）", onClick: () => this._openShareMenu(state) },
      { label: "全文翻译", desc: "双语对照，生成双语笔记/文件", onClick: () => this.generateTranslation(body) },
    ]);
  },
  // Second-level menu: pick a share engine. Two real open-source skills are
  // bundled and driven faithfully — paper-craft (deep illustrated long-form,
  // academic/storytelling/concise voices) and frontend-slides (a true 16:9
  // deck you can present). Remembers the last choice.
  _openShareMenu(state) {
    const cur = this._shareEngineId();
    this._openPopMenu(state, state.genBtn, this._shareEngines().map((e) => ({
      label: (e.id === cur ? "● " : "○ ") + e.label,
      desc: e.desc,
      onClick: () => { try { Zotero.Prefs.set("aireader.shareTheme", e.id); } catch (e2) {} this.generateShare(state, e.id); },
    })));
  },
  toggleOptMenu(body) {
    const state = this._bodyState.get(body);
    if (!state) return;
    if (state.popMenu) { this._closePopMenu(state); return; }
    const inBasket = !!(state.attachment && (state.basket || []).some((p) => p.key === state.attachment.key));
    this._openPopMenu(state, state.optBtn, [
      { label: "深读模式", desc: "遍历所有章节、主动读图（更慢更贵）", checked: !!this._deepRead, onClick: () => { this._deepRead = !this._deepRead; this.setStatus(state, "深读模式：" + (this._deepRead ? "开" : "关"), "muted"); } },
      { label: inBasket ? "移出对比篮子" : "加入对比篮子", desc: "把当前论文加入/移出跨论文对比", onClick: () => this._basketToggle(state) },
      { label: "跨论文提问", desc: "提问跨对比篮子里的多篇论文综合作答", checked: !!state.multiMode, onClick: () => this._toggleMulti(state) },
    ]);
  },

  updateModelPill(state) {
    if (!state || !state.modelPill) return;
    if (this._isACP && this._isACP()) {
      const aid = this._acpActiveAgentId();
      const cached = this._acpMetaCache && this._acpMetaCache.get(aid);
      const summary = this._acpDisplaySummary(aid, cached && cached.config);
      state.modelPill.textContent = "⚡ " + summary.fullLabel + "  ▾";
      state.modelPill.title = "ACP Agent: " + summary.fullLabel;
      return;
    }
    state.modelPill.textContent = (this.getPref("model") || "选择模型") + "  ·  " + this._fmt() + "  ▾";
    state.modelPill.title = "";
  },

  _acpRefreshAllModelPills() {
    try {
      const seen = new Set();
      for (const st of this._panels.values()) {
        if (st && !seen.has(st)) { seen.add(st); this.updateModelPill(st); }
      }
      const win = (typeof Zotero !== "undefined" && Zotero.getMainWindow) ? Zotero.getMainWindow() : null;
      if (win && win.document) {
        for (const body of win.document.querySelectorAll(".aireader-root")) {
          const st = this._bodyState.get(body);
          if (st && !seen.has(st)) { seen.add(st); this.updateModelPill(st); }
        }
      }
    } catch (e) {}
  },

  // Anchor a dropdown to its button, flipping up or down based on available space
  // (the button row / model bar now sit near the bottom, above the input).
  _positionMenu(state, menu, btn) {
    try {
      const rr = state.body.getBoundingClientRect(), br = btn.getBoundingClientRect();
      menu.style.left = "4px";
      // Keep the Orca 2-column picker compact (~480px max) on wide sidebars
      // while still stretching full-width on narrow sidebars.
      if (menu.classList && menu.classList.contains("aireader-modelmenu") && rr.width > 500) {
        menu.style.right = "auto";
        menu.style.width = "480px";
        menu.style.maxWidth = "calc(100% - 8px)";
      } else {
        menu.style.right = "4px";
        menu.style.width = "";
      }
      const below = rr.bottom - br.bottom, above = br.top - rr.top;
      if (below >= above) { menu.style.top = (br.bottom - rr.top + 4) + "px"; menu.style.bottom = "auto"; }
      else { menu.style.bottom = (rr.bottom - br.top + 4) + "px"; menu.style.top = "auto"; }
    } catch (e) {}
  },
  toggleModelMenu(body) {
    const state = this._bodyState.get(body);
    if (!state) return;
    if (state.modelMenu) { this.closeModelMenu(state); return; }
    this.closeSkillMenu(state);
    this._closePopMenu(state);
    const doc = state.doc;
    const C = this._menuColors(doc);
    const menu = this._el(doc, "div", "aireader-modelmenu");
    // Inline styling wins over any stale/undefined CSS and guarantees legibility.
    menu.style.cssText += ";background:" + C.bg + ";color:" + C.fg + ";border:1px solid " + C.border + ";font-family:" + this._UIFONT + ";";

    const committedIsAcp = !!(this._isACP && this._isACP());
    let paneKey = committedIsAcp ? this._acpActiveAgentId() : "__http__";

    const agentRow = this._el(doc, "div", "aireader-agentrow");
    agentRow.style.borderBottomColor = C.border;
    const paneBody = this._el(doc, "div", "aireader-acp-menu");
    paneBody.style.cssText += ";display:flex;flex-direction:column;gap:6px;color:" + C.fg + ";font-family:" + this._UIFONT + ";";
    menu.appendChild(agentRow);
    menu.appendChild(paneBody);
    state.modelMenu = menu;
    body.appendChild(menu);

    const renderRail = () => {
      agentRow.textContent = "";
      const agents = this._acpAllAgents ? this._acpAllAgents() : [];
      const discMap = new Map((this._acpDiscoveryCache || []).map((d) => [d.agent.id, d]));
      const mkTab = (key, label, dotColor, title, dimmed) => {
        const on = paneKey === key;
        const b = this._el(doc, "button", "aireader-agenttab" + (on ? " aireader-agenttab-on" : ""));
        if (title) b.title = title;
        if (dotColor) {
          const dot = this._el(doc, "span", "aireader-agentdot");
          dot.style.background = on ? "#fff" : dotColor;
          b.appendChild(dot);
        }
        b.appendChild(doc.createTextNode(label));
        b.style.cssText += ";font-family:" + this._UIFONT + ";color:" + (on ? "#fff" : C.fg) + ";background:" + (on ? C.accent : "transparent") + ";border:1px solid " + (on ? "transparent" : C.border) + ";" + (dimmed && !on ? "opacity:0.55;" : "");
        b.addEventListener("click", (ev) => {
          ev.stopPropagation();
          if (paneKey === key) return;
          paneKey = key;
          if (key === "__http__") {
            Zotero.Prefs.set("aireader.backend", "http");
            this._acpRefreshAllModelPills();
          }
          renderRail();
          renderPane(false);
        });
        return b;
      };
      agentRow.appendChild(mkTab("__http__", "API", null, "直连 HTTP API (OpenAI / Anthropic)", false));
      for (const a of agents) {
        const d = discMap.get(a.id);
        const dotColor = !d ? C.muted : (d.status === "ready" ? "#3fae5a" : (d.status.startsWith("adapter-npx") ? "#3b7ddd" : C.muted));
        const miss = !!(d && d.status === "missing");
        agentRow.appendChild(mkTab(a.id, a.shortName || a.name, dotColor, a.name + (d ? " · " + d.hint : ""), miss));
      }
    };

    const renderPane = (force) => {
      paneBody.textContent = "";
      if (paneKey === "__http__") {
        const search = this._el(doc, "input", "aireader-picker-search");
        search.type = "text";
        search.placeholder = "搜索模型…";
        search.style.cssText += ";color:" + C.fg + ";border-color:" + C.border + ";font-family:" + this._UIFONT + ";";
        paneBody.appendChild(search);

        const fmtRow = this._el(doc, "div", "aireader-fmtrow");
        const cur = this._fmt();
        for (const [val, lbl] of [["chat", "chat"], ["responses", "responses"], ["anthropic", "claude"]]) {
          const on = cur === val;
          const b = this._el(doc, "button", "aireader-fmt" + (on ? " aireader-fmt-on" : ""), lbl);
          b.style.cssText += ";font-family:" + this._UIFONT + ";color:" + (on ? "#fff" : C.fg) + ";background:" + (on ? C.accent : "transparent") + ";border:1px solid " + (on ? "transparent" : C.border) + ";";
          b.addEventListener("click", (ev) => {
            ev.stopPropagation();
            Zotero.Prefs.set("aireader.apiFormat", val);
            this.updateModelPill(state);
            renderPane(false);
          });
          fmtRow.appendChild(b);
        }
        paneBody.appendChild(fmtRow);
        const listWrap = this._el(doc, "div", "aireader-modellist");
        listWrap.style.color = C.fg;
        paneBody.appendChild(listWrap);
        this.populateModels(state, listWrap, search);
        this._positionMenu(state, menu, state.modelPill);
        try { search.focus(); } catch (e) {}
      } else {
        this._populateAcpMenu(state, paneBody, paneKey, C, !!force);
      }
    };

    renderRail();
    renderPane(false);
    // Warm local agent discovery cache in background and refresh dots when ready.
    if (!this._acpDiscoveryCache && this.acpDiscoverAgents) {
      this.acpDiscoverAgents(false).then(() => { if (state.modelMenu === menu) renderRail(); }).catch(() => {});
    }

    const onDoc = (ev) => { if (state.modelMenu && !state.modelMenu.contains(ev.target) && ev.target !== state.modelPill) this.closeModelMenu(state); };
    state._onDoc = onDoc;
    setTimeout(() => doc.addEventListener("click", onDoc), 0);
  },

  // Orca-inspired Agent Picker pane: search bar + 2-column Models (left, with
  // descriptions & legacy folding) + Effort/Fast/Ultracode/Extra (right) +
  // Footer (native Mode selector + Auth badge + Refresh + Settings).
  async _populateAcpMenu(state, wrap, agentId, C, force) {
    const doc = state.doc;
    const reqToken = (wrap._acpReqToken = (wrap._acpReqToken || 0) + 1);
    const isStale = () => !state.modelMenu || wrap._acpReqToken !== reqToken;
    let query = "";
    let legacyOpen = false;

    const commitAgent = () => {
      Zotero.Prefs.set("aireader.backend", "acp");
      Zotero.Prefs.set("aireader.acpAgentId", agentId);
      this._acpRefreshAllModelPills();
    };

    const renderFooter = (meta) => {
      const foot = this._el(doc, "div", "aireader-acp-footer");
      foot.style.borderTopColor = C.border;
      const left = this._el(doc, "div", "aireader-acp-foot-left");
      const cfg = meta && meta.config;
      if (cfg && cfg.modeOption && cfg.modeOption.options && cfg.modeOption.options.length) {
        const mlbl = this._el(doc, "span", "", "模式");
        mlbl.style.color = C.muted;
        const sel = this._el(doc, "select", "aireader-acp-mode-sel");
        sel.style.cssText += ";color:" + C.fg + ";background:" + C.bg + ";border-color:" + C.border + ";font-family:" + this._UIFONT + ";";
        for (const o of cfg.modeOption.options) {
          const opt = this._el(doc, "option", "", o.name);
          opt.value = o.value;
          if (o.description) opt.title = o.description;
          if (o.value === cfg.modeOption.currentValue) opt.selected = true;
          sel.appendChild(opt);
        }
        sel.addEventListener("click", (ev) => ev.stopPropagation());
        sel.addEventListener("change", async (ev) => {
          ev.stopPropagation();
          commitAgent();
          try {
            const nextCfg = await this.acpSelectConfig(agentId, cfg.modeOption, sel.value);
            if (nextCfg) meta.config = nextCfg;
            this._acpRefreshAllModelPills();
            renderReady(meta);
          } catch (e) { this.setStatus(state, "切换模式失败：" + (e.message || e), "error"); }
        });
        left.appendChild(mlbl);
        left.appendChild(sel);
      } else {
        const aName = (meta && meta.agentInfo && (meta.agentInfo.title || meta.agentInfo.name)) || agentId;
        const aVer = (meta && meta.agentInfo && meta.agentInfo.version) ? (" v" + meta.agentInfo.version) : "";
        const info = this._el(doc, "span", "aireader-acp-head-info", aName + aVer);
        info.style.color = C.muted;
        left.appendChild(info);
      }
      foot.appendChild(left);

      const right = this._el(doc, "div", "aireader-acp-foot-right");
      const authLbl = meta && meta.authStatus && meta.authStatus.label;
      if (authLbl) {
        const ab = this._el(doc, "span", "aireader-acp-auth", "✓ " + authLbl);
        ab.title = authLbl;
        ab.style.color = "#3fae5a";
        right.appendChild(ab);
      }
      const refBtn = this._el(doc, "span", "aireader-acp-head-act", "刷新");
      refBtn.style.color = C.accent;
      refBtn.addEventListener("click", (ev) => { ev.stopPropagation(); this._populateAcpMenu(state, wrap, agentId, C, true); });
      right.appendChild(refBtn);
      const setBtn = this._el(doc, "span", "aireader-acp-head-act", "管理");
      setBtn.style.color = C.muted;
      setBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        this.closeModelMenu(state);
        try { Zotero.Utilities.Internal.openPreferences(this._prefPaneID); } catch (e) {}
      });
      right.appendChild(setBtn);
      foot.appendChild(right);
      return foot;
    };

    const renderReady = (meta) => {
      if (isStale()) return;
      wrap.textContent = "";
      const cfg = meta.config || {};
      const isCommittedAgent = this._isACP() && this._acpActiveAgentId() === agentId;
      const mOpt = cfg.modelOption;
      if (!legacyOpen && mOpt && mOpt.options && mOpt.options.some((o) => o.value === mOpt.currentValue && o.isLegacy)) {
        legacyOpen = true;
      }

      // Header with agent title + version (so browsing Claude vs Codex vs agy is unmistakable)
      const hdr = this._el(doc, "div", "aireader-acp-head");
      const aName = (meta.agentInfo && (meta.agentInfo.title || meta.agentInfo.name)) || agentId;
      const aVer = (meta.agentInfo && meta.agentInfo.version) ? (" v" + meta.agentInfo.version) : "";
      const infoSpan = this._el(doc, "span", "aireader-acp-head-info", aName + aVer);
      infoSpan.style.color = C.muted;
      hdr.appendChild(infoSpan);
      if (!isCommittedAgent) {
        const useBtn = this._el(doc, "span", "aireader-acp-head-act", "切换到此 Agent");
        useBtn.style.cssText += ";color:" + C.accent + ";font-weight:600;";
        useBtn.addEventListener("click", (ev) => { ev.stopPropagation(); commitAgent(); renderReady(meta); });
        hdr.appendChild(useBtn);
      }
      wrap.appendChild(hdr);

      // Search box (Orca-style live model search)
      const search = this._el(doc, "input", "aireader-picker-search");
      search.type = "text";
      search.value = query;
      search.placeholder = "搜索 " + aName + " 模型…";
      search.style.cssText += ";color:" + C.fg + ";border-color:" + C.border + ";font-family:" + this._UIFONT + ";";
      search.addEventListener("click", (ev) => ev.stopPropagation());
      search.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") {
          ev.stopPropagation();
          if (search.value) { query = ""; search.value = ""; renderModelsList(); }
          else this.closeModelMenu(state);
        }
      });
      wrap.appendChild(search);

      // 2-column body: Models (left) + Effort / Speed / Switches / Extra (right)
      const hasSide = !!(
        (cfg.thoughtOption && cfg.thoughtOption.options && cfg.thoughtOption.options.length) ||
        cfg.speedOption ||
        (cfg.toggleOptions && cfg.toggleOptions.length) ||
        (cfg.extraOptions && cfg.extraOptions.length)
      );
      const grid = this._el(doc, "div", "aireader-acp-grid");
      const modelsCol = this._el(doc, "div", "aireader-acp-models");
      grid.appendChild(modelsCol);

      const renderModelsList = () => {
        modelsCol.textContent = "";
        if (!mOpt || !mOpt.options || !mOpt.options.length) {
          const useDef = this._el(doc, "div", "aireader-modelrow");
          useDef.style.color = isCommittedAgent ? C.accent : C.fg;
          const main = this._el(doc, "div", "aireader-modelrow-main");
          main.appendChild(this._el(doc, "div", "aireader-modelrow-name", aName + " 默认模型"));
          main.appendChild(this._el(doc, "div", "aireader-modelrow-desc", "由服务端管理模型"));
          useDef.appendChild(main);
          useDef.appendChild(this._el(doc, "span", "aireader-modelrow-chk", isCommittedAgent ? "✓" : ""));
          useDef.addEventListener("mouseenter", () => { useDef.style.background = C.hover; });
          useDef.addEventListener("mouseleave", () => { useDef.style.background = "transparent"; });
          useDef.addEventListener("click", (ev) => { ev.stopPropagation(); commitAgent(); this.closeModelMenu(state); });
          modelsCol.appendChild(useDef);
          return;
        }
        const q = query.trim().toLowerCase();
        const matches = mOpt.options.filter((o) =>
          !q || o.name.toLowerCase().includes(q) || o.value.toLowerCase().includes(q) || (o.description && o.description.toLowerCase().includes(q))
        );
        const primary = q ? matches : matches.filter((o) => !o.isLegacy);
        const legacy = q ? [] : matches.filter((o) => o.isLegacy);
        const addRow = (o) => {
          const on = isCommittedAgent && o.value === mOpt.currentValue;
          const row = this._el(doc, "div", "aireader-modelrow");
          row.title = o.description ? (o.value + " — " + o.description) : o.value;
          row.style.cssText += ";color:" + (on ? C.accent : C.fg) + ";font-family:" + this._UIFONT + ";";
          const main = this._el(doc, "div", "aireader-modelrow-main");
          const nm = this._el(doc, "div", "aireader-modelrow-name", o.name);
          if (on) nm.style.fontWeight = "600";
          main.appendChild(nm);
          if (o.description) {
            const ds = this._el(doc, "div", "aireader-modelrow-desc", o.description);
            ds.style.color = C.muted;
            main.appendChild(ds);
          }
          const chk = this._el(doc, "span", "aireader-modelrow-chk", on ? "✓" : "");
          chk.style.color = C.accent;
          row.appendChild(main);
          row.appendChild(chk);
          row.addEventListener("mouseenter", () => { row.style.background = C.hover; });
          row.addEventListener("mouseleave", () => { row.style.background = "transparent"; });
          row.addEventListener("click", async (ev) => {
            ev.stopPropagation();
            commitAgent();
            try {
              const nextCfg = await this.acpSelectConfig(agentId, mOpt, o.value);
              if (nextCfg) meta.config = nextCfg;
              this._acpRefreshAllModelPills();
              renderReady(meta);
            } catch (e) {
              this.setStatus(state, "切换模型失败：" + (e.message || e), "error");
            }
          });
          modelsCol.appendChild(row);
        };
        if (!matches.length) {
          const none = this._el(doc, "div", "", "没有匹配的模型");
          none.style.cssText = "color:" + C.muted + ";font-size:11.5px;padding:8px 6px;";
          modelsCol.appendChild(none);
          return;
        }
        for (const o of primary) addRow(o);
        if (legacy.length) {
          const tog = this._el(doc, "div", "aireader-legacy-toggle", (legacyOpen ? "▾ " : "▸ ") + "旧版模型 (" + legacy.length + ")");
          tog.style.color = C.muted;
          tog.addEventListener("click", (ev) => { ev.stopPropagation(); legacyOpen = !legacyOpen; renderModelsList(); });
          modelsCol.appendChild(tog);
          if (legacyOpen) for (const o of legacy) addRow(o);
        }
      };

      renderModelsList();
      search.addEventListener("input", () => { query = search.value; renderModelsList(); });

      if (hasSide) {
        const sideCol = this._el(doc, "div", "aireader-acp-side");
        sideCol.style.borderLeftColor = C.border;
        let hasPrevBlock = false;
        const addSep = () => {
          if (!hasPrevBlock) return;
          const s = this._el(doc, "div", "aireader-side-sep");
          s.style.background = C.border;
          sideCol.appendChild(s);
        };

        // 1) Effort / Thinking Level radio column (Orca AgentLaunchEffortColumn)
        if (cfg.thoughtOption && cfg.thoughtOption.options && cfg.thoughtOption.options.length) {
          const tTitle = this._el(doc, "div", "aireader-side-title", "思考深度");
          tTitle.style.color = C.muted;
          sideCol.appendChild(tTitle);
          for (const o of cfg.thoughtOption.options) {
            const on = o.value === cfg.thoughtOption.currentValue;
            const rb = this._el(doc, "button", "aireader-effort-row" + (on ? " aireader-effort-row-on" : ""));
            if (o.description) rb.title = o.description;
            rb.style.cssText += ";font-family:" + this._UIFONT + ";color:" + (on ? C.accent : C.fg) + ";background:" + (on ? C.hover : "transparent") + ";";
            rb.appendChild(this._el(doc, "span", "", o.name));
            rb.appendChild(this._el(doc, "span", "", on ? "✓" : ""));
            rb.addEventListener("mouseenter", () => { rb.style.background = C.hover; });
            rb.addEventListener("mouseleave", () => { rb.style.background = on ? C.hover : "transparent"; });
            rb.addEventListener("click", async (ev) => {
              ev.stopPropagation();
              commitAgent();
              try {
                const nextCfg = await this.acpSelectConfig(agentId, cfg.thoughtOption, o.value);
                if (nextCfg) meta.config = nextCfg;
                this._acpRefreshAllModelPills();
                renderReady(meta);
              } catch (e) { this.setStatus(state, "切换思考深度失败：" + (e.message || e), "error"); }
            });
            sideCol.appendChild(rb);
          }
          hasPrevBlock = true;
        }

        // 2) Speed (Fast mode) & 2-state toggles (e.g. Claude Ultracode)
        const switches = [];
        if (cfg.speedOption) switches.push({ opt: cfg.speedOption, prefix: "⚡ " });
        for (const t of (cfg.toggleOptions || [])) switches.push({ opt: t, prefix: "" });
        if (switches.length) {
          addSep();
          for (const { opt, prefix } of switches) {
            if (opt.togglePair) {
              const isOn = opt.currentValue === opt.togglePair.on.value;
              const sw = this._el(doc, "div", "aireader-switch-row");
              if (opt.description) sw.title = opt.description;
              sw.style.color = C.fg;
              sw.appendChild(this._el(doc, "span", "", prefix + opt.name));
              const pill = this._el(doc, "span", "aireader-switch-pill", isOn ? "开" : "关");
              pill.style.cssText += ";color:" + (isOn ? "#fff" : C.muted) + ";background:" + (isOn ? C.accent : "transparent") + ";border-color:" + (isOn ? "transparent" : C.border) + ";";
              sw.appendChild(pill);
              sw.addEventListener("mouseenter", () => { sw.style.background = C.hover; });
              sw.addEventListener("mouseleave", () => { sw.style.background = "transparent"; });
              sw.addEventListener("click", async (ev) => {
                ev.stopPropagation();
                commitAgent();
                const targetVal = isOn ? opt.togglePair.off.value : opt.togglePair.on.value;
                try {
                  const nextCfg = await this.acpSelectConfig(agentId, opt, targetVal);
                  if (nextCfg) meta.config = nextCfg;
                  this._acpRefreshAllModelPills();
                  renderReady(meta);
                } catch (e) { this.setStatus(state, "切换选项失败：" + (e.message || e), "error"); }
              });
              sideCol.appendChild(sw);
            } else if (opt.options && opt.options.length) {
              cfg.extraOptions = (cfg.extraOptions || []).concat([opt]);
            }
          }
          hasPrevBlock = true;
        }

        // 3) Extra multi-choice options (e.g. Claude Agent persona, Codex Collaboration mode) as compact selects
        if (cfg.extraOptions && cfg.extraOptions.length) {
          addSep();
          for (const ex of cfg.extraOptions) {
            if (!ex.options || !ex.options.length) continue;
            const lbl = this._el(doc, "div", "aireader-side-title", ex.name);
            lbl.style.color = C.muted;
            sideCol.appendChild(lbl);
            const sel = this._el(doc, "select", "aireader-side-select");
            sel.style.cssText += ";color:" + C.fg + ";background:" + C.bg + ";border-color:" + C.border + ";font-family:" + this._UIFONT + ";";
            for (const o of ex.options) {
              const op = this._el(doc, "option", "", o.name);
              op.value = o.value;
              if (o.value === ex.currentValue) op.selected = true;
              sel.appendChild(op);
            }
            sel.addEventListener("click", (ev) => ev.stopPropagation());
            sel.addEventListener("change", async (ev) => {
              ev.stopPropagation();
              commitAgent();
              try {
                const nextCfg = await this.acpSelectConfig(agentId, ex, sel.value);
                if (nextCfg) meta.config = nextCfg;
                this._acpRefreshAllModelPills();
                renderReady(meta);
              } catch (e) { this.setStatus(state, "切换配置失败：" + (e.message || e), "error"); }
            });
            sideCol.appendChild(sel);
          }
        }
        grid.appendChild(sideCol);
      }
      wrap.appendChild(grid);
      wrap.appendChild(renderFooter(meta));
      this._positionMenu(state, state.modelMenu, state.modelPill);
    };

    // Loading state (shows helpful npx hint on first Claude Code / Codex cold start)
    wrap.textContent = "";
    const agent = this._acpAgentById(agentId);
    const discHit = (this._acpDiscoveryCache || []).find((d) => d.agent && d.agent.id === agentId);
    const isNpx = !!(discHit && discHit.resolvedVia === "npx");
    const loading = this._el(doc, "div", "", isNpx
      ? ("正在启动 " + ((agent && agent.name) || agentId) + "（首次经 npx 拉取适配器可能需要 10–30 秒）…")
      : ("正在连接 " + ((agent && agent.name) || agentId) + " (ACP) 获取模型与配置…"));
    loading.style.cssText = "color:" + C.muted + ";font-size:11.5px;line-height:1.5;padding:10px 4px;";
    wrap.appendChild(loading);
    wrap.appendChild(renderFooter(null));
    this._positionMenu(state, state.modelMenu, state.modelPill);

    try {
      const meta = await this.acpProbeAgent(agentId, { force: !!force });
      if (this._isACP() && this._acpActiveAgentId() === agentId) this._acpRefreshAllModelPills();
      renderReady(meta);
    } catch (e) {
      if (isStale()) return;
      wrap.textContent = "";
      const errBox = this._el(doc, "div", "", this._acpFriendlyError(e, agentId));
      errBox.style.cssText = "color:#e5534b;font-size:11.5px;line-height:1.45;padding:6px 4px;white-space:pre-wrap;";
      wrap.appendChild(errBox);
      wrap.appendChild(renderFooter(null));
      this._positionMenu(state, state.modelMenu, state.modelPill);
    }
  },

  closeModelMenu(state) {
    if (state._onDoc) { try { state.doc.removeEventListener("click", state._onDoc); } catch (e) {} state._onDoc = null; }
    if (state.modelMenu) { state.modelMenu.remove(); state.modelMenu = null; }
  },

  async populateModels(state, wrap, searchInput) {
    const C = this._menuColors(state.doc);
    let allIds = [];
    const render = (ids) => {
      allIds = ids;
      const q = (searchInput && searchInput.value || "").trim().toLowerCase();
      const filtered = q ? ids.filter((id) => id.toLowerCase().includes(q)) : ids;
      const cur = this.getPref("model");
      wrap.textContent = "";
      if (!filtered.length) {
        const empty = this._el(state.doc, "div", "", "没有匹配的模型");
        empty.style.cssText = "color:" + C.muted + ";font-family:" + this._UIFONT + ";padding:6px 9px;";
        wrap.appendChild(empty);
        return;
      }
      for (const id of filtered) {
        const on = id === cur;
        const it = this._el(state.doc, "div", "aireader-modelitem" + (on ? " aireader-modelitem-on" : ""), id);
        // Explicit colour + font so model names are legible, and flex:0 0 auto
        // + line-height so the flex column (fixed max-height, many items) does
        // NOT crush each row to a clipped sliver.
        it.style.cssText += ";color:" + (on ? C.accent : C.fg) + ";font-family:" + this._UIFONT + ";font-size:12px;line-height:1.6;flex:0 0 auto;" + (on ? "font-weight:600;" : "");
        it.addEventListener("mouseenter", () => { it.style.background = C.hover; });
        it.addEventListener("mouseleave", () => { it.style.background = "transparent"; });
        it.addEventListener("click", (ev) => { ev.stopPropagation(); Zotero.Prefs.set("aireader.model", id); this.updateModelPill(state); this.closeModelMenu(state); });
        wrap.appendChild(it);
      }
    };
    if (searchInput) {
      searchInput.addEventListener("click", (ev) => ev.stopPropagation());
      searchInput.addEventListener("input", () => { if (allIds.length) render(allIds); });
      searchInput.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") {
          ev.stopPropagation();
          if (searchInput.value) { searchInput.value = ""; if (allIds.length) render(allIds); }
          else this.closeModelMenu(state);
        }
      });
    }
    const msg = (t) => { wrap.textContent = t; wrap.style.cssText += ";color:" + C.muted + ";font-family:" + this._UIFONT + ";padding:6px 9px;"; };
    const k = String(this.getPref("apiKey") || "");
    const cacheKey = [this._normBase(), this._fmt(), k.length + ":" + k.slice(-6)].join("|");
    if (state.modelList && state.modelList.length && state.modelListKey === cacheKey) { render(state.modelList); return; }
    msg("加载模型中…");
    try {
      const ids = await this.fetchModels();
      if (ids && ids.length) {
        state.modelList = ids;
        state.modelListKey = cacheKey;
        render(ids);
      } else {
        state.modelList = null;
        state.modelListKey = null;
        msg("未获取到模型列表");
      }
    } catch (e) { msg("加载失败: " + (e.message || e)); }
  },

  async fetchModels() {
    const base = this._normBase();
    if (!base) throw new Error("Base URL 未设置");
    const key = this.getPref("apiKey");
    if (!key) throw new Error("API Key 未设置");
    // Send both auth schemes so it works for OpenAI- and Anthropic-style gateways.
    const resp = await fetch(base + "/models", {
      headers: { Authorization: "Bearer " + key, "x-api-key": key, "anthropic-version": "2023-06-01" },
    });
    const raw = await resp.text();
    if (!resp.ok) throw new Error("HTTP " + resp.status + " " + raw.slice(0, 160));
    const data = JSON.parse(raw);
    const arr = Array.isArray(data.data) ? data.data : (Array.isArray(data) ? data : []);
    return arr.map((x) => (x && (x.id || x.name)) || x).filter((x) => typeof x === "string");
  },

  setStatus(state, msg, kind) {
    state.status.textContent = msg || "";
    state.status.className = "aireader-status" + (kind ? " aireader-status-" + kind : "");
  },
  // Elapsed-seconds ticker for silent waits (prefill before the first token, the
  // blocking vision call, tool execution). Turns a static "正在思考…" into
  // "正在思考… · 8s" so a long wait reads as alive, not frozen.
  _startWait(state, label) {
    this._stopWait(state);
    const t0 = Date.now();
    const tick = () => {
      const s = Math.round((Date.now() - t0) / 1000);
      this.setStatus(state, s >= 1 ? (label + " · " + s + "s") : label, "busy");
      try { state._waitTimer = setTimeout(tick, 1000); if (state._waitTimer && state._waitTimer.unref) state._waitTimer.unref(); } catch (e) {}
    };
    tick();
  },
  _stopWait(state) {
    if (state && state._waitTimer) { try { clearTimeout(state._waitTimer); } catch (e) {} state._waitTimer = null; }
  },

  async hydrate(body, item, doc) {
    const state = this._bodyState.get(body);
    if (!state) return;
    state.item = item;
    try {
      const att = await this.resolveAttachment(item);
      state.attachment = att;
      if (!att) { this.setStatus(state, "No attachment found for this item.", "muted"); this.setComposerEnabled(state, false); return; }
      this.setComposerEnabled(state, true);
      this._lruSet(this._panels, att.key, state, 20);

      // blocks: memory -> disk
      let blocks = this._lruGet(this._blockStore, att.key);
      if (!blocks) { const disk = await this.loadCache(att); if (disk && disk.blocks) { blocks = disk.blocks; this._lruSet(this._blockStore, att.key, blocks, 40); } }
      if (blocks) state.blocks = blocks;

      // Now the document type is known: hide features it can't support (region
      // highlight on HTML/snapshot) and re-render the capability-gated chips.
      try {
        const caps = this._docCaps(att);
        if (state.agentBtn) state.agentBtn.style.display = caps.annotate ? "" : "none";
        this.renderChips(state);
      } catch (e) { this.log("caps gating: " + e); }

      // conversation: memory -> disk (coalesced; don't cache empty [] so browsing
      // items without chats never evicts active conversations from _chatStore)
      const hist = await this._ensureChatLoaded(att, false);
      this.renderChatHistory(state, hist);
      this._renderBasket(state); // reflect comparison-basket state for this paper
      this.setStatus(state, "", "muted");
    } catch (e) { this.log("hydrate error: " + e); this.setStatus(state, this._friendlyError(e), "error"); }
  },

  requireKey(state) {
    if (this._isACP && this._isACP()) {
      const agent = this._acpActiveAgent && this._acpActiveAgent();
      if (!agent) {
        this.setStatus(state, "请先在设置里选择或添加一个 ACP Agent。", "error");
        try { Zotero.Utilities.Internal.openPreferences(this._prefPaneID); } catch (e) {}
        return false;
      }
      return true;
    }
    if (!this.getPref("apiKey")) { this.setStatus(state, "先在设置里填 API Key。", "error"); Zotero.Utilities.Internal.openPreferences(this._prefPaneID); return false; }
    return true;
  },

  // Collapsible thinking block rendered inside an assistant bubble for ACP agent_thought_chunk.
  _ensureThoughtBox(state, bubble, insertBefore) {
    if (bubble._thoughtBox) return bubble._thoughtBox;
    const doc = state.doc;
    const box = this._el(doc, "div", "aireader-thought");
    const hdr = this._el(doc, "div", "aireader-thought-hdr");
    hdr.appendChild(this._el(doc, "span", "aireader-tool-arrow", "›"));
    const label = this._el(doc, "span", "", "💭 思考过程");
    hdr.appendChild(label);
    const body = this._el(doc, "div", "aireader-thought-body");
    hdr.addEventListener("click", () => box.classList.toggle("aireader-thought-open"));
    box.appendChild(hdr);
    box.appendChild(body);
    if (insertBefore && insertBefore.parentNode === bubble) bubble.insertBefore(box, insertBefore);
    else bubble.appendChild(box);
    bubble._thoughtBox = { box, label, body, text: "" };
    return bubble._thoughtBox;
  },

  // Orca-inspired quiet approval card inside an assistant bubble: compact action
  // buttons + collapsible Details toggle for JSON args + Escape-to-decline.
  _renderAcpPermissionCard(state, bubble, params, info) {
    const doc = state.doc;
    const tc = (params && params.toolCall) || {};
    const options = Array.isArray(params && params.options) ? params.options : [];
    const agent = this._acpAgentById(info && info.agentId);
    const agentName = (agent && agent.name) || (info && info.agentId) || "ACP Agent";
    const toolTitle = tc.title || tc.name || "外部工具";
    const rawIn = tc.rawInput || tc.args;
    let detailsStr = "";
    if (rawIn && typeof rawIn === "object" && Object.keys(rawIn).length) {
      try { detailsStr = JSON.stringify(rawIn, null, 2).slice(0, 1200); } catch (e) {}
    }

    const card = this._el(doc, "div", "aireader-perm");
    card.tabIndex = -1;
    const title = this._el(doc, "div", "aireader-perm-title",
      (info && info.isFirstTrust) ? ("🔐 首次授权 · " + agentName) : ("🔐 权限请求 · " + toolTitle));
    const descText = (info && info.isFirstTrust)
      ? (agentName + " 请求执行「" + toolTitle + "」。确认信任后，本 Agent 后续工具调用将默认放行（可随时在设置里调整）。")
      : ("工具：" + toolTitle + (tc.kind ? (" (" + tc.kind + ")") : ""));
    const desc = this._el(doc, "div", "aireader-perm-desc", descText);
    const detailsBox = detailsStr ? this._el(doc, "div", "aireader-perm-details", detailsStr) : null;
    const btns = this._el(doc, "div", "aireader-perm-btns");
    card.appendChild(title);
    card.appendChild(desc);
    if (detailsBox) card.appendChild(detailsBox);
    card.appendChild(btns);
    bubble.appendChild(card);
    try { state.chatMsgs.scrollTop = state.chatMsgs.scrollHeight; } catch (e) {}

    return new Promise((resolve) => {
      let done = false;
      const finish = (decision, summaryText) => {
        if (done) return;
        done = true;
        btns.remove();
        desc.remove();
        if (detailsBox) detailsBox.remove();
        title.textContent = summaryText;
        title.className = "aireader-perm-done";
        resolve(decision);
      };
      const mkBtn = (label, kindCls, onClick) => {
        const b = this._el(doc, "button", "aireader-perm-btn" + (kindCls ? (" " + kindCls) : ""), label);
        b.addEventListener("click", (ev) => { ev.stopPropagation(); onClick(); });
        btns.appendChild(b);
      };

      if (info && info.isFirstTrust) {
        mkBtn("✓ 信任并默认放行（推荐）", "aireader-perm-btn-primary", () => finish({ allow: true, always: true, trustAgent: true }, "✓ 已信任 " + agentName + "（后续默认放行）"));
        mkBtn("仅本次允许", "", () => finish({ allow: true, always: false }, "✓ 已允许本次：" + toolTitle));
        mkBtn("拒绝", "aireader-perm-btn-ghost", () => finish({ allow: false }, "✕ 已拒绝：" + toolTitle));
      } else if (options.length) {
        const LABELS = { allow_always: "始终允许", allow_once: "允许本次", reject_once: "拒绝", reject_always: "始终拒绝" };
        for (const o of options) {
          const isAllow = o.kind === "allow_once" || o.kind === "allow_always";
          const lbl = LABELS[o.kind] || o.name || o.optionId;
          const cls = o.kind === "allow_once" ? "aireader-perm-btn-primary" : (!isAllow ? "aireader-perm-btn-ghost" : "");
          mkBtn(lbl, cls, () => finish({ optionId: o.optionId, allow: isAllow }, (isAllow ? "✓ " : "✕ ") + lbl + " · " + toolTitle));
        }
      } else {
        mkBtn("允许", "aireader-perm-btn-primary", () => finish({ allow: true }, "✓ 已允许：" + toolTitle));
        mkBtn("拒绝", "aireader-perm-btn-ghost", () => finish({ allow: false }, "✕ 已拒绝：" + toolTitle));
      }

      if (detailsBox) {
        const detBtn = this._el(doc, "button", "aireader-perm-btn aireader-perm-btn-ghost", "详情 ▾");
        detBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const open = detailsBox.classList.toggle("aireader-perm-details-open");
          detBtn.textContent = open ? "详情 ▴" : "详情 ▾";
        });
        btns.appendChild(detBtn);
      }

      card.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") {
          ev.preventDefault();
          ev.stopPropagation();
          finish({ allow: false }, "✕ 已取消：" + toolTitle);
        }
      });
    });
  },

  // Render external (non-Zotero) ACP tool calls in the existing tool timeline,
  // filtering out internal MCP schema/media reads, Zotero MCP duplicates, and
  // follow-up status-only tool_call_update frames for ignored toolCallIds.
  _acpRenderExternalTool(state, toolLog, extMap, update, ensureToolLog) {
    if (!update || !update.toolCallId) return;
    const id = update.toolCallId;
    const existing = extMap.get(id);
    if (existing && existing.ignored) return;
    if (this._acpIsZoteroToolCall && this._acpIsZoteroToolCall(update)) {
      extMap.set(id, { ignored: true });
      return;
    }
    const status = String(update.status || "");
    const outcome = status === "completed" ? "✓" : (status === "failed" || status === "error" ? "✕ 失败" : "…");
    if (!existing) {
      // Ignore bare status-only updates that carry neither name nor title.
      if (!update.name && !update.title && !update.kind) return;
      if (ensureToolLog) ensureToolLog();
      const label = update.name || update.kind || "工具";
      const brief = update.title || "";
      const el = this._renderToolBlock(state, toolLog, { label, brief, outcome });
      extMap.set(id, { el });
    } else if (existing.el) {
      const outEl = existing.el.querySelector && existing.el.querySelector(".aireader-tool-outcome");
      if (outEl) outEl.textContent = outcome;
      if (update.title) {
        const brEl = existing.el.querySelector && existing.el.querySelector(".aireader-tool-brief");
        if (brEl) brEl.textContent = update.title;
      }
    }
  },

  onClear(body) {
    const state = this._bodyState.get(body);
    if (!state || !state.attachment) return;
    const key = state.attachment.key;
    this._bumpChatEpoch(key);
    this._chatStore.delete(key);
    this.saveChat(state.attachment, []).catch(() => {});
    this._histSummary.delete(key); this._readStore.delete(key); this._figStore.delete(key); // reset continuous context too
    state.live = null;
    if (this.acpClearPaperSession) this.acpClearPaperSession(state.attachment).catch(() => {});
    state.chatMsgs.textContent = "";
    this.setStatus(state, "已清空对话。", "muted");
  },


  // systemPrompt / _customPrompt / _styleGuide moved to content/prompts.js

  // ---------------------------------------------------------------- chat UI
  renderChatHistory(state, hist) {
    state.chatMsgs.textContent = "";
    let lastUser = "";
    for (const m of hist) {
      if (m.role === "user") { this.appendUserMsg(state, m.content); lastUser = m.content; }
      else {
        const { msg, bubble } = this.appendAssistantMsg(state);
        this.enhanceMessage(state, bubble, m.content);
        // Artifact turns (share HTML / translation / one-pager / annotate) carry a
        // persisted `artifact` so the record + its "open" button survive a restart.
        if (m.artifact) this._renderArtifactButton(state, msg, m.artifact);
        else this.addAssistantActions(state, msg, m.content, lastUser);
      }
    }
  },

  // Persist a produced artifact (share page / translation / summary / annotation
  // run) as an assistant turn in the saved history so it reappears after a
  // restart and syncs across machines. `artifact` is carried verbatim through
  // the JSON-serialized history (local + synced note).
  async _persistArtifact(state, content, artifact) {
    try {
      const att = state && state.attachment;
      const key = att && att.key;
      if (!key) return;
      const ep = this._getChatEpoch(key);
      const hist = await this._ensureChatLoaded(att, true);
      if (this._getChatEpoch(key) !== ep) return; // cleared while loading
      const entry = { role: "assistant", content: content };
      if (artifact) entry.artifact = artifact;
      hist.push(entry);
      this.saveChat(att, hist).catch(() => {});
    } catch (e) { this.log("persistArtifact: " + e); }
  },
  // Rebuild an artifact's "open" action from the persisted record (on reload).
  _renderArtifactButton(state, msg, artifact) {
    try {
      const doc = state.doc;
      const row = this._el(doc, "div", "aireader-actions"); msg.appendChild(row);
      const a = this._el(doc, "span", "aireader-action", artifact.label || "打开"); row.appendChild(a);
      a.addEventListener("click", async () => {
        try {
          // 1) try the synced attachment; 2) fall back to the stored file path;
          // 3) last resort — re-materialize nothing, just report the path.
          let opened = false;
          if (artifact.kind === "attachment" && artifact.key) {
            const libID = (state.attachment && state.attachment.libraryID) || Zotero.Libraries.userLibraryID;
            const it = Zotero.Items.getByLibraryAndKey(libID, artifact.key);
            if (it) { let p = null; try { p = it.getFilePath && it.getFilePath(); } catch (e) {} if (p && this._openFile(p)) opened = true; }
          }
          if (!opened && artifact.path) opened = this._openFile(artifact.path);
          if (!opened) this.setStatus(state, "打不开分享文件（可能已被删除）。" + (artifact.path ? "路径：" + artifact.path : ""), "muted");
        } catch (e) { this.log("open artifact: " + e); }
      });
    } catch (e) { this.log("renderArtifactButton: " + e); }
  },

  appendUserMsg(state, text) {
    const msg = this._el(state.doc, "div", "aireader-msg aireader-msg-user");
    msg.appendChild(this._el(state.doc, "div", "aireader-bubble", text));
    state.chatMsgs.appendChild(msg);
    state.chatMsgs.scrollTop = state.chatMsgs.scrollHeight;
    return msg;
  },

  appendAssistantMsg(state) {
    const msg = this._el(state.doc, "div", "aireader-msg aireader-msg-assistant");
    const bubble = this._el(state.doc, "div", "aireader-bubble");
    msg.appendChild(bubble);
    state.chatMsgs.appendChild(msg);
    state.chatMsgs.scrollTop = state.chatMsgs.scrollHeight;
    return { msg, bubble };
  },

  addAssistantActions(state, msg, fullText, question) {
    const doc = state.doc;
    const row = this._el(doc, "div", "aireader-actions");
    const mkAction = (label) => { const a = this._el(doc, "span", "aireader-action", label); row.appendChild(a); return a; };

    const copy = mkAction("复制");
    copy.addEventListener("click", () => { try { Zotero.Utilities.Internal.copyTextToClipboard(fullText); copy.textContent = "已复制"; setTimeout(() => (copy.textContent = "复制"), 1200); } catch (e) {} });

    if (question) mkAction("重新生成").addEventListener("click", () => this._regen(state, msg, question));

    const note = mkAction("存为笔记");
    note.addEventListener("click", async () => {
      note.textContent = "存中…";
      try { await this.saveNoteFromText(state, fullText, question); note.textContent = "✓ 已存"; setTimeout(() => (note.textContent = "存为笔记"), 1500); }
      catch (e) { note.textContent = "存失败"; this.log("saveNoteFromText error: " + e); }
    });

    // Apply-all when the answer contains highlight/note directives.
    const dCount = (fullText.match(/\[\[(?:hl|note):B?\d+/g) || []).length;
    if (dCount > 0) {
      const applyAll = mkAction("应用全部划线 (" + dCount + ")");
      applyAll.addEventListener("click", async () => {
        if (applyAll._done || applyAll._busy) return; // avoid duplicate highlights on repeat clicks
        applyAll._busy = true;
        applyAll.textContent = "应用中…";
        const { count } = await this.autoApplyDirectives(state, fullText);
        applyAll.textContent = count ? ("✓ 已应用 " + count + " 处") : "未识别到";
        applyAll._done = count > 0; applyAll._busy = false;
      });
    }
    msg.appendChild(row);

    // Quick follow-ups below the actions.
    if (question !== null) {
      const fups = this._el(doc, "div", "aireader-followups");
      fups.appendChild(this._el(doc, "span", "aireader-followups-label", "追问"));
      const FOLLOWUPS = [["更详细", "请在上一条回答基础上展开讲得更详细，补充细节与例子。"], ["举个例子", "针对上一条回答，给一个具体例子帮助理解。"], ["继续", "继续补充上一条回答里没展开的要点。"], ["通俗点", "把上一条回答用更通俗、面向非专业读者的方式再讲一遍。"]];
      for (const [label, q] of FOLLOWUPS) {
        const c = this._el(doc, "button", "aireader-followup", label);
        c.addEventListener("click", () => this._send(state, q, { broad: false }));
        fups.appendChild(c);
      }
      msg.appendChild(fups);
    }
  },

  // Keep long conversations from silently losing their early turns: once the
  // history grows past TRIGGER, fold the older turns into one rolling summary
  // (stored per attachment) and keep only the most recent KEEP turns verbatim.
  async _compactHistory(key, hist) {
    const KEEP = 12, TRIGGER = 20;
    if (!hist || hist.length < TRIGGER) return;
    const older = hist.splice(0, hist.length - KEEP);
    const prev = this._histSummary.get(key) || "";
    const convo = older.map((m) => (m.role === "user" ? "用户：" : "助手：") + m.content).join("\n");
    try {
      const sum = await this.callLLM([
        { role: "system", content: "把以下对话压缩成要点笔记：保留已得出的结论、用户已问过的问题、表达过的偏好。简洁中文，分条。" },
        { role: "user", content: (prev ? "已有要点：\n" + prev + "\n\n新增对话：\n" : "") + convo },
      ]);
      this._histSummary.set(key, (sum || "").trim());
    } catch (e) { this.log("compact error: " + e); hist.unshift.apply(hist, older); }
  },


  // Rebuild assistant bubble. Prefer full Markdown + KaTeX rendering; fall back
  // to the lightweight line renderer if the libs are missing or anything throws
  // (so a render error can never blank the panel).
  enhanceMessage(state, bubble, text) {
    try {
      if (typeof marked !== "undefined" && marked && typeof marked.parse === "function") {
        this.renderRich(state, bubble, text, { artifacts: true });
        return;
      }
    } catch (e) { this.log("rich render failed, falling back: " + e); }
    this._renderLines(state, bubble, text);
  },

  // --- rich (markdown + math) ---
  _extractMath(text) {
    const maths = [];
    const stash = (tex, display) => { maths.push({ tex, display }); return "\u0000M" + (maths.length - 1) + "\u0000"; };
    let t = text;
    t = t.replace(/\$\$([\s\S]+?)\$\$/g, (m, tex) => stash(tex, true));
    t = t.replace(/\\\[([\s\S]+?)\\\]/g, (m, tex) => stash(tex, true));
    t = t.replace(/\\\(([\s\S]+?)\\\)/g, (m, tex) => stash(tex, false));
    t = t.replace(/(?<![\w$])\$(?!\s)([^\n$]+?)\$(?![\w$])/g, (m, tex) => stash(tex, false));
    return { t, maths };
  },

  _mathAndMarkdown(text) {
    const { t, maths } = this._extractMath(text || "");
    let html = marked.parse(t, { breaks: true, gfm: true });
    html = html.replace(/\u0000M(\d+)\u0000/g, (m, i) => {
      const o = maths[+i]; if (!o) return "";
      try { return (typeof katex !== "undefined") ? katex.renderToString(o.tex, { displayMode: o.display, throwOnError: false }) : o.tex; }
      catch (e) { return o.tex; }
    });
    return html;
  },

  // Parse untrusted HTML in an inert DOMParser document first (so <img src>
  // never fires a network request before sanitization in Zotero's privileged
  // chrome window), sanitize it, then return a live XHTML container for insertion.
  _parseSanitizedHTML(doc, html, isArtifact) {
    const win = (doc && doc.defaultView) || (typeof Zotero !== "undefined" && Zotero.getMainWindow && Zotero.getMainWindow());
    const DP = (win && win.DOMParser) || (typeof DOMParser === "function" ? DOMParser : null);
    if (DP && doc && typeof doc.importNode === "function") {
      try {
        const parsed = new DP().parseFromString("<!DOCTYPE html><html><body>" + (html || "") + "</body></html>", "text/html");
        const body = parsed && parsed.body;
        if (body) {
          if (isArtifact) this._sanitizeArtifact(body);
          else this._sanitize(body);
          const out = doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
          // NOTE: doc.importNode() CLONES without detaching from `body`, so
          // iterate siblings (NEVER `while (body.firstChild)` → infinite OOM loop!).
          for (let child = body.firstChild; child; child = child.nextSibling) {
            out.appendChild(doc.importNode(child, true));
          }
          return out;
        }
      } catch (e) {}
    }
    const tmp = doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
    // On a real XML/XHTML document (e.g. Zotero's chrome window), never feed
    // untrusted HTML into the XML fragment innerHTML parser (which throws on
    // void tags like <br> and allows xmlns="...xul" injection). Degrade safely.
    if (doc && doc.contentType && /xml/i.test(doc.contentType)) {
      tmp.textContent = html || "";
      return tmp;
    }
    tmp.innerHTML = html || "";
    if (isArtifact) this._sanitizeArtifact(tmp);
    else this._sanitize(tmp);
    return tmp;
  },

  renderRich(state, bubble, text, opts) {
    const doc = state.doc;
    const html = this._mathAndMarkdown(text);
    const tmp = this._parseSanitizedHTML(doc, html, false);
    bubble.textContent = "";
    bubble.classList.add("aireader-rich");
    while (tmp.firstChild) bubble.appendChild(tmp.firstChild);
    this._linkifyTokens(state, bubble);
    // Model-drawn diagrams render only on the FINAL pass (not mid-stream), so
    // an incomplete fenced block is never injected and SVG isn't rebuilt per delta.
    if (opts && opts.artifacts) { try { this._renderArtifacts(state, bubble); } catch (e) { this.log("artifacts: " + e); } }
  },

  // Strict fragment-only URL check (used for SVG url("#id") & <use href="#id">).
  _isFragmentRef(raw) {
    return /^#[A-Za-z0-9_.:-]+$/.test(String(raw || "").trim());
  },
  // Protocol whitelist for URL-bearing attributes.
  //   mode === "embed": auto-loaded subresources (src / poster / SVG <image href>)
  //     → ONLY raster data:image/ URIs (blocks remote tracking/exfil in chrome).
  //   mode === "nav": passive click links (<a href>)
  //     → fragments, http(s), mailto, zotero (strips ASCII control chars first).
  _isSafeUrl(raw, mode) {
    const cleaned = String(raw || "").replace(/[\u0000-\u0020]+/g, "");
    if (!cleaned) return true;
    if (mode === "embed") {
      return /^data:image\/(?:png|jpe?g|gif|webp);base64,/i.test(cleaned);
    }
    if (cleaned.startsWith("#")) return true;
    return /^(?:https?:\/\/|mailto:|zotero:\/\/|data:image\/(?:png|jpe?g|gif|webp);base64,)/i.test(cleaned);
  },

  // Quote-aware CSS comment stripper: keeps quoted string tokens verbatim so
  // `a:"/*"; background:url(evil); b:"*/"` can NEVER hide declarations inside
  // fake comments. Returns null on unclosed quotes or CSS backslash escapes.
  _stripCssCommentsSafe(raw) {
    const s = String(raw || "");
    if (/\\/.test(s)) return null; // reject CSS hex escapes like \75rl(...) / @\69mport
    // Check quote balance across non-comment tokens
    const out = s.replace(/("(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*')|\/\*[\s\S]*?\*\//g, (_m, str) => (str || ""));
    // If a stray unclosed quote or unclosed `/*` remains, reject fail-closed.
    const noQuoted = out.replace(/"[^"\r\n]*"|'[^'\r\n]*'/g, "");
    if (/["']|\/\*/.test(noQuoted)) return null;
    return out;
  },

  // Sanitize a CSS stylesheet or inline style value: quote-aware comment strip,
  // reject backslash escapes / :host / position:fixed|sticky / @import /
  // image-set(), and whitelist url(...) to strict `#fragment` references.
  _sanitizeCssText(css) {
    const s0 = this._stripCssCommentsSafe(css);
    if (s0 == null) return "";
    let s = s0;
    s = s.replace(/@import[^;]*;?/gi, "");
    s = s.replace(/:host(?:-context)?\b[^{]*\{[^}]*\}/gi, "");
    s = s.replace(/position\s*:\s*(?:fixed|sticky)\b[^;}"']*/gi, "position:relative");
    s = s.replace(/image-set\s*\([^)]*\)/gi, "none");
    s = s.replace(/(?:expression\s*\(|javascript:|vbscript:)/gi, "none");
    s = s.replace(/url\s*\(([^)]*)\)/gi, (_m, inner) => {
      let v = String(inner || "").trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1).trim();
      return this._isFragmentRef(v) ? ("url(" + JSON.stringify(v) + ")") : "none";
    });
    return s;
  },

  // Sanitize an inline `style="..."` attribute, returning the clean string to
  // write back (or null to remove the attribute entirely).
  _sanitizeInlineStyle(val) {
    const s = this._stripCssCommentsSafe(val);
    if (s == null) return null;
    if (/(?:expression\s*\(|image-set\s*\(|javascript:|vbscript:|@import|:host\b|position\s*:\s*(?:fixed|sticky)\b)/i.test(s)) return null;
    let bad = false;
    const cleaned = s.replace(/url\s*\(([^)]*)\)/gi, (_m, inner) => {
      let v = String(inner || "").trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1).trim();
      if (!this._isFragmentRef(v)) { bad = true; return "none"; }
      return "url(" + JSON.stringify(v) + ")";
    });
    return bad ? null : cleaned;
  },

  _sanitizeTree(root, keepStyle) {
    try {
      const badTags = (keepStyle ? "" : "style,") +
        "script,iframe,object,embed,link,meta,base,form,input,button,textarea,select,foreignObject,set,animate,animateTransform,animateMotion,handler";
      root.querySelectorAll(badTags).forEach((n) => n.remove());
      if (keepStyle) {
        root.querySelectorAll("style").forEach((st) => {
          st.textContent = this._sanitizeCssText(st.textContent || "");
        });
      }
      const EMBED_ATTRS = new Set(["src", "poster"]);
      const LINK_ATTRS = new Set(["href", "xlink:href"]);
      const BAD_ATTRS = new Set(["srcdoc", "srcset", "formaction", "action", "background", "dynsrc", "lowsrc", "ping"]);
      const EMBED_TAGS = new Set(["image", "feimage", "img", "video", "audio", "source", "track"]);
      const SVG_URL_ATTRS = new Set(["fill", "stroke", "filter", "mask", "clip-path", "marker-start", "marker-mid", "marker-end", "cursor"]);
      root.querySelectorAll("*").forEach((el) => {
        const tag = String(el.localName || el.tagName || "").toLowerCase();
        if (tag === "use") {
          const ref = (el.getAttribute && (el.getAttribute("href") || el.getAttribute("xlink:href"))) || "";
          if (!this._isFragmentRef(ref)) { el.remove(); return; }
        }
        for (const a of Array.from(el.attributes)) {
          const n = a.name.toLowerCase();
          if (n.startsWith("on") || BAD_ATTRS.has(n)) { el.removeAttribute(a.name); continue; }
          if (EMBED_ATTRS.has(n)) {
            if (!this._isSafeUrl(a.value, "embed")) el.removeAttribute(a.name);
            continue;
          }
          if (LINK_ATTRS.has(n)) {
            if (tag === "use") {
              if (!this._isFragmentRef(a.value)) el.removeAttribute(a.name);
            } else if (EMBED_TAGS.has(tag)) {
              if (!this._isSafeUrl(a.value, "embed")) el.removeAttribute(a.name);
            } else {
              if (!this._isSafeUrl(a.value, "nav")) el.removeAttribute(a.name);
            }
            continue;
          }
          if (n === "style") {
            const clean = this._sanitizeInlineStyle(a.value);
            if (clean == null) el.removeAttribute(a.name);
            else if (typeof el.setAttribute === "function") el.setAttribute(a.name, clean);
            continue;
          }
          if (SVG_URL_ATTRS.has(n) || /(?:url|image-set)\s*\(/i.test(a.value || "")) {
            const clean = this._sanitizeInlineStyle(a.value);
            if (clean == null) el.removeAttribute(a.name);
            else if (clean !== a.value && typeof el.setAttribute === "function") el.setAttribute(a.name, clean);
          }
        }
      });
    } catch (e) {}
  },

  // Strip anything executable from model-produced HTML before insertion.
  _sanitize(root) { this._sanitizeTree(root, false); },

  // ---- model-drawn diagrams (svg / html) ----
  // Diagrams are rendered by injecting the model's SVG/HTML inline, after a
  // diagram-sanitize pass (strips script/iframe/foreignObject/on*/unsafe URLs
  // but KEEPS sanitized <style> for SVG fidelity). This is the same path that
  // renders Markdown, so it works where iframes don't: Zotero's privileged
  // XUL-hosted panel renders neither a sandboxed srcdoc iframe nor a same-origin
  // local-page iframe (both stayed blank), and injecting a <script> into the
  // window is CSP-blocked — so a DOM-dependent lib like mermaid can't run here
  // at all. We steer the model to SVG; a stray ```mermaid block degrades to
  // readable source.
  _sanitizeArtifact(root) { this._sanitizeTree(root, true); },
  // Replace ```svg / ```html fenced blocks with inline diagrams; a ```mermaid
  // block (which can't render here) shows readable, wrapping source instead.
  // Runs only on the FINAL render (not mid-stream).
  _renderArtifacts(state, root) {
    const doc = state.doc;
    let codes;
    try { codes = root.querySelectorAll("pre > code"); } catch (e) { return; }
    const KIND = { "language-mermaid": "mermaid", "language-svg": "svg", "language-html": "html", "language-xml": "svg" };
    Array.from(codes || []).forEach((code) => {
      let kind = null;
      for (const cls of ((code.className || "") + "").split(/\s+/)) if (KIND[cls]) { kind = KIND[cls]; break; }
      if (!kind) return;
      const src = code.textContent || "";
      if ((kind === "svg") && !/<svg[\s>]/i.test(src)) return;
      if ((kind === "html") && !/[<&]/.test(src)) return;
      const pre = code.parentNode;
      if (!pre || !pre.parentNode) return;
      try {
        const wrap = this._el(doc, "div", "aireader-artifact aireader-artifact-" + kind);
        if (kind === "mermaid") {
          wrap.appendChild(this._el(doc, "div", "aireader-artifact-src", src)); // readable source (no DOM-lib renderer available)
        } else {
          // Isolate diagram <style> inside a closed Shadow DOM nested inside a
          // `contain:content; overflow:hidden; position:relative` wrapper so
          // untrusted model CSS (including :host or position:fixed) can never
          // escape into Zotero's top-level chrome window.
          try { wrap.style.cssText = "contain:content;overflow:hidden;position:relative;"; } catch (e) {}
          const host = this._el(doc, "div", "aireader-artifact-host");
          wrap.appendChild(host);
          let target = host;
          let keepStyle = false;
          if (typeof host.attachShadow === "function") {
            try { target = host.attachShadow({ mode: "closed" }); keepStyle = true; } catch (e) { target = host; keepStyle = false; }
          }
          const parsedWrap = this._parseSanitizedHTML(doc, src, keepStyle);
          while (parsedWrap.firstChild) target.appendChild(parsedWrap.firstChild);
          if (kind === "svg") { try { this._fitSvg(target); } catch (e) {} }
        }
        pre.parentNode.replaceChild(wrap, pre);
      } catch (e) { this.log("artifact replace: " + e); }
    });
  },

  // Make an injected SVG fluid: drop the fixed pixel width/height (which blew the
  // panel wider than the bubble), synthesize a viewBox from them when missing so
  // the aspect ratio is kept, and cap it to the container width.
  _fitSvg(wrap) {
    const svg = wrap.querySelector && wrap.querySelector("svg");
    if (!svg) return;
    const w = parseFloat(svg.getAttribute("width")), h = parseFloat(svg.getAttribute("height"));
    if (!svg.getAttribute("viewBox") && w > 0 && h > 0) svg.setAttribute("viewBox", "0 0 " + w + " " + h);
    svg.removeAttribute("width");
    svg.removeAttribute("height");
    try { svg.style.maxWidth = "100%"; svg.style.height = "auto"; } catch (e) {}
  },

  // "正在绘制…" placeholder shown while a diagram is still streaming (so the raw
  // SVG source never flashes). Appended once; survives across throttled renders
  // because we skip re-rendering the unchanged prose, keeping the spin animation.
  _showDrawing(state, el) {
    let d = el.querySelector && el.querySelector(".aireader-drawing");
    if (!d) { d = this._el(state.doc, "div", "aireader-drawing"); el.appendChild(d); state._drawT0 = Date.now(); }
    const s = Math.round((Date.now() - (state._drawT0 || Date.now())) / 1000);
    d.textContent = s >= 1 ? ("正在绘制图示… " + s + "s") : "正在绘制图示…";
  },
  _clearDrawing(el) {
    try { const d = el.querySelector && el.querySelector(".aireader-drawing"); if (d) d.remove(); } catch (e) {}
  },
  // Prose that precedes the first diagram fence (```svg|html|mermaid|xml), or null
  // if none has opened yet. Used to hide the diagram's raw source while streaming.
  _artifactCut(text) {
    const m = /```(?:svg|html|mermaid|xml)\b/i.exec(text || "");
    return m ? text.slice(0, m.index) : null;
  },

  // Walk rendered text nodes and turn [B<id>] / [[hl|note|fig:id]] into elements.
  _linkifyTokens(state, root) {
    const doc = state.doc;
    const re = /\[\[(?:hl|note|fig):B?\d+|\[B\d+(?:\s*[,，、\-–]\s*B?\d+)*\]/;
    const targets = [];
    try {
      const walker = doc.createTreeWalker(root, 4 /* SHOW_TEXT */);
      let n; while ((n = walker.nextNode())) { if (re.test(n.nodeValue)) targets.push(n); }
    } catch (e) { return; }
    for (const tn of targets) {
      const frag = doc.createDocumentFragment();
      this.renderInline(state, frag, tn.nodeValue);
      if (tn.parentNode) tn.parentNode.replaceChild(frag, tn);
    }
  },

  // --- fallback line renderer (no libs) ---
  _isTableRow(s) { return /^\s*\|.*\|\s*$/.test(s); },
  _isTableDelim(s) { return /\|/.test(s) && /^\s*\|?[\s:|-]+\|?\s*$/.test(s) && /-/.test(s); },
  _splitRow(s) {
    let t = s.trim();
    if (t.startsWith("|")) t = t.slice(1);
    if (t.endsWith("|")) t = t.slice(0, -1);
    return t.split("|").map((c) => c.trim());
  },
  _renderTable(state, bubble, headerLine, bodyLines) {
    const doc = state.doc;
    const wrap = this._el(doc, "div", "aireader-tablewrap");
    const table = this._el(doc, "table", "aireader-md-table");
    const thead = this._el(doc, "thead");
    const htr = this._el(doc, "tr");
    for (const c of this._splitRow(headerLine)) { const th = this._el(doc, "th"); this.renderInline(state, th, c); htr.appendChild(th); }
    thead.appendChild(htr); table.appendChild(thead);
    const tbody = this._el(doc, "tbody");
    for (const bl of bodyLines) {
      const tr = this._el(doc, "tr");
      for (const c of this._splitRow(bl)) { const td = this._el(doc, "td"); this.renderInline(state, td, c); tr.appendChild(td); }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody); wrap.appendChild(table); bubble.appendChild(wrap);
  },
  _renderLines(state, bubble, text) {
    const doc = state.doc;
    bubble.textContent = "";
    const lines = (text || "").split(/\r?\n/);
    let ul = null;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      // Fenced code block: ```[lang] … ``` — collect verbatim into a <pre> so the
      // fence markers never leak as literal text (this fallback runs when the full
      // Markdown renderer threw; without this, ``` lines show raw).
      if (/^(```|~~~)/.test(trimmed)) {
        ul = null;
        const fence = trimmed.slice(0, 3);
        const buf = [];
        let j = i + 1;
        for (; j < lines.length; j++) { if (lines[j].trim().startsWith(fence)) break; buf.push(lines[j]); }
        const pre = this._el(doc, "pre", "aireader-md-pre");
        pre.appendChild(this._el(doc, "code", "", buf.join("\n")));
        bubble.appendChild(pre);
        i = (j < lines.length) ? j : lines.length; // skip the closing fence (or to EOF if unterminated)
        continue;
      }
      // GFM table block: header row, delimiter row, then body rows.
      if (this._isTableRow(trimmed) && i + 1 < lines.length && this._isTableDelim(lines[i + 1].trim())) {
        ul = null;
        const body = [];
        let j = i + 2;
        while (j < lines.length && this._isTableRow(lines[j].trim())) { body.push(lines[j].trim()); j++; }
        this._renderTable(state, bubble, trimmed, body);
        i = j - 1;
        continue;
      }
      const isBullet = /^[-*•]\s+/.test(trimmed) || /^\d+[.)]\s+/.test(trimmed);
      if (isBullet) {
        if (!ul) { ul = this._el(doc, "ul", "aireader-md-ul"); bubble.appendChild(ul); }
        const li = this._el(doc, "li");
        this.renderInline(state, li, trimmed.replace(/^([-*•]|\d+[.)])\s+/, ""));
        ul.appendChild(li);
      } else {
        ul = null;
        if (!trimmed) continue;
        const p = this._el(doc, "div", "aireader-md-p");
        this.renderInline(state, p, trimmed.replace(/^#{1,6}\s+/, ""));
        bubble.appendChild(p);
      }
    }
    if (!bubble.childNodes.length) bubble.textContent = text || "";
  },

  renderInline(state, container, text) {
    const doc = state.doc;
    const byId = new Map((state.blocks || []).map((b) => [b.id, b]));
    const re = /\[\[(hl|note|fig):B?(\d+)(?:\|([^\]]*))?\]\]|(\[B\d+(?:\s*[,，、\-–]\s*B?\d+)*\])|\*\*([^*]+)\*\*|`([^`]+)`/g;
    let last = 0, m;
    while ((m = re.exec(text)) !== null) {
      if (m.index > last) container.appendChild(doc.createTextNode(text.slice(last, m.index)));
      last = re.lastIndex;
      if (m[1]) {
        const block = byId.get(Number(m[2]));
        if (block && block.position) {
          container.appendChild(m[1] === "fig"
            ? this.makeFigButton(state, block)
            : this.makeApplyButton(state, block, m[1], m[3] || ""));
        }
      } else if (m[4] !== undefined) {
        // one or more [B<id>] citations (incl. "[B1, B2]" / "[B1–B2]") → a badge each
        let any = false;
        for (const idStr of (m[4].match(/\d+/g) || [])) {
          const block = byId.get(Number(idStr));
          // A block is navigable if it has a geometric position (PDF) OR any text
          // we can full-text-search to (snapshot/EPUB/HTML). Don't depend on the
          // `anchor` flag — blocks cached by an older build won't have it.
          if (!block) continue;
          const canFind = !block.position && (block.query || (block.text && block.text.trim()));
          if (!block.position && !canFind) continue;
          if (any) container.appendChild(doc.createTextNode(" "));
          const label = block.position ? ("p" + block.pageLabel) : "🔗 原文";
          const badge = this._el(doc, "a", "aireader-ref", label);
          badge.addEventListener("click", (ev) => { ev.preventDefault(); AIReader.navigateTo(state.attachment.id, block); });
          badge.addEventListener("mouseenter", (ev) => this.showPreview(state, ev, block));
          badge.addEventListener("mouseleave", () => this.hidePreview(state));
          container.appendChild(badge);
          any = true;
        }
        if (!any) container.appendChild(doc.createTextNode(m[0]));
      } else if (m[5] !== undefined) {
        container.appendChild(this._el(doc, "strong", null, m[5]));
      } else if (m[6] !== undefined) {
        container.appendChild(this._el(doc, "code", "aireader-code", m[6]));
      }
    }
    if (last < text.length) container.appendChild(doc.createTextNode(text.slice(last)));
  },

  showPreview(state, ev, block) {
    const p = state.preview; if (!p) return;
    p.textContent = block.text || "";
    p.style.display = "block";
    try {
      const rootRect = state.body.getBoundingClientRect();
      const r = ev.target.getBoundingClientRect();
      p.style.left = Math.max(4, r.left - rootRect.left) + "px";
      p.style.top = (r.bottom - rootRect.top + 4) + "px";
    } catch (e) {}
  },
  hidePreview(state) { if (state.preview) state.preview.style.display = "none"; },

  makeApplyButton(state, block, kind, comment) {
    const doc = state.doc;
    const baseLabel = (kind === "note" ? "✎ 应用批注 p" : "✎ 应用划线 p") + block.pageLabel;
    const btn = this._el(doc, "a", "aireader-apply", baseLabel);
    btn.title = (comment ? comment + "\n\n" : "") + block.text.slice(0, 160);
    // Render the applied state: label (click → jump to PDF) + a ✕ to remove.
    const setApplied = () => {
      btn.textContent = "";
      btn.classList.add("aireader-apply-done");
      const lbl = this._el(doc, "span", "aireader-apply-label", "✓ 已标注 p" + block.pageLabel + " · 点击跳转");
      const del = this._el(doc, "span", "aireader-apply-del", "✕");
      del.title = "取消该标注";
      del.addEventListener("click", async (ev) => {
        ev.preventDefault(); ev.stopPropagation();
        if (btn._busy) return; btn._busy = true;
        try {
          // Sweep EVERY AI annotation at this block's spot. Applying both 划线
          // and 批注 to one block stacks two overlapping highlights; deleting
          // only one leaves the other ("颜色浅了一下还在"). The sweep clears all.
          let removed = 0;
          try { removed = await AIReader.removeAnnotationsForBlock(state.attachment, block); } catch (e) { AIReader.log("sweep remove: " + e); }
          // Fallback: nothing matched by spot (e.g. sortIndex drift) → delete the
          // exact annotation this button created.
          if (!removed) await AIReader.removeAnnotation(btn._ann, state.attachment);
          btn._ann = null; btn.classList.remove("aireader-apply-done"); btn.textContent = baseLabel;
        }
        catch (e) { del.textContent = "✕?"; del.title = "取消失败：" + (e.message || e); AIReader.log("remove annotation error: " + e); }
        finally { btn._busy = false; }
      });
      btn.appendChild(lbl); btn.appendChild(del);
    };
    btn.addEventListener("click", async (ev) => {
      ev.preventDefault();
      if (btn._busy) return;
      if (btn._ann) { AIReader.navigateTo(state.attachment.id, block); return; } // applied → jump to PDF
      btn._busy = true;
      btn.textContent = "…";
      try {
        btn._ann = (await AIReader.applyAnnotation(state.attachment, block, { type: "highlight", comment })) || true;
        setApplied();
      } catch (e) {
        btn.textContent = "✗ " + (e.message || "失败");
        AIReader.log("apply annotation error: " + e);
      } finally { btn._busy = false; }
    });
    return btn;
  },


  // One-line vision description of the top figures/tables, folded into a broad
  // summary so it reflects the figures, not just caption text. Bounded for cost.
  async _figureDigest(state, maxFigs) {
    maxFigs = maxFigs || 2;
    const figs = (state.blocks || []).filter((b) => (b.type === "image" || b.type === "table") && b.position).slice(0, maxFigs);
    if (!figs.length) return "";
    const lang = this.getPref("language") || "中文";
    const out = [];
    for (const b of figs) {
      try {
        const dataURI = await this.renderRegionDataURI(state.attachment, b);
        const messages = this.buildVisionMessages(this._fmt(), lang, "一句话说明这张" + this.figKind(b.type) + "（第" + b.pageLabel + "页）展示了什么、关键结论。", dataURI);
        const ans = await this.callLLM(messages);
        out.push("[B" + b.id + " p" + b.pageLabel + "] " + this.figKind(b.type) + "：" + (ans || "").trim().replace(/\s+/g, " "));
      } catch (e) { this.log("figDigest error: " + e); }
    }
    return out.length ? ("【图表视觉摘要】\n" + out.join("\n") + "\n\n") : "";
  },

  makeFigButton(state, block) {
    const btn = this._el(state.doc, "a", "aireader-apply aireader-figbtn", "🔍 看图 p" + block.pageLabel);
    btn.title = "渲染该区域并用多模态模型识图";
    btn.addEventListener("click", (ev) => { ev.preventDefault(); this.explainFigure(state, block); });
    return btn;
  },

  // Render the figure's PDF region to a PNG and have a multimodal model read it.
  async explainFigure(state, block) {
    if (!this.requireKey(state)) return;
    const att = state && state.attachment;
    const key = att && att.key;
    if (!key) return;
    const ep = this._getChatEpoch(key);
    const hist = await this._ensureChatLoaded(att, true);
    if (!state.attachment || state.attachment.key !== key) return; // panel switched while loading
    const label = "看图解释 p" + block.pageLabel;
    this.appendUserMsg(state, label);
    const { msg, bubble } = this.appendAssistantMsg(state);
    bubble.textContent = "正在渲染图像…";
    try {
      const dataURI = await this.renderRegionDataURI(att, block);
      bubble.textContent = "正在识图…";
      const idx = (state.blocks || []).findIndex((b) => b.id === block.id);
      const around = (state.blocks || []).slice(Math.max(0, idx - 2), idx + 3).map((b) => b.text).join("\n");
      const lang = this.getPref("language") || "中文";
      const prompt = "请结合论文语境解读这张" + this.figKind(block.type) + "（第" + block.pageLabel +
        "页）：它展示了什么、关键结论是什么。附近文字：\n" + around;
      const messages = this.buildVisionMessages(this._fmt(), lang, prompt, dataURI);
      const ans = await this.callLLM(messages);
      if (state.attachment && state.attachment.key === key) {
        bubble.textContent = "";
        this.enhanceMessage(state, bubble, ans);
        this.addAssistantActions(state, msg, ans, null);
      }
      if (this._getChatEpoch(key) === ep) {
        hist.push({ role: "user", content: label });
        hist.push({ role: "assistant", content: ans });
        this.saveChat(att, hist).catch(() => {});
      }
    } catch (e) {
      bubble.textContent = "看图失败: " + e.message;
      this.log("explainFigure error: " + e);
    }
  },

  // Create a temporary image annotation over the block's bbox, render it to a
  // cached PNG via the PDF worker, read it as a data URI, then clean up.
  async renderRegionDataURI(attachment, block) {
    if (!Zotero.PDFWorker || typeof Zotero.PDFWorker.renderAttachmentAnnotations !== "function") {
      throw new Error("渲染 API 不可用（需 Zotero PDF）");
    }
    const rects = block.position.rects;
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const r of rects) { x1 = Math.min(x1, r[0]); y1 = Math.min(y1, r[1]); x2 = Math.max(x2, r[2]); y2 = Math.max(y2, r[3]); }
    const json = {
      key: Zotero.Utilities.generateObjectKey(),
      type: "image",
      color: this.HILITE_COLOR,
      pageLabel: block.pageLabel === "?" ? "" : String(block.pageLabel),
      sortIndex: this.sortIndex(block),
      position: { pageIndex: block.position.pageIndex, rects: [[x1, y1, x2, y2]] },
    };
    const saved = await Zotero.Annotations.saveFromJSON(attachment, json);
    // Resolve the real annotation Item by key so toJSON works AND the temporary
    // annotation is reliably erased afterwards (otherwise it litters the PDF).
    let ann = (saved && typeof saved.eraseTx === "function") ? saved : null;
    if (!ann) { try { if (Zotero.Items.getByLibraryAndKey) ann = Zotero.Items.getByLibraryAndKey(attachment.libraryID, json.key) || null; } catch (e) {} }
    if (!ann) ann = saved;
    try {
      await Zotero.PDFWorker.renderAttachmentAnnotations(attachment.id);
      const j = await Zotero.Annotations.toJSON(ann);
      if (!j || !j.image) throw new Error("渲染结果为空");
      return j.image; // data:image/png;base64,...
    } finally {
      try {
        if (ann && typeof ann.eraseTx === "function") await ann.eraseTx();
        else if (Zotero.Items.getByLibraryAndKey) { const it = Zotero.Items.getByLibraryAndKey(attachment.libraryID, json.key); if (it && it.eraseTx) await it.eraseTx(); }
      } catch (e) {}
      try { await Zotero.Annotations.removeCacheImage(ann); } catch (e) {}
    }
  },

  buildVisionMessages(fmt, lang, prompt, dataURI) {
    const sys = { role: "system", content: "你是学术论文阅读助手，看图并用" + lang + "解读，简明准确。" };
    if (fmt === "anthropic") {
      const m = /^data:(image\/[a-z.+-]+);base64,([\s\S]*)$/i.exec(dataURI || "");
      const mediaType = m ? m[1] : "image/png";
      const b64 = m ? m[2] : String(dataURI || "").replace(/^data:image\/[a-z.+-]+;base64,/i, "");
      return [sys, { role: "user", content: [{ type: "text", text: prompt }, { type: "image", source: { type: "base64", media_type: mediaType, data: b64 } }] }];
    }
    if (fmt === "responses") {
      // OpenAI /responses uses input_text + input_image (image_url is a plain string).
      return [sys, { role: "user", content: [{ type: "input_text", text: prompt }, { type: "input_image", image_url: dataURI }] }];
    }
    // chat: OpenAI /chat/completions image_url object
    return [sys, { role: "user", content: [{ type: "text", text: prompt }, { type: "image_url", image_url: { url: dataURI } }] }];
  },

  // Is there already an AI-created annotation at this block's spot? Used to keep
  // auto-apply idempotent (re-running must not stack duplicates).
  _existingAIKeyAt(attachment, block) {
    if (!attachment || !block || !block.position || typeof attachment.getAnnotations !== "function") return null;
    const si = this.sortIndex(block);
    for (let a of (attachment.getAnnotations() || [])) {
      if (typeof a === "number") a = Zotero.Items.get(a);
      if (!a) continue;
      if (a.hasTag && a.hasTag("AI") && a.annotationSortIndex === si) return a.key || true;
    }
    return null;
  },


  // _multiSystemPrompt moved to content/prompts.js



  // ------------------------------------------------- reader selection popup
  onSelectionPopup(event) {
    try {
      const { doc, params, append, reader } = event;
      const text = params && params.annotation && params.annotation.text;
      if (!text || !text.trim()) return;
      if (!this._isBackendReady()) return;

      const win = doc.defaultView;
      const mq = (q) => { try { return !!(win && win.matchMedia(q).matches); } catch (e) { return false; } };
      const dark = mq("(prefers-color-scheme: dark)");
      const reduceT = mq("(prefers-reduced-transparency: reduce)");
      // Apple HIG "Liquid Glass" popover (webview approximation): translucent
      // blurred fill, hairline border, soft shadow; monochrome labels with a
      // single accent primary action; system-blue selection highlight.
      const fg = dark ? "#f5f5f7" : "#1d1d1f";
      const accent = dark ? "#0a84ff" : "#007aff";
      const border = dark ? "rgba(255,255,255,0.14)" : "rgba(0,0,0,0.08)";
      const glass = (dark ? "rgba(44,46,51," : "rgba(250,250,252,") + (reduceT ? "1)" : "0.72)");
      const filter = reduceT ? "none" : "blur(24px) saturate(1.4)";

      const wrap = doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
      wrap.style.cssText =
        "min-width:280px;max-width:460px;margin-top:6px;padding:5px;border-radius:13px;background:" + glass +
        ";-webkit-backdrop-filter:" + filter + ";backdrop-filter:" + filter +
        ";border:0.5px solid " + border + ";box-shadow:0 10px 34px rgba(0,0,0,0.22),0 1px 2px rgba(0,0,0,0.12)" +
        ";font-family:" + this._UIFONT + ";color:" + fg + ";";
      const mkSep = () => { const s = doc.createElementNS("http://www.w3.org/1999/xhtml", "div"); s.style.cssText = "height:0;border-top:0.5px solid " + border + ";margin:4px 8px;"; return s; };

      // result text — selectable so the user can copy with the mouse too
      const result = doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
      result.style.cssText = "display:none;margin:5px 7px 3px;padding-top:7px;border-top:0.5px solid " + border +
        ";max-width:440px;max-height:260px;overflow:auto;font-size:12px;line-height:1.5;white-space:pre-wrap;color:" + fg +
        ";user-select:text;-webkit-user-select:text;cursor:text;";

      // action row under a result (copy / write-to-annotation); hidden until a
      // result exists
      const actions = doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
      actions.style.cssText = "display:none;gap:8px;margin:2px 7px 4px;";
      const mkMini = (label) => {
        const b = doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
        b.textContent = label;
        b.style.cssText = "display:inline-flex;align-items:center;white-space:nowrap;cursor:pointer;padding:4px 10px;border-radius:7px;font-size:11.5px;font-weight:600;color:" + accent + ";background:transparent;border:0.5px solid " + border + ";margin-inline-end:8px;transition:background .08s,color .08s;";
        b.addEventListener("mouseenter", () => { b.style.background = accent; b.style.color = "#fff"; });
        b.addEventListener("mouseleave", () => { b.style.background = "transparent"; b.style.color = accent; });
        return b;
      };
      const lang = this.getPref("language") || "中文";
      let lastResult = "";
      const copyBtn = mkMini("复制");
      copyBtn.addEventListener("click", () => {
        if (!lastResult) return;
        const ok = AIReader._copyText(doc, lastResult);
        copyBtn.textContent = ok ? "已复制 ✓" : "复制失败";
        setTimeout(() => { copyBtn.textContent = "复制"; }, 1400);
      });
      const annoBtn = mkMini("写入 PDF 批注");
      annoBtn.addEventListener("click", async () => {
        if (!lastResult || annoBtn._busy) return; annoBtn._busy = true;
        const orig = annoBtn.textContent; annoBtn.textContent = "写入中…";
        try {
          const r = await AIReader.annotateSelection(reader, params.annotation, "AI 解释：" + lastResult);
          annoBtn.textContent = r.updated ? "已写入高亮批注 ✓" : "已加高亮+批注 ✓";
        } catch (e) { annoBtn.textContent = "写入失败"; AIReader.log("annotateSelection: " + e); }
        finally { annoBtn._busy = false; setTimeout(() => { annoBtn.textContent = orig; }, 1800); }
      });
      actions.appendChild(copyBtn); actions.appendChild(annoBtn);

      // resting (non-hover) style for an item, by role
      const restBg = "transparent";
      const mkItem = (label, primary, run) => {
        const b = doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
        const labelSpan = doc.createElementNS("http://www.w3.org/1999/xhtml", "span");
        labelSpan.textContent = label; b.appendChild(labelSpan);
        const restFg = primary ? accent : fg;
        b.style.cssText = "display:flex;align-items:center;cursor:pointer;padding:7px 12px;border-radius:8px;font-size:13px;line-height:1.25;white-space:nowrap;min-height:24px;transition:background .08s;background:" + restBg + ";color:" + restFg + ";font-weight:" + (primary ? "600" : "450") + ";";
        // Hover is driven ONLY by enter/leave and always resets on leave — no
        // "busy" guard, so the highlight can never get stuck after an async run.
        b.addEventListener("mouseenter", () => { b.style.background = accent; b.style.color = "#fff"; });
        b.addEventListener("mouseleave", () => { b.style.background = restBg; b.style.color = restFg; });
        b.addEventListener("click", () => run(b, labelSpan));
        return b;
      };
      // cancel flag for an in-flight stream; a "停止" chip flips it.
      const popupCancel = { v: false };
      const stopEl = mkMini("■ 停止");
      stopEl.style.display = "none";
      stopEl.addEventListener("click", () => { popupCancel.v = true; stopEl.textContent = "停止中…"; });

      // Stream a producer into the result area with live feedback. The result is
      // rendered as sanitized Markdown/KaTeX (same pipeline as the sidebar). Busy
      // state is shown ONLY via the label text + result area (never the background),
      // so it can't collide with hover styling.
      const renderMD = (t) => {
        try {
          const tmp = AIReader._parseSanitizedHTML(doc, AIReader._mathAndMarkdown(t), false);
          result.textContent = "";
          while (tmp.firstChild) result.appendChild(tmp.firstChild);
        } catch (e) { result.textContent = t; }
      };
      const runStream = (btn, labelSpan, baseLabel, waitText, showActions, streamRun) => async () => {
        if (btn._busy) return; btn._busy = true; popupCancel.v = false;
        labelSpan.textContent = baseLabel + " · " + waitText + " ⏳";
        result.style.display = "block"; result.style.color = fg; result.textContent = "⏳ " + waitText + "…";
        actions.style.display = "none"; lastResult = "";
        stopEl.textContent = "■ 停止"; stopEl.style.display = "inline-flex";
        let acc = "", lastR = 0;
        try {
          await streamRun((d) => {
            acc += d; const now = Date.now();
            if (now - lastR > 90) { lastR = now; renderMD(acc); try { result.scrollTop = result.scrollHeight; } catch (e) {} }
          }, () => popupCancel.v);
          lastResult = acc.trim();
          if (lastResult) renderMD(lastResult); else result.textContent = popupCancel.v ? "（已停止）" : "(空响应)";
          if (showActions && lastResult) actions.style.display = "flex";
          // Cache so the result survives the reader re-rendering this popup on
          // scroll (otherwise scrolling wiped the freshly-built DOM).
          if (lastResult) AIReader._popupCache = { text: text, raw: lastResult, showActions: !!showActions };
        } catch (e) { result.style.color = accent; result.textContent = "出错：" + (e.message || e); }
        finally { btn._busy = false; labelSpan.textContent = baseLabel; stopEl.style.display = "none"; }
      };

      wrap.appendChild(mkItem("问 AI（引用到侧栏）", true, (b) => {
        this.quoteSelection(reader, text);
        result.style.display = "block"; result.style.color = accent;
        result.textContent = "已引用到右侧输入框 →"; actions.style.display = "none"; lastResult = "";
      }));
      wrap.appendChild(mkSep());
      // AI 解释：流式输出 + Markdown 渲染，看得到论文相关段落 + 之前的对话历史；完成后出「复制 / 写入批注」
      wrap.appendChild(mkItem("AI 解释", false, (b, ls) =>
        runStream(b, ls, "AI 解释", "解释中", true, (onDelta, stop) => this.explainSelectionStream(reader, text, onDelta, stop))()));
      wrap.appendChild(mkItem("翻译", false, (b, ls) =>
        runStream(b, ls, "翻译", "翻译中", false, (onDelta, stop) => this.callLLMStream([{ role: "system", content: "You are a professional translator. Translate into " + lang + ". Output only the translation." }, { role: "user", content: text }], onDelta, stop))()));
      wrap.appendChild(result);
      stopEl.style.margin = "2px 7px 4px";
      wrap.appendChild(stopEl);
      wrap.appendChild(actions);
      // Restore a previous result for this exact selection: the reader rebuilds
      // this popup on scroll, which would otherwise erase the explanation.
      const cached = AIReader._popupCache;
      if (cached && cached.text === text && cached.raw) {
        lastResult = cached.raw;
        result.style.display = "block"; result.style.color = fg; renderMD(cached.raw);
        if (cached.showActions) actions.style.display = "flex";
      }
      append(wrap);
    } catch (e) { this.log("popup error: " + e); }
  },

  // Put the selection into the sidebar input as a quote and let the user type
  // their own question ("问 AI" / "在右侧问 AI"). Falls back to sending a
  // grounded explain if no live panel is available.
  quoteSelection(reader, text) {
    try {
      const att = Zotero.Items.get(reader.itemID); const key = att && att.key;
      const state = key && this._lruGet(this._panels, key);
      if (state && state.input && state.attachment && state.attachment.key === key) {
        const q = "关于这段原文：\n“" + text + "”\n\n我的问题是：";
        state.input.value = q;
        try {
          state.input.style.height = "auto";
          state.input.style.height = Math.min(140, state.input.scrollHeight) + "px";
          state.input.focus();
          state.input.setSelectionRange(q.length, q.length);
        } catch (e) {}
        return;
      }
    } catch (e) { this.log("quoteSelection error: " + e); }
    // No live panel → send a grounded explain so the user still gets an answer.
    this.askFromSelection(reader, "请结合上下文解释这段原文，并指出它在论文中的作用：\n“" + text + "”", text);
  },

  // Route a reader selection into the sidebar chat (live panel if present,
  // else run headless and store so it appears when the panel opens).
  // `message` is sent verbatim; `anchor` (raw selection) drives retrieval.
  async askFromSelection(reader, message, anchor) {
    const q = message;
    const sel = anchor || message;
    let key = null;
    try { const att = Zotero.Items.get(reader.itemID); key = att && att.key; } catch (e) {}
    const state = key && this._lruGet(this._panels, key);
    if (state && state.attachment && state.attachment.key === key) { this._send(state, q, { broad: false }); return; }
    // headless fallback
    try {
      const att = Zotero.Items.get(reader.itemID);
      let blocks = this._lruGet(this._blockStore, key);
      if (!blocks) { blocks = await this.extractBlocks(att.id); if (blocks) this._lruSet(this._blockStore, key, blocks, 40); }
      const hist = await this._ensureChatLoaded(att, true);
      hist.push({ role: "user", content: q });
      const ctx = blocks ? this.buildRetrievedContext(blocks, sel) : "";
      const messages = [{ role: "system", content: this.systemPrompt(ctx) }, ...hist.slice(-12)];
      const ans = await this.callLLM(messages);
      hist.push({ role: "assistant", content: ans });
      this.saveChat(att, hist).catch(() => {});
    } catch (e) { this.log("askFromSelection headless error: " + e); }
  },

  // Build the grounded message list for explaining a selection: inject the
  // paper's most-relevant blocks (retrieval on the selection) AND the recent
  // conversation so the explanation builds on what we've already discussed —
  // not an isolated one-shot.
  async _explainMessages(reader, text) {
    const lang = this.getPref("language") || "中文";
    let att = null, key = null;
    try { att = Zotero.Items.get(reader.itemID); key = att && att.key; } catch (e) {}
    let ctx = "";
    try {
      let blocks = key && this._lruGet(this._blockStore, key);
      if (!blocks && att) { blocks = await this.extractBlocks(att.id); if (blocks && key) this._lruSet(this._blockStore, key, blocks, 40); }
      if (blocks) ctx = this.buildRetrievedContext(blocks, text);
    } catch (e) { this.log("explain ctx error: " + e); }
    const hist = (key && this._lruGet(this._chatStore, key)) || [];
    const sys = "You explain excerpts from academic papers clearly and concisely in " + lang +
      ". 2-4 sentences. The paper context and prior conversation are BACKGROUND only — use them to stay consistent, but " +
      "answer by explaining the selected passage directly. Do NOT comment on, apologise for, or correct earlier messages, " +
      "and do NOT add meta remarks like “更正”/“上一条”；只输出对选中原文的解释本身。\n\n" +
      this._styleGuide() +
      this._customPrompt() +
      this._priorContextForKey(key) + // sections/figures the user already had the agent read, so the explanation can build on them
      (ctx ? ("## 论文相关段落\n" + ctx) : "");
    const messages = [{ role: "system", content: sys }];
    for (const m of hist.slice(-8)) if (m && m.role && typeof m.content === "string") messages.push({ role: m.role, content: m.content });
    messages.push({ role: "user", content: "只解释下面这段原文（可参考上下文，但不要评论之前的对话）：\n“" + text + "”" });
    return messages;
  },

  // Non-streaming explain (used by tests / headless paths).
  async explainSelectionText(reader, text) {
    return await this.callLLM(await this._explainMessages(reader, text));
  },

  // Streaming explain: emits deltas via onDelta for the popup's live output.
  async explainSelectionStream(reader, text, onDelta, shouldStop) {
    return await this.callLLMStream(await this._explainMessages(reader, text), onDelta || (() => {}), shouldStop || (() => false));
  },

  // Copy text to the clipboard from inside the reader webview. Tries Zotero's
  // helper, then the clipboard service, then a DOM fallback. Returns success.
  _copyText(doc, text) {
    try { if (Zotero.Utilities && Zotero.Utilities.Internal && Zotero.Utilities.Internal.copyTextToClipboard) { Zotero.Utilities.Internal.copyTextToClipboard(text); return true; } } catch (e) {}
    try {
      const win = doc && doc.defaultView;
      if (win && win.navigator && win.navigator.clipboard) { win.navigator.clipboard.writeText(text); return true; }
    } catch (e) {}
    try {
      const ta = doc.createElementNS("http://www.w3.org/1999/xhtml", "textarea");
      ta.value = text; (doc.body || doc.documentElement).appendChild(ta); ta.select();
      const ok = doc.execCommand && doc.execCommand("copy"); ta.remove(); return !!ok;
    } catch (e) {}
    return false;
  },
});
