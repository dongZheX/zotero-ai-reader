import * as pdfjsLib from "./assets/vendor/pdfjs/pdf.min.mjs";

pdfjsLib.GlobalWorkerOptions.workerSrc = "./assets/vendor/pdfjs/pdf.worker.min.mjs";

/* =========================================================================
 * Constants: 8 Real Reading Skills (from content/aireader.js) & Presets
 * ========================================================================= */
const SKILLS = [
  {
    id: "deep-read", zh: "精读理解", en: "Deep Read",
    inject: "按结构化精读：先抓研究问题与动机，再方法、主要发现（给出关键数字并 [B<id>] 溯源）、结论与意义、局限；论断都要能回指原文。",
    chips: [
      { zh: "总结全文", en: "Summarize", q: "请分【研究问题 / 方法 / 主要发现 / 结论与意义 / 局限】五部分结构化总结这篇论文，每个关键论断用 [B<id>] 溯源，最后用一个 ```svg 图展示整体脉络。" },
      { zh: "三行摘要", en: "3-Line TL;DR", q: "用三行给出这篇论文的极简摘要：问题、方法、结论各一行，并带 [B<id>] 溯源。" },
      { zh: "核心贡献", en: "Contributions", q: "这篇论文的核心贡献是什么？逐条列出并 [B<id>] 溯源，可用 [[hl:<id>]] 提议高亮。" },
      { zh: "方法拆解", en: "Method", q: "它用了什么方法？给出核心设计、公式（LaTeX）与关键模块，并 [B<id>] 溯源。" },
      { zh: "局限与不足", en: "Limitations", q: "有哪些局限、假设或未来工作？并 [B<id>] 溯源。" },
    ],
  },
  {
    id: "peer-review", zh: "同行评审", en: "Peer Review",
    inject: "以顶会（NeurIPS/ICML/ACL）审稿人的标准写评审：贡献小结；优点 S1/S2；缺点 W1/W2；6 维评分（1–5）；给作者的问题；总体 Accept/Weak Accept/Borderline/Weak Reject/Reject + 置信度。每条意见用 [B<id>] 溯源。",
    chips: [
      { zh: "评审总览", en: "Full Review", q: "按顶会同行评审格式给出完整评审：贡献小结、优点(S)、缺点(W)、6 维方法评分表、给作者的问题、总体结论与置信度。" },
      { zh: "优点 (S)", en: "Strengths", q: "列出主要优点 S1/S2/S3…，每条指明位置 [B<id>] 和重要性。" },
      { zh: "缺点 (W)", en: "Weaknesses", q: "列出主要缺点/隐患 W1/W2/W3…，每条指明 [B<id>]、问题原因与改进建议。" },
      { zh: "给作者的问题", en: "Questions", q: "列出 4 个最该向作者澄清的问题，并指出对应原文 [B<id>]。" },
    ],
  },
  {
    id: "three-pass", zh: "三遍速读", en: "Three-Pass",
    inject: "遵循 Keshav《How to Read a Paper》三遍法：第一遍鸟瞰判断 5C；第二遍抓要点与图表体检；第三遍挑战每个关键假设。",
    chips: [
      { zh: "第一遍 5C", en: "Pass 1 (5Cs)", q: "用 Keshav 第一遍法鸟瞰本文：给出 5C（类型/背景/正确性/贡献/清晰度）判断。" },
      { zh: "第二遍要点", en: "Pass 2", q: "用 Keshav 第二遍法：抓取核心证据与图表关键数字，逐条 [B<id>] 溯源。" },
      { zh: "第三遍质疑", en: "Pass 3", q: "用 Keshav 第三遍法：挑战每个关键假设，指出缺乏证据处。" },
    ],
  },
  {
    id: "survey", zh: "领域综述", en: "Survey",
    inject: "把这篇论文放到研究领域里看，必要时调用 lookup_paper / find_references / related_papers 查询引文图，说明定位、增量与空白。",
    chips: [
      { zh: "参考文献脉络", en: "References", q: "调用 find_references 并结合正文说明这篇论文基于哪些核心工作。" },
      { zh: "本文定位", en: "Positioning", q: "用一段话说清本文相对已有工作的独特定位与增量贡献。" },
      { zh: "后续方向", en: "Follow-ups", q: "调用 related_papers 并基于本文局限讨论值得做的后续方向。" },
    ],
  },
  {
    id: "reproduce", zh: "可复现复刻", en: "Reproduce",
    inject: "从复现角度核对数据集、预处理、模型结构与超参、训练设置与算力、评测协议、代码可得性，并 [B<id>] 溯源。",
    chips: [
      { zh: "复现清单", en: "Checklist", q: "列一张复现清单（数据/超参/算力/评测/代码），逐项标明原文是否给出并 [B<id>] 溯源。" },
      { zh: "缺失信息", en: "Missing Info", q: "要复现本文还缺哪些关键信息？" },
    ],
  },
  {
    id: "redteam", zh: "批判红队", en: "Red Team",
    inject: "专挑混淆变量、不公平对比、cherry-picking 与过度声明，区分有依据的质疑与吹毛求疵，每条 [B<id>] 溯源。",
    chips: [
      { zh: "找漏洞", en: "Find Flaws", q: "找出方法与实验里最站不住脚之处，逐条 [B<id>] 溯源。" },
      { zh: "过度声明", en: "Over-claims", q: "哪些结论强于证据支撑？请用 [B<id>] 指明原文。" },
    ],
  },
  {
    id: "tutor", zh: "导师讲解", en: "Tutor",
    inject: "像导师给初学者讲解：先讲背景与直觉类比，少堆术语，用具体例子走一遍方法。",
    chips: [
      { zh: "讲直觉", en: "Intuition", q: "用直觉或生活类比解释本文的核心想法，尽量不用公式术语。" },
      { zh: "术语表", en: "Glossary", q: "列出理解本文最关键的术语，每个一句话通俗解释。" },
    ],
  },
  {
    id: "quick", zh: "速览", en: "Quick Scan",
    inject: "极简输出，只给最核心要点，不展开、不客套。",
    chips: [
      { zh: "三句话", en: "3 Sentences", q: "用三句话说清：问题、做法、结论。" },
      { zh: "关键数字", en: "Key Numbers", q: "列出本文最重要的实验数字并 [B<id>] 溯源。" },
    ],
  },
];

/* =========================================================================
 * Grounded Zero-Key Interactive Demo Scripts (exact ERNIE 5.0 [B<id>] blocks!)
 * Every badge & highlight maps 1:1 to real extracted blocks in sample-ernie5.pdf.
 * ========================================================================= */
/* Semantic anchors resolved dynamically against live PDF.js state.blocks! */
const BLOCK_ANCHORS = {
  abs: { re: /natively autoregressive foundation model/i, fallback: 3 },
  contrib: { re: /first production-scale realization/i, fallback: 5 },
  moe: { re: /eliminates the need for heuristic modality/i, fallback: 17 },
  elastic: { re: /focus on the Elastic Training/i, fallback: 104 },
  rl: { re: /extended the unified verifier/i, fallback: 145 },
  misc: { re: /Multi-granularity Importance Sampling Clipping/i, fallback: 173 },
  eval: { re: /internal evaluation framework/i, fallback: 250 },
  stem: { re: /MATH \(CoT\) and GPQA/i, fallback: 264 },
  multi: { re: /MMMLU and IN-?\s*CLUDE/i, fallback: 274 },
  disc: { re: /dissect two pivotal architectural/i, fallback: 328 },
  future: { re: /layer-aware expert allocation/i, fallback: 362 },
};

function anchorId(name) {
  const spec = BLOCK_ANCHORS[name];
  if (!spec) return 1;
  const hit = state.blocks.find((b) => spec.re.test(b.text));
  return hit ? hit.id : spec.fallback;
}

function hydrateAnchors(tpl) {
  return tpl
    .replace(/\[A:([a-z]+)\]/g, (_, k) => `[B${anchorId(k)}]`)
    .replace(/\[\[(hl|note):A:([a-z]+)(\|[^\]]*)?\]\]/g, (_, kind, k, note) => `[[${kind}:${anchorId(k)}${note || ""}]]`);
}

const DEMO_SCRIPTS = {
  summary: {
    zh: `### ERNIE 5.0 技术报告 · 结构化精读

- **研究问题**：如何从零训练一个**原生全模态自回归**万亿参数基础模型，在同一骨架下同时支持文本、图像、视频与音频的理解与生成，并应对多档算力部署约束？ [A:abs] [A:contrib]
- **核心架构**：采用统一 **next-group-of-tokens** 预测目标与**超稀疏 MoE** 骨干；路由条件仅依赖统一 token 表示而非模态 ID（**modality-agnostic expert routing**），让不同模态共享专家池并自发分化协作。 [A:moe]
- **弹性预训练**：引入 **Elastic Training** 范式，在**单次预训练**中同时学出不同深度、专家容量与路由稀疏度的子模型家族，大幅降低多尺寸训练成本。 [A:elastic]
- **统一强化学习（UM-RL）**：扩展统一验证器输出跨模态奖励 [A:rl]，并提出 **MISC**（多粒度重要性采样裁剪）抑制超稀疏 MoE 下 GRPO 的训练-推理失配。 [A:misc]
- **主要结果**：在 MATH (CoT)、GPQA-Diamond、LiveCodeBench v6、CRUXEval [A:stem] 以及多语言基准 MMMLU、INCLUDE 上均展现出强泛化性能。 [A:multi]
- **后续方向**：报告分析的路由行为与负载均衡特性为未来层级感知专家分配、自适应均衡与模态共享配置提供了设计原则。 [A:future]

$$\\mathcal{L}_{\\text{unified}} = -\\sum_{t} \\log P_{\\theta}(g_t \\mid g_{<t}), \\quad \\text{shared ultra-sparse MoE}$$

\`\`\`svg
<svg viewBox="0 0 420 112" xmlns="http://www.w3.org/2000/svg" font-family="-apple-system,sans-serif">
  <rect x="6" y="28" width="84" height="54" rx="7" fill="#eef4fb" stroke="#2b6cb0" stroke-width="1.4"/>
  <text x="48" y="51" text-anchor="middle" font-size="11" font-weight="700" fill="#1b1a17">4 模态输入</text>
  <text x="48" y="67" text-anchor="middle" font-size="9.5" fill="#4b473f">Text·Img·Vid·Aud</text>
  <line x1="90" y1="55" x2="112" y2="55" stroke="#2b6cb0" stroke-width="1.6"/>
  <rect x="114" y="18" width="110" height="74" rx="7" fill="#fef7e6" stroke="#d99b18" stroke-width="1.6"/>
  <text x="169" y="42" text-anchor="middle" font-size="11" font-weight="700" fill="#1b1a17">超稀疏 MoE</text>
  <text x="169" y="58" text-anchor="middle" font-size="9.5" fill="#4b473f">模态无关共享路由</text>
  <text x="169" y="75" text-anchor="middle" font-size="9" font-family="monospace" fill="#b4690e">next-group-tokens</text>
  <line x1="224" y1="55" x2="246" y2="55" stroke="#2b6cb0" stroke-width="1.6"/>
  <rect x="248" y="28" width="80" height="54" rx="7" fill="#edf7f1" stroke="#2f6f4e" stroke-width="1.4"/>
  <text x="288" y="51" text-anchor="middle" font-size="11" font-weight="700" fill="#1b1a17">弹性训练</text>
  <text x="288" y="67" text-anchor="middle" font-size="9.5" fill="#4b473f">1 次→多子模型</text>
  <line x1="328" y1="55" x2="348" y2="55" stroke="#2b6cb0" stroke-width="1.6"/>
  <rect x="350" y="28" width="64" height="54" rx="7" fill="#f7eef6" stroke="#6b4fa0" stroke-width="1.4"/>
  <text x="382" y="51" text-anchor="middle" font-size="11" font-weight="700" fill="#1b1a17">UM-RL</text>
  <text x="382" y="67" text-anchor="middle" font-size="9.5" fill="#4b473f">MISC 稳定</text>
</svg>
\`\`\`

一键写入标注：[[hl:A:abs]] [[note:A:moe|模态无关专家路由核心设计]] [[hl:A:elastic]] [[note:A:stem|STEM 与代码基准结果]]`,
    en: `### ERNIE 5.0 Technical Report · Structured Summary

- **Problem**: Train a **natively autoregressive**, trillion-parameter unified model from scratch for text, image, video, and audio understanding and generation under diverse compute budgets. [A:abs] [A:contrib]
- **Architecture**: Uses a unified **next-group-of-tokens** objective on an **ultra-sparse MoE** backbone with **modality-agnostic expert routing** — routing depends on unified representations rather than modality IDs. [A:moe]
- **Elastic Training**: Produces a family of sub-models with varying depths, expert capacities, and routing sparsity within a **single pre-training run**. [A:elastic]
- **Post-Training (UM-RL)**: Extends a unified verifier for cross-modal rewards [A:rl] and introduces **MISC** to suppress training-inference mismatch on GRPO. [A:misc]
- **Key Results**: Outperforms strong baselines on MATH (CoT), GPQA-Diamond, LiveCodeBench v6, CRUXEval [A:stem], and multilingual MMMLU / INCLUDE. [A:multi]
- **Future Directions**: Routing and load-balancing analyses guide layer-aware expert allocation and adaptive balancing for future native multimodal models. [A:future]

$$\\mathcal{L}_{\\text{unified}} = -\\sum_{t} \\log P_{\\theta}(g_t \\mid g_{<t}), \\quad \\text{shared ultra-sparse MoE}$$

Apply native highlights: [[hl:A:abs]] [[note:A:moe|Modality-agnostic expert routing]] [[hl:A:elastic]] [[note:A:stem|STEM & coding results]]`,
  },
  tldr: {
    zh: `1. **问题**：现有方案难以在单次训练下兼顾全模态理解/生成与多档部署算力约束。 [A:abs]\n2. **做法**：统一 next-group-of-tokens 自回归 + 模态无关超稀疏 MoE [A:moe] + 弹性预训练 [A:elastic] + MISC 稳定多模态 RL。 [A:misc]\n3. **结论**：公开披露的首个生产级万亿参数统一自回归全模态模型，在 STEM、代码与多语言基准上均取得强表现。 [A:contrib] [A:stem] [A:multi]`,
    en: `1. **Problem**: Balancing unified multimodal understanding/generation with flexible deployment budgets in one training run. [A:abs]\n2. **Method**: Unified next-group-of-tokens MoE with modality-agnostic routing [A:moe], Elastic Training [A:elastic], and MISC-stabilized UM-RL. [A:misc]\n3. **Result**: Production-scale trillion-parameter unified autoregressive model achieving strong gains across STEM, coding, and multilingual benchmarks. [A:contrib] [A:stem] [A:multi]`,
  },
  contributions: {
    zh: `### 核心贡献拆解\n\n1. **生产级万亿参数统一自回归全模态模型**：同时覆盖文本、图像、视频、音频的理解与生成。 [A:abs] [A:contrib]\n2. **模态无关超稀疏 MoE 路由**：去掉启发式按模态切分专家的设计，依赖统一表征动态共享与分化。 [A:moe]\n3. **Elastic Training（Once-For-All）**：单次预训练产出一组不同深度、容量与稀疏度的子模型。 [A:elastic]\n4. **UM-RL 与 MISC 裁剪**：扩展统一验证器，并抑制大规模 MoE 强化学习训练-推理失配。 [A:rl] [A:misc]\n\n[[hl:A:contrib]] [[hl:A:moe]] [[note:A:elastic|单次预训练产出多尺寸子模型]]`,
    en: `### Core Contributions\n\n1. **Production-scale trillion-parameter unified autoregressive model** across text, image, video, and audio. [A:abs] [A:contrib]\n2. **Modality-agnostic ultra-sparse MoE routing** without heuristic modality-specific expert splits. [A:moe]\n3. **Elastic Training (Once-For-All)** yielding multiple sub-model sizes in one pre-training run. [A:elastic]\n4. **UM-RL & MISC** unifying cross-modal reward verification and stabilizing MoE RL. [A:rl] [A:misc]\n\n[[hl:A:contrib]] [[hl:A:moe]] [[note:A:elastic|Multiple sub-models from one run]]`,
  },
  method: {
    zh: `### 核心方法拆解\n\n- **统一路由（Sec. 1–2）**：路由门控输入为统一 token 表征，不注入模态 ID，共享全部专家池，使不同模态自发学习分化与协同。 [A:moe]\n- **弹性预训练（Sec. 3.3）**：围绕深度、专家容量与路由稀疏度联合采样，让子模型共享权重并适应不同延迟/显存预算。 [A:elastic]\n- **后训练管线（Sec. 4）**：遵循 SFT + UM-RL 两阶段 [A:rl]；针对 GRPO 的训练-推理误差提出 **MISC** 多粒度重要性采样裁剪。 [A:misc]\n\n[[note:A:moe|核心路由机制]] [[note:A:misc|MISC 裁剪机制]]`,
    en: `### Method Breakdown\n\n- **Unified Routing**: Gate conditioned on unified token representations rather than modality identifiers over a shared expert pool. [A:moe]\n- **Elastic Training (Sec. 3.3)**: Jointly trains varying depths, expert capacities, and sparsity levels inside one pre-training run. [A:elastic]\n- **Post-Training (Sec. 4)**: SFT + UM-RL [A:rl] with **MISC** multi-granularity importance sampling clipping on GRPO. [A:misc]\n\n[[note:A:moe|Modality-agnostic routing]] [[note:A:misc|MISC clipping]]`,
  },
  review: {
    zh: `### 顶会审稿视角（演示示例）\n\n- **优点 (S1)**：从工程上跑通万亿参数统一自回归全模态架构，并公开了路由可视化与弹性训练经验分析。 [A:contrib] [A:disc]\n- **优点 (S2)**：UM-RL 中对训练-推理失配的 **MISC** 方案针对性明确。 [A:misc]\n- **关注点 (W1)**：部分评测依赖内部评测框架 [A:eval]，外部独立复现与公平对照仍需更多公开细节。\n- **关注点 (W2)**：模态无关路由虽然减少人工先验，但层级感知专家分配与更精细负载均衡仍留待后续探索。 [A:future]\n\n[[note:A:eval|留意内部评测口径说明]] [[hl:A:future]]`,
    en: `### Peer Review Perspective (Demo)\n\n- **Strength (S1)**: Production-scale realization of a trillion-parameter unified autoregressive multimodal model with routing visualizations and elastic training analysis. [A:contrib] [A:disc]\n- **Strength (S2)**: **MISC** directly targets training-inference mismatch in ultra-sparse MoE RL. [A:misc]\n- **Weakness (W1)**: Evaluations rely partly on an internal evaluation framework [A:eval], complicating exact external reproduction.\n- **Weakness (W2)**: Layer-aware expert allocation and adaptive balancing remain open future directions. [A:future]\n\n[[note:A:eval|Internal eval framework note]] [[hl:A:future]]`,
  },
  limitations: {
    zh: `### 局限、挑战与后续工作\n\n- **RL 算力与稀疏稳定性**：万亿级规模叠加超稀疏 MoE，使统一强化学习的计算开销与训练稳定性更具挑战。 [A:rl]\n- **训练-推理失配**：大规模 MoE 在 GRPO rollout 与更新间容易出现分布偏差，需借助 MISC 校正。 [A:misc]\n- **评测口径**：部分对比基于内部评测框架，阅读分数时需留意与外部公开榜的差异。 [A:eval]\n- **未来架构方向**：报告指出层级感知专家分配、自适应均衡与模态共享配置值得继续研究。 [A:future]\n\n[[hl:A:rl]] [[hl:A:future]]`,
    en: `### Limitations & Future Directions\n\n- **RL Cost & Sparsity**: Trillion-parameter scale plus ultra-sparse MoE intensifies RL compute cost and stability challenges. [A:rl]\n- **Train-Inference Mismatch**: Addressed with MISC double-sided clipping on GRPO. [A:misc]\n- **Eval Framework**: Some benchmark comparisons run through an internal evaluation framework. [A:eval]\n- **Open Design Space**: Layer-aware allocation and adaptive load balancing remain promising future directions. [A:future]\n\n[[hl:A:rl]] [[hl:A:future]]`,
  },
  intuition: {
    zh: `### 直觉类比（导师模式）\n\n把传统多模态模型想象成一家分科室的医院（文字去文字科、图片去图片科，经常各自忙闲不均）；**ERNIE 5.0** 更像**全能急诊中心**：所有模态统一排队（next-group-of-tokens），分诊台只看症状本身而不是贴“图文”标签（模态无关路由）。 [A:moe]\n\n而**弹性训练**就像一套**可伸缩乐高**：只搭一次大底座，就能按手头显卡大小随时拆出不同规格的“轻便版 / 满血版”上线。 [A:elastic]`,
    en: `### Intuition (Tutor Mode)\n\nInstead of splitting specialists into separate siloed rooms (one for text, one for images), **ERNIE 5.0** runs a shared pool of experts where routing depends on the token's representation rather than its modality label. [A:moe]\n\n**Elastic Training** works like nesting builds from a single pre-training run: deploy a smaller sub-model on tight budgets or the full model when capacity permits. [A:elastic]`,
  },
  numbers: {
    zh: `### 关键结果与指标位置\n\n- **参数量级**：公开披露的首个生产级**万亿参数（trillion-parameter）**统一自回归全模态模型。 [A:contrib]\n- **STEM 强项**：MATH (CoT) 与 GPQA-Diamond 持续优于强基线。 [A:stem]\n- **代码能力**：LiveCodeBench v6、CRUXEval 表现领先，MBPP+ 具竞争力。 [A:stem]\n- **多语言**：MMMLU 与 INCLUDE 显著超越基线。 [A:multi]`,
    en: `### Key Highlights & Benchmark Locations\n\n- **Scale**: First publicly disclosed production-scale **trillion-parameter** unified autoregressive multimodal model. [A:contrib]\n- **STEM**: Consistently outperforms strong baselines on MATH (CoT) and GPQA-Diamond. [A:stem]\n- **Coding**: Strong results on LiveCodeBench v6, CRUXEval, and MBPP+. [A:stem]\n- **Multilingual**: Surpasses baselines on MMMLU and INCLUDE. [A:multi]`,
  },
};

const DEMO_AGENT_STEPS = [
  { anchor: "abs", cat: "contribution", zh: "研究目标：原生全模态自回归 + 弹性预训练", en: "Goal: native multimodal autoregressive + elastic training" },
  { anchor: "contrib", cat: "contribution", zh: "核心贡献：万亿参数生产级统一全模态模型", en: "Contribution: trillion-parameter unified model" },
  { anchor: "moe", cat: "method", zh: "关键方法：模态无关超稀疏 MoE 专家路由", en: "Method: modality-agnostic ultra-sparse MoE routing" },
  { anchor: "elastic", cat: "method", zh: "关键方法：单次预训练产出多尺寸子模型", en: "Method: Elastic Training once-for-all" },
  { anchor: "misc", cat: "method", zh: "RL 稳定性：MISC 多粒度重要性采样裁剪", en: "RL stability: MISC clipping on GRPO" },
  { anchor: "stem", cat: "result", zh: "核心结果：MATH / GPQA / LiveCodeBench v6 强表现", en: "Results: strong STEM & coding benchmarks" },
  { anchor: "future", cat: "limitation", zh: "后续方向：层级感知专家分配与自适应负载均衡", en: "Future: layer-aware allocation & balancing" },
];

function matchDemoScript(q) {
  const s = (q || "").toLowerCase();
  if (/三行|三句|tl;?dr|3-line|3 sentence/.test(s)) return "tldr";
  if (/贡献|contribution/.test(s)) return "contributions";
  if (/方法|架构|路由|method|architecture/.test(s)) return "method";
  if (/评审|优点|缺点|review|strength|weakness|question/.test(s)) return "review";
  if (/局限|缺陷|漏洞|不足|过度|limit|flaw|over-claim|risk/.test(s)) return "limitations";
  if (/直觉|类比|背景|术语|intuition|glossary/.test(s)) return "intuition";
  if (/数字|指标|结果|number|score|benchmark/.test(s)) return "numbers";
  if (/总结|全文|summarize|summary|定位|清单|pass 1|pass 2|pass 3/.test(s)) return "summary";
  return null;
}

async function streamDemoText(scriptKey, labelHint = "") {
  if (state.streaming) return;
  const entry = DEMO_SCRIPTS[scriptKey];
  if (!entry) return;
  const full = hydrateAnchors(state.lang === "zh" ? entry.zh : entry.en);
  state.streaming = true;
  updateSendBtn();
  const bubble = appendStreamingBubble();
  const tokens = full.match(/[\s\S]{1,18}/g) || [full];
  let acc = "";
  for (let i = 0; i < tokens.length; i++) {
    acc += tokens[i];
    if (i % 2 === 0 || i === tokens.length - 1) {
      bubble.innerHTML = renderRich(acc);
      bindBubbleClicks(bubble);
      scrollChatBottom();
    }
    await new Promise((r) => setTimeout(r, 12));
  }
  const meta = document.createElement("div");
  meta.className = "msg-meta";
  meta.textContent = t(
    `互动演示${labelHint ? " · " + labelHint : ""}（基于 ERNIE 5.0 真实 PDF 坐标块）· 完整版请下载 Zotero .xpi 插件`,
    `Interactive demo (real ERNIE 5.0 PDF blocks) · Install the Zotero .xpi plugin for full live LLM reading`
  );
  bubble.closest(".msg").appendChild(meta);
  state.messages.push({ role: "assistant", content: full });
  state.streaming = false;
  updateSendBtn();
  scrollChatBottom();
}

async function runDemoAgent() {
  if (state.streaming) return;
  state.streaming = true;
  updateSendBtn();
  appendMsgEl("user", t("⚡ 通读并批注本文核心贡献、方法、结果与局限", "⚡ Read & annotate key contributions, methods, results, and limitations"));
  appendToolLog("list_sections", {}, JSON.stringify(state.sections.slice(0, 12), null, 1));
  scrollChatBottom();
  await new Promise((r) => setTimeout(r, 340));
  for (const st of DEMO_AGENT_STEPS) {
    const bid = anchorId(st.anchor);
    const blk = state.blockById.get(bid);
    const reason = state.lang === "zh" ? st.zh : st.en;
    const ok = addBlockAnnotation(bid, st.cat, reason, "ai");
    appendToolLog("highlight", { id: bid, category: st.cat, reason }, JSON.stringify({ ok, blockId: bid, page: blk?.page || null }));
    jumpToBlock(bid);
    scrollChatBottom();
    await new Promise((r) => setTimeout(r, 420));
  }
  state.streaming = false;
  updateSendBtn();
  await streamDemoText("contributions", t("通读批注完成（7 条）", "Auto-Annotate done (7)"));
}

/* =========================================================================
 * State
 * ========================================================================= */
const state = {
  lang: "zh",
  theme: "journal",
  skill: "deep-read",
  pdfDoc: null,
  docKey: "ernie5",
  docTitle: "ERNIE 5.0 Technical Report",
  arxivId: "2602.04705",
  numPages: 0,
  scale: 1.15,
  pageViews: new Map(), // page -> { wrap, canvas, textLayerEl, hlLayer, viewport, rendered, renderTask }
  blocks: [], // [{ id, page, text, rects:[{x,y,w,h}] }] normalized 0..1
  blockById: new Map(),
  sections: [], // [{ index, title, page, startBlock, endBlock }]
  annotations: [], // [{ id, blockId?, page, rects, cat, text, source: 'ai'|'user', ts }]
  messages: [], // { role, content, images?, meta?, proposals? }
  attachments: [], // { type:'quote'|'image', text?, dataUrl?, page? }
  cropMode: false,
  searchHits: [],
  searchIdx: -1,
  streaming: false,
  s2Cache: new Map(),
  selText: "",
  selInfo: null,
  observer: null,
};

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

function loadJson(k, fallback) {
  try { const v = localStorage.getItem(k); return v ? { ...fallback, ...JSON.parse(v) } : structuredClone(fallback); }
  catch { return structuredClone(fallback); }
}
function saveJson(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
function esc(s) { return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
function t(zh, en) { return state.lang === "zh" ? zh : en; }

/* =========================================================================
 * Sanitizers (Markdown / KaTeX / Inline SVG)
 * ========================================================================= */
function sanitizeSvg(raw) {
  const doc = new DOMParser().parseFromString(raw, "image/svg+xml");
  const svg = doc.querySelector("svg");
  if (!svg) return "";
  svg.querySelectorAll("script,foreignObject,iframe,object,embed").forEach((n) => n.remove());
  svg.querySelectorAll("*").forEach((el) => {
    for (const attr of [...el.attributes]) {
      const n = attr.name.toLowerCase();
      if (n.startsWith("on") || (/^(href|xlink:href)$/.test(n) && /^\s*javascript:/i.test(attr.value))) {
        el.removeAttribute(attr.name);
      }
    }
  });
  return svg.outerHTML;
}

function sanitizeHtml(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("script,iframe,object,embed,link,style").forEach((n) => n.remove());
  doc.querySelectorAll("*").forEach((el) => {
    for (const attr of [...el.attributes]) {
      const n = attr.name.toLowerCase();
      if (n.startsWith("on") || (/^(href|src)$/.test(n) && /^\s*javascript:/i.test(attr.value))) {
        el.removeAttribute(attr.name);
      }
    }
    if (el.tagName === "A") { el.setAttribute("target", "_blank"); el.setAttribute("rel", "noopener"); }
  });
  return doc.body.innerHTML;
}

function renderRich(text) {
  const svgs = [];
  let s = String(text || "").replace(/```svg\s*([\s\S]*?)```/gi, (_, code) => {
    svgs.push(sanitizeSvg(code));
    return `%%ZAIR_SVG_${svgs.length - 1}%%`;
  });

  // Protect KaTeX display & inline math before marked
  const maths = [];
  s = s.replace(/\$\$([\s\S]+?)\$\$/g, (_, m) => {
    maths.push({ tex: m, display: true });
    return `%%ZAIR_MATH_${maths.length - 1}%%`;
  });
  s = s.replace(/(^|[^\\$])\$([^\n$]+?)\$/g, (_, pre, m) => {
    maths.push({ tex: m, display: false });
    return `${pre}%%ZAIR_MATH_${maths.length - 1}%%`;
  });

  // Collect [[hl:id]] and [[note:id|text]]
  const props = [];
  s = s.replace(/\[\[(hl|note):(\d+)(?:\|([^\]]*))?\]\]/g, (_, kind, bid, note) => {
    const id = Number(bid);
    props.push({ kind, blockId: id, note: note || "" });
    return `%%ZAIR_PROP_${props.length - 1}%%`;
  });

  // [B<id>] -> clickable citation pill
  s = s.replace(/\[B(\d+)(?:\s+p\d+)?\]/g, (_, bid) => {
    const id = Number(bid);
    const blk = state.blockById.get(id);
    const lbl = blk ? `p${blk.page}` : `B${id}`;
    return `%%ZAIR_CITE_${id}_${lbl}%%`;
  });

  let html = window.marked ? window.marked.parse(s, { breaks: true, gfm: true }) : esc(s).replace(/\n/g, "<br>");
  html = sanitizeHtml(html);

  // Restore math
  html = html.replace(/%%ZAIR_MATH_(\d+)%%/g, (_, i) => {
    const item = maths[Number(i)];
    if (!item || !window.katex) return esc(item?.tex || "");
    try { return window.katex.renderToString(item.tex, { displayMode: item.display, throwOnError: false }); }
    catch { return esc(item.tex); }
  });

  // Restore SVG
  html = html.replace(/%%ZAIR_SVG_(\d+)%%/g, (_, i) => svgs[Number(i)] || "");

  // Restore citation pills
  html = html.replace(/%%ZAIR_CITE_(\d+)_([^%]+)%%/g, (_, id, lbl) =>
    `<button type="button" class="cite-badge" data-jump-block="${id}" title="Jump to B${id}">${esc(lbl)}</button>`
  );

  // Restore annotation proposals
  html = html.replace(/%%ZAIR_PROP_(\d+)%%/g, (_, i) => {
    const p = props[Number(i)];
    const blk = state.blockById.get(p.blockId);
    const applied = state.annotations.some((a) => a.blockId === p.blockId && a.source === "ai");
    const pg = blk ? `p${blk.page}` : `B${p.blockId}`;
    const label = p.kind === "hl"
      ? (applied ? `✓ ${pg} · ✕` : `+ ${t("高亮", "Highlight")} ${pg}`)
      : (applied ? `✓ ${pg} · ✕` : `+ ${t("批注", "Note")} ${pg}`);
    return `<button type="button" class="anno-prop${applied ? " applied" : ""}" data-prop-kind="${p.kind}" data-prop-block="${p.blockId}" data-prop-note="${esc(p.note)}">${esc(label)}</button>`;
  });

  return html;
}

/* =========================================================================
 * Instant Pre-Baked Boot (ernie5) + Background PDF.js Hydration
 * ========================================================================= */
const ERNIE_META = {
  title: "ERNIE 5.0 Technical Report",
  authors: ["Haifeng Wang", "Hua Wu", "Tian Wu", "Yu Sun", "Jing Liu", "Dian-Hai Yu", "ERNIE Team, Baidu"],
  venue: "arXiv preprint",
  year: "2026",
  arxiv: "2602.04705",
  url: "https://arxiv.org/abs/2602.04705",
  pdfUrl: "assets/sample-ernie5.pdf",
  tags: ["Unified Multimodal", "Autoregressive", "Ultra-Sparse MoE", "Elastic Training", "UM-RL / MISC"],
  abstract: "We introduce ERNIE 5.0, a natively autoregressive foundation model designed for unified multimodal understanding and generation across text, image, video, and audio. All modalities are trained from scratch under a unified next-group-of-tokens prediction objective with an ultra-sparse MoE architecture and modality-agnostic expert routing. Within a single pre-training run, Elastic Training yields a family of sub-models spanning varying depths, expert capacities, and routing sparsity.",
};

async function bootErnieInstant() {
  if (state.pdfDoc) { try { await state.pdfDoc.destroy(); } catch {} state.pdfDoc = null; }
  if (state.observer) { state.observer.disconnect(); state.observer = null; }

  state.docKey = "ernie5";
  state.docTitle = ERNIE_META.title;
  state.arxivId = ERNIE_META.arxiv;
  state.pageViews.clear();
  state.messages = [];
  state.attachments = [];
  state.searchHits = [];
  state.searchIdx = -1;
  state.annotations = loadAnnotations("ernie5");
  $("#doc-title-bar").textContent = state.docTitle;
  updateAnnoCount();

  // 1. Load pre-baked index (blocks + rects + sections) — ~40KB gzip, instant UI!
  const idx = await (await fetch("assets/ernie5-index.json")).json();
  state.numPages = idx.numPages;
  state.blocks = idx.blocks;
  state.blockById = new Map(idx.blocks.map((b) => [b.id, b]));
  state.sections = idx.sections;
  $("#pg-total").textContent = `/ ${idx.numPages}`;
  $("#pg-input").max = String(idx.numPages);
  $("#pg-input").value = "1";
  const totalChars = state.blocks.reduce((n, b) => n + b.text.length, 0);
  $("#ctx-info").textContent = `${state.blocks.length} blocks · ${Math.round(totalChars / 1000)}k chars`;

  // 2. Build all 36 lightweight shells + show pre-rendered page 1 WebP immediately!
  const scroll = $("#pdf-scroll");
  scroll.innerHTML = "";
  const baseW = 595.28;
  const availW = Math.max(320, scroll.clientWidth - 40);
  state.scale = Math.min(1.45, Math.max(0.75, availW / baseW));
  $("#zoom-label").textContent = `${Math.round(state.scale * 100)}%`;
  const pageW = Math.floor(baseW * state.scale);
  const pageH = Math.floor(pageW * (idx.pageAspect || 1.4151));

  for (let i = 1; i <= idx.numPages; i++) {
    const wrap = document.createElement("div");
    wrap.className = "pdf-page-wrap";
    wrap.dataset.page = String(i);
    wrap.style.width = `${pageW}px`;
    wrap.style.height = `${pageH}px`;

    const canvas = document.createElement("canvas");
    const textLayerEl = document.createElement("div");
    textLayerEl.className = "textLayer";
    textLayerEl.style.setProperty("--scale-factor", String(state.scale));
    const hlLayer = document.createElement("div");
    hlLayer.className = "hl-layer";
    const tag = document.createElement("span");
    tag.className = "pdf-page-tag";
    tag.textContent = `p.${i}`;

    let poster = null;
    if (i === 1) {
      poster = document.createElement("img");
      poster.src = "assets/ernie5-p1.webp";
      poster.alt = "ERNIE 5.0 Page 1";
      Object.assign(poster.style, { position: "absolute", inset: "0", width: "100%", height: "100%", objectFit: "cover", zIndex: "1", pointerEvents: "none" });
      wrap.appendChild(poster);
    }
    wrap.append(canvas, textLayerEl, hlLayer, tag);
    bindCropOnPage(wrap, i);
    scroll.appendChild(wrap);
    state.pageViews.set(i, { wrap, canvas, textLayerEl, hlLayer, poster, pageObj: null, viewport: null, rendered: false });
    paintPageHighlights(i);
  }

  // Sync page counter on scroll immediately
  scroll.onscroll = () => {
    const mid = scroll.scrollTop + 120;
    for (const [pnum, pv] of state.pageViews) {
      if (pv.wrap.offsetTop + pv.wrap.offsetHeight >= mid) {
        $("#pg-input").value = String(pnum);
        break;
      }
    }
  };

  // 3. Render interactive right sidebar IMMEDIATELY (zero waiting for 1.7MB PDF!)
  renderWorkspace();

  // 4. Stream & hydrate real PDF.js document silently in the background!
  state.pdfPromise = (async () => {
    const pdf = await pdfjsLib.getDocument({ url: "assets/sample-ernie5.pdf", rangeChunkSize: 65536 }).promise;
    if (state.docKey !== "ernie5") { try { await pdf.destroy(); } catch {} return null; }
    state.pdfDoc = pdf;
    for (let i = 1; i <= pdf.numPages; i++) {
      const pv = state.pageViews.get(i);
      if (pv) pv.pageObj = await pdf.getPage(i);
    }
    state.observer = new IntersectionObserver((entries) => {
      for (const ent of entries) {
        if (ent.isIntersecting) renderPage(Number(ent.target.dataset.page));
      }
    }, { root: scroll, rootMargin: "600px 0px" });
    for (const pv of state.pageViews.values()) state.observer.observe(pv.wrap);
    await renderPage(Number($("#pg-input").value) || 1);
    if (pdf.numPages >= 2) renderPage(2);
    return pdf;
  })();
}

/* =========================================================================
 * Real PDF.js Loading, Coordinate Block Extraction & Outline Detection
 * ========================================================================= */
async function loadPdfFromUrl(url, titleHint, docKey, arxivId = "") {
  setLoading(t(`正在加载 ${titleHint || url}…`, `Loading ${titleHint || url}…`));
  try {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const buf = await resp.arrayBuffer();
    await openPdfBytes(new Uint8Array(buf), titleHint || url.split("/").pop(), docKey, arxivId);
  } catch (err) {
    setLoading(`Failed to load PDF: ${err.message}`);
  }
}

async function openPdfBytes(bytes, title, docKey, arxivId = "") {
  if (state.pdfDoc) { try { await state.pdfDoc.destroy(); } catch {} }
  if (state.observer) { state.observer.disconnect(); state.observer = null; }

  state.docKey = docKey;
  state.docTitle = title;
  state.arxivId = arxivId || (title.match(/(\d{4}\.\d{4,5})/)?.[1] || "");
  state.pageViews.clear();
  state.blocks = [];
  state.blockById.clear();
  state.sections = [];
  state.messages = [];
  state.attachments = [];
  state.searchHits = [];
  state.searchIdx = -1;
  state.annotations = loadAnnotations(docKey);

  const loadingTask = pdfjsLib.getDocument({ data: bytes });
  const pdf = await loadingTask.promise;
  state.pdfDoc = pdf;
  state.numPages = pdf.numPages;

  // Read metadata title if available
  try {
    const meta = await pdf.getMetadata();
    if (meta?.info?.Title && meta.info.Title.length > 3 && !meta.info.Title.toLowerCase().includes("untitled")) {
      state.docTitle = meta.info.Title;
    }
  } catch {}

  $("#pg-total").textContent = `/ ${pdf.numPages}`;
  $("#pg-input").max = String(pdf.numPages);
  $("#pg-input").value = "1";
  $("#doc-title-bar").textContent = state.docTitle;
  updateAnnoCount();

  await buildPageShells(pdf);
  await extractBlocks(pdf);
  renderWorkspace();
}

function setLoading(msg) {
  $("#pdf-scroll").innerHTML = `<div class="pdf-loading">${esc(msg)}</div>`;
}

async function buildPageShells(pdf) {
  const scroll = $("#pdf-scroll");
  scroll.innerHTML = "";

  // Use page 1 viewport as base fit calculation
  const p1 = await pdf.getPage(1);
  const v1 = p1.getViewport({ scale: 1 });
  const availW = Math.max(320, scroll.clientWidth - 40);
  state.scale = Math.min(1.45, Math.max(0.75, availW / v1.width));
  $("#zoom-label").textContent = `${Math.round(state.scale * 100)}%`;

  for (let i = 1; i <= pdf.numPages; i++) {
    const pg = await pdf.getPage(i);
    const vp = pg.getViewport({ scale: state.scale });
    const wrap = document.createElement("div");
    wrap.className = "pdf-page-wrap";
    wrap.dataset.page = String(i);
    wrap.style.width = `${Math.floor(vp.width)}px`;
    wrap.style.height = `${Math.floor(vp.height)}px`;

    const canvas = document.createElement("canvas");
    const textLayerEl = document.createElement("div");
    textLayerEl.className = "textLayer";
    textLayerEl.style.setProperty("--scale-factor", String(state.scale));

    const hlLayer = document.createElement("div");
    hlLayer.className = "hl-layer";

    const tag = document.createElement("span");
    tag.className = "pdf-page-tag";
    tag.textContent = `p.${i}`;

    wrap.append(canvas, textLayerEl, hlLayer, tag);
    bindCropOnPage(wrap, i);
    scroll.appendChild(wrap);

    state.pageViews.set(i, { wrap, canvas, textLayerEl, hlLayer, pageObj: pg, viewport: vp, rendered: false });
  }

  // Lazy render visible pages with IntersectionObserver
  state.observer = new IntersectionObserver((entries) => {
    for (const ent of entries) {
      if (ent.isIntersecting) {
        const pnum = Number(ent.target.dataset.page);
        renderPage(pnum);
      }
    }
  }, { root: scroll, rootMargin: "600px 0px" });

  for (const pv of state.pageViews.values()) state.observer.observe(pv.wrap);
  // Immediately render page 1 & 2
  await renderPage(1);
  if (pdf.numPages >= 2) renderPage(2);

  // Sync current page number on scroll
  scroll.onscroll = () => {
    const mid = scroll.scrollTop + 120;
    for (const [pnum, pv] of state.pageViews) {
      if (pv.wrap.offsetTop + pv.wrap.offsetHeight >= mid) {
        $("#pg-input").value = String(pnum);
        break;
      }
    }
  };
}

async function renderPage(pnum) {
  const pv = state.pageViews.get(pnum);
  if (!pv || pv.rendered || pv.rendering) return;
  if (!pv.pageObj) {
    if (state.pdfPromise) await state.pdfPromise;
    if (!pv.pageObj) return;
  }
  pv.rendering = true;
  try {
    const vp = pv.pageObj.getViewport({ scale: state.scale });
    pv.viewport = vp;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    pv.wrap.style.width = `${Math.floor(vp.width)}px`;
    pv.wrap.style.height = `${Math.floor(vp.height)}px`;
    pv.canvas.width = Math.floor(vp.width * dpr);
    pv.canvas.height = Math.floor(vp.height * dpr);
    pv.canvas.style.width = `${Math.floor(vp.width)}px`;
    pv.canvas.style.height = `${Math.floor(vp.height)}px`;

    const ctx = pv.canvas.getContext("2d");
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    await pv.pageObj.render({
      canvasContext: ctx,
      viewport: vp,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
    }).promise;
    if (pv.poster) { pv.poster.remove(); pv.poster = null; }

    // Text layer for genuine selection + search
    pv.textLayerEl.innerHTML = "";
    pv.textLayerEl.style.setProperty("--scale-factor", String(state.scale));
    const tc = await pv.pageObj.getTextContent();
    const tl = new pdfjsLib.TextLayer({ textContentSource: tc, container: pv.textLayerEl, viewport: vp });
    await tl.render();

    pv.rendered = true;
    paintPageHighlights(pnum);
  } catch {} finally {
    pv.rendering = false;
  }
}

async function rezoom(newScale) {
  state.scale = Math.min(2.4, Math.max(0.55, newScale));
  $("#zoom-label").textContent = `${Math.round(state.scale * 100)}%`;
  if (!state.pdfDoc) return;
  for (const [pnum, pv] of state.pageViews) {
    pv.rendered = false;
    const vp = pv.pageObj.getViewport({ scale: state.scale });
    pv.viewport = vp;
    pv.wrap.style.width = `${Math.floor(vp.width)}px`;
    pv.wrap.style.height = `${Math.floor(vp.height)}px`;
    pv.hlLayer.innerHTML = "";
  }
  const cur = Number($("#pg-input").value) || 1;
  await renderPage(cur);
  if (cur + 1 <= state.numPages) renderPage(cur + 1);
  if (cur - 1 >= 1) renderPage(cur - 1);
}

/* Extract real paragraph blocks with normalized [0..1] bbox rects */
async function extractBlocks(pdf) {
  const blocks = [];
  let bid = 1;
  const maxExtract = Math.min(pdf.numPages, 60);

  for (let p = 1; p <= maxExtract; p++) {
    const pg = await pdf.getPage(p);
    const vp = pg.getViewport({ scale: 1 });
    const tc = await pg.getTextContent();

    // Group items into visual lines by baseline Y
    const lines = [];
    for (const item of tc.items) {
      if (!item.str || !item.str.trim()) continue;
      const x = item.transform[4];
      const y = vp.height - item.transform[5];
      const h = Math.max(6, Math.abs(item.height || item.transform[3] || 10));
      const w = Math.max(2, item.width || 0);
      let line = lines.find((l) => Math.abs(l.y - y) < Math.max(3.5, h * 0.45));
      if (!line) {
        line = { y, minX: x, maxX: x + w, minY: y - h, maxY: y + 2, h, parts: [] };
        lines.push(line);
      }
      line.parts.push({ x, str: item.str });
      line.minX = Math.min(line.minX, x);
      line.maxX = Math.max(line.maxX, x + w);
      line.minY = Math.min(line.minY, y - h);
      line.maxY = Math.max(line.maxY, y + 2);
      line.h = Math.max(line.h, h);
    }
    lines.sort((a, b) => a.y - b.y);

    // Group nearby lines into paragraphs
    let cur = null;
    for (const line of lines) {
      line.parts.sort((a, b) => a.x - b.x);
      const text = line.parts.map((pt) => pt.str).join(" ").replace(/\s+/g, " ").trim();
      if (!text) continue;
      const gap = cur ? line.minY - cur.maxY : 999;
      const sameCol = cur && Math.abs(line.minX - cur.minX) < 110;
      const tooLong = cur && cur.text.length > 520;
      if (cur && gap >= -6 && gap <= line.h * 0.95 && sameCol && !tooLong) {
        cur.text += " " + text;
        cur.minX = Math.min(cur.minX, line.minX);
        cur.maxX = Math.max(cur.maxX, line.maxX);
        cur.maxY = Math.max(cur.maxY, line.maxY);
        cur.rects.push({ x: line.minX / vp.width, y: line.minY / vp.height, w: (line.maxX - line.minX) / vp.width, h: (line.maxY - line.minY) / vp.height });
      } else {
        if (cur && cur.text.length >= 16) blocks.push(cur);
        cur = {
          id: bid++,
          page: p,
          text,
          maxH: line.h,
          minX: line.minX,
          maxX: line.maxX,
          minY: line.minY,
          maxY: line.maxY,
          rects: [{ x: line.minX / vp.width, y: line.minY / vp.height, w: (line.maxX - line.minX) / vp.width, h: (line.maxY - line.minY) / vp.height }],
        };
      }
    }
    if (cur && cur.text.length >= 16) blocks.push(cur);
  }

  state.blocks = blocks.map((b) => ({ id: b.id, page: b.page, text: b.text, rects: mergeRects(b.rects), maxH: b.maxH }));
  state.blockById = new Map(state.blocks.map((b) => [b.id, b]));

  // Infer section outline heuristically (matches numbered academic headings / Abstract / Conclusion / References)
  const sections = [];
  const headRe = /^(?:abstract|introduction|related work|background|method(?:s|ology)?|architecture|approach|experiments?|evaluation|results?|discussion|limitations?|conclusion(?:s)?|references|appendix|\d+(?:\.\d+)?\s+[A-Z][\w\s:\-]{2,56})$/i;
  for (const b of state.blocks) {
    if (b.text.length <= 72 && headRe.test(b.text.trim())) {
      sections.push({ index: sections.length, title: b.text.trim(), page: b.page, startBlock: b.id, endBlock: b.id });
    }
  }
  if (!sections.length) {
    for (let p = 1; p <= Math.min(pdf.numPages, 25); p++) {
      const first = state.blocks.find((b) => b.page === p);
      if (first) sections.push({ index: sections.length, title: `Page ${p}`, page: p, startBlock: first.id, endBlock: first.id });
    }
  }
  for (let i = 0; i < sections.length; i++) {
    sections[i].endBlock = i + 1 < sections.length ? sections[i + 1].startBlock - 1 : (state.blocks.at(-1)?.id || sections[i].startBlock);
  }
  state.sections = sections;

  const totalChars = state.blocks.reduce((n, b) => n + b.text.length, 0);
  $("#ctx-info").textContent = `${state.blocks.length} blocks · ${Math.round(totalChars / 1000)}k chars`;
}

function mergeRects(rects) {
  if (!rects.length) return [];
  const minX = Math.min(...rects.map((r) => r.x));
  const maxX = Math.max(...rects.map((r) => r.x + r.w));
  const minY = Math.min(...rects.map((r) => r.y));
  const maxY = Math.max(...rects.map((r) => r.y + r.h));
  return [{ x: Math.max(0, minX - 0.004), y: Math.max(0, minY - 0.002), w: Math.min(1, maxX - minX + 0.008), h: Math.min(1, maxY - minY + 0.004) }];
}

function jumpToBlock(blockId) {
  const b = state.blockById.get(Number(blockId));
  if (!b) return;
  scrollToPage(b.page, b.rects[0]?.y || 0).then(() => {
    const pv = state.pageViews.get(b.page);
    if (!pv) return;
    for (const r of b.rects) {
      const box = document.createElement("div");
      box.className = "hl-box cat-jump";
      Object.assign(box.style, { left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` });
      pv.hlLayer.appendChild(box);
      setTimeout(() => box.remove(), 1450);
    }
  });
}

async function scrollToPage(pnum, fracY = 0) {
  const p = Math.max(1, Math.min(state.numPages || 1, pnum));
  const pv = state.pageViews.get(p);
  if (!pv) return;
  const scroll = $("#pdf-scroll");
  scroll.scrollTo({ top: Math.max(0, pv.wrap.offsetTop + pv.wrap.offsetHeight * fracY - 80), behavior: "smooth" });
  $("#pg-input").value = String(p);
  await renderPage(p);
}

/* =========================================================================
 * Annotations (Coordinate-mapped, persisted in localStorage)
 * ========================================================================= */
function loadAnnotations(docKey) {
  try { return JSON.parse(localStorage.getItem(`zair_annos_${docKey}`) || "[]"); }
  catch { return []; }
}
function saveAnnotations() {
  try { localStorage.setItem(`zair_annos_${state.docKey}`, JSON.stringify(state.annotations)); } catch {}
  updateAnnoCount();
}
function updateAnnoCount() { $("#anno-count").textContent = String(state.annotations.length); }

function paintPageHighlights(pnum) {
  const pv = state.pageViews.get(pnum);
  if (!pv) return;
  pv.hlLayer.innerHTML = "";
  const list = state.annotations.filter((a) => a.page === pnum);
  for (const a of list) {
    for (const r of a.rects || []) {
      const box = document.createElement("div");
      box.className = `hl-box cat-${a.cat || "user"}`;
      box.title = `[${a.cat || "user"}] ${a.text || ""}`;
      Object.assign(box.style, { left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` });
      box.onclick = (e) => { e.stopPropagation(); openAnnosModal(); };
      pv.hlLayer.appendChild(box);
    }
  }
}

function addBlockAnnotation(blockId, cat = "contribution", note = "", source = "ai") {
  const blk = state.blockById.get(Number(blockId));
  if (!blk) return false;
  if (state.annotations.some((a) => a.blockId === blk.id && a.source === source)) return false;
  state.annotations.push({
    id: `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    blockId: blk.id,
    page: blk.page,
    rects: blk.rects,
    cat,
    text: note || blk.text.slice(0, 140),
    source,
    ts: Date.now(),
  });
  saveAnnotations();
  paintPageHighlights(blk.page);
  return true;
}

function removeBlockAnnotations(blockId) {
  const pages = new Set(state.annotations.filter((a) => a.blockId === Number(blockId)).map((a) => a.page));
  state.annotations = state.annotations.filter((a) => a.blockId !== Number(blockId));
  saveAnnotations();
  for (const p of pages) paintPageHighlights(p);
}

/* =========================================================================
 * Crop Figure Tool (Real PDF.js Canvas Snapshot -> Multimodal Attachment)
 * ========================================================================= */
function bindCropOnPage(wrap, pnum) {
  let startX = 0, startY = 0, rectEl = null, overlay = null;
  wrap.addEventListener("pointerdown", (e) => {
    if (!state.cropMode) return;
    e.preventDefault();
    const r = wrap.getBoundingClientRect();
    startX = e.clientX - r.left;
    startY = e.clientY - r.top;
    rectEl = document.createElement("div");
    rectEl.className = "crop-rect";
    overlay = document.createElement("div");
    overlay.className = "crop-overlay";
    overlay.appendChild(rectEl);
    wrap.appendChild(overlay);
    const onMove = (ev) => {
      const cx = Math.max(0, Math.min(r.width, ev.clientX - r.left));
      const cy = Math.max(0, Math.min(r.height, ev.clientY - r.top));
      Object.assign(rectEl.style, { left: `${Math.min(startX, cx)}px`, top: `${Math.min(startY, cy)}px`, width: `${Math.abs(cx - startX)}px`, height: `${Math.abs(cy - startY)}px` });
    };
    const onUp = (ev) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      const cx = Math.max(0, Math.min(r.width, ev.clientX - r.left));
      const cy = Math.max(0, Math.min(r.height, ev.clientY - r.top));
      const x = Math.min(startX, cx), y = Math.min(startY, cy), w = Math.abs(cx - startX), h = Math.abs(cy - startY);
      overlay.remove();
      setCropMode(false);
      if (w < 16 || h < 16) return;
      const pv = state.pageViews.get(pnum);
      if (!pv?.rendered) return;
      const dprX = pv.canvas.width / r.width;
      const dprY = pv.canvas.height / r.height;
      const out = document.createElement("canvas");
      out.width = Math.max(1, Math.floor(w * dprX));
      out.height = Math.max(1, Math.floor(h * dprY));
      out.getContext("2d").drawImage(pv.canvas, x * dprX, y * dprY, w * dprX, h * dprY, 0, 0, out.width, out.height);
      const dataUrl = out.toDataURL("image/png");
      state.attachments.push({ type: "image", dataUrl, page: pnum });
      renderAttachments();
      $("#chat-input").focus();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  });
}

function setCropMode(on) {
  state.cropMode = on;
  $("#btn-crop").classList.toggle("active", on);
  $("#pdf-scroll").style.cursor = on ? "crosshair" : "";
}

async function capturePageDataUrl(pnum) {
  await renderPage(pnum);
  const pv = state.pageViews.get(pnum);
  if (!pv?.rendered) return null;
  const maxW = 1024;
  const scale = Math.min(1, maxW / pv.canvas.width);
  const out = document.createElement("canvas");
  out.width = Math.floor(pv.canvas.width * scale);
  out.height = Math.floor(pv.canvas.height * scale);
  out.getContext("2d").drawImage(pv.canvas, 0, 0, out.width, out.height);
  return out.toDataURL("image/jpeg", 0.82);
}

/* =========================================================================
 * Real Zero-Key Semantic Scholar API Client (CORS * confirmed live)
 * ========================================================================= */
async function s2Lookup(query) {
  const q = (query || state.arxivId || state.docTitle || "").trim();
  if (!q) return { error: "No title or arXiv ID available." };
  const arxivMatch = q.match(/(\d{4}\.\d{4,5})/);
  const cacheKey = `lookup:${q}`;
  if (state.s2Cache.has(cacheKey)) return state.s2Cache.get(cacheKey);

  let paper = null;
  if (arxivMatch) {
    const r = await fetch(`https://api.semanticscholar.org/graph/v1/paper/ARXIV:${arxivMatch[1]}?fields=paperId,title,authors,year,venue,citationCount,referenceCount,abstract,url,externalIds`);
    if (r.ok) paper = await r.json();
  }
  if (!paper) {
    const r = await fetch(`https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(q)}&limit=1&fields=paperId,title,authors,year,venue,citationCount,referenceCount,abstract,url,externalIds`);
    if (r.ok) { const j = await r.json(); paper = j.data?.[0] || null; }
  }
  if (!paper) return { error: `Semantic Scholar returned no match for "${q}".` };
  state.s2Cache.set(cacheKey, paper);
  return paper;
}

async function s2References(query) {
  const p = await s2Lookup(query);
  if (p.error || !p.paperId) return { error: p.error || "No paperId" };
  const r = await fetch(`https://api.semanticscholar.org/graph/v1/paper/${p.paperId}/references?limit=15&fields=title,year,venue,citationCount,authors,url,externalIds`);
  if (!r.ok) return { error: `S2 HTTP ${r.status}` };
  const j = await r.json();
  return { paper: p, items: (j.data || []).map((x) => x.citedPaper).filter((x) => x?.title) };
}

async function s2Citations(query) {
  const p = await s2Lookup(query);
  if (p.error || !p.paperId) return { error: p.error || "No paperId" };
  const r = await fetch(`https://api.semanticscholar.org/graph/v1/paper/${p.paperId}/citations?limit=15&fields=title,year,venue,citationCount,authors,url,externalIds`);
  if (!r.ok) return { error: `S2 HTTP ${r.status}` };
  const j = await r.json();
  return { paper: p, items: (j.data || []).map((x) => x.citingPaper).filter((x) => x?.title) };
}

async function sendMessage(rawText) {
  const txt = (rawText ?? $("#chat-input").value).trim();
  if (!txt || state.streaming) return;
  $("#chat-input").value = "";
  appendMsgEl("user", txt);

  if (/references|参考文献/.test(txt)) return handleLiveAction("s2-refs");
  if (/related_papers|后续|引用/.test(txt)) return handleLiveAction("s2-cites");

  if (state.docKey === "ernie5") {
    const key = matchDemoScript(txt);
    if (key) return streamDemoText(key);
    const b = appendStreamingBubble();
    b.innerHTML = `<p>${t(
      "可直接点击下方主题体验 <strong>ERNIE 5.0 真实坐标溯源精读</strong>，或免费实时查询 <strong>Semantic Scholar</strong>；也可以直接下载 Zotero <code>.xpi</code> 插件在任意论文上使用完整功能。",
      "Pick any topic below to explore <strong>real ERNIE 5.0 coordinate citations</strong>, query <strong>Semantic Scholar</strong> live, or install the Zotero <code>.xpi</code> plugin for full reading on any paper."
    )}</p><div class="live-actions" style="margin-top:8px">
      <button class="live-btn" type="button" data-d="summary">${t("总结全文", "Summarize")}</button>
      <button class="live-btn" type="button" data-d="contributions">${t("核心贡献", "Contributions")}</button>
      <button class="live-btn" type="button" data-d="method">${t("方法拆解", "Method")}</button>
      <button class="live-btn" type="button" data-d="review">${t("评审视角", "Review")}</button>
      <button class="live-btn" type="button" data-d="limitations">${t("局限与后续", "Limitations")}</button>
    </div>`;
    b.querySelectorAll("[data-d]").forEach((btn) => btn.onclick = () => streamDemoText(btn.dataset.d));
    scrollChatBottom();
    return;
  }

  const b = appendStreamingBubble();
  b.innerHTML = `<p>${t(
    "已解析当前 PDF 的真实坐标块！你可以立即点「浏览坐标块」跳转高亮、划词保存标注，或用 Semantic Scholar 查文献信息、参考文献与后续引用。想对这份 PDF 做自由 AI 对话，安装桌面 Zotero <code>.xpi</code> 插件即可。",
    "Real PDF coordinate blocks extracted! Browse blocks to jump & highlight, select text to annotate, or query Semantic Scholar live. Install the Zotero <code>.xpi</code> plugin for full AI chat on any paper."
  )}</p><div class="live-actions" style="margin-top:8px">
    <button class="live-btn" type="button" data-x="blocks">📑 ${t("浏览坐标块", "Browse Blocks")}</button>
    <button class="live-btn" type="button" data-x="s2-info">📚 ${t("论文信息 (S2)", "Metadata (S2)")}</button>
    <button class="live-btn" type="button" data-x="s2-refs">🔗 ${t("参考文献", "References")}</button>
  </div>`;
  b.querySelectorAll("[data-x]").forEach((btn) => btn.onclick = () => handleLiveAction(btn.dataset.x));
  scrollChatBottom();
}

/* =========================================================================
 * UI Rendering (Workspace, Messages, Skills, Chips, Modals)
 * ========================================================================= */
function renderWorkspace(skipAutoDemo = false) {
  const box = $("#ai-messages");
  box.innerHTML = "";
  const totalChars = state.blocks.reduce((n, b) => n + b.text.length, 0);
  const w = document.createElement("div");
  w.className = "welcome-card";
  w.innerHTML = `
    <div class="welcome-title">
      <span>${esc(state.docTitle.slice(0, 56))}</span>
      <span class="status-dot live" title="Ready"></span>
    </div>
    <p class="welcome-sub">${
      state.docKey === "ernie5"
        ? t("<strong>真实 PDF + 真实坐标溯源互动演示：</strong>无需任何配置，点下方按钮、「⚡ 通读批注 Agent」或任意 <code>p1/p3/p9</code> 页码徽标即可实时跳页并写入彩色标注；文献查询直连 Semantic Scholar。", "<strong>Interactive demo on a real 36-page PDF:</strong> Click Summarize, ⚡ Auto-Annotate, or any <code>p1/p3/p9</code> badge to jump & paint real highlights; citations hit Semantic Scholar live.")
        : t("已载入你的 PDF 并提取真实坐标块！支持全文搜索跳转、划词高亮、框选图表、以及直连 <strong>Semantic Scholar</strong> 查询论文信息、参考文献与后续引用。", "PDF loaded with real coordinate blocks! Search, highlight selections, crop figures, and query <strong>Semantic Scholar</strong> live.")
    }</p>
    <div class="pdf-stat-grid">
      <div class="pdf-stat"><div class="k">Pages</div><div class="v">${state.numPages}</div></div>
      <div class="pdf-stat"><div class="k">PDF Blocks</div><div class="v">${state.blocks.length}</div></div>
      <div class="pdf-stat"><div class="k">Chars</div><div class="v">${Math.round(totalChars / 1000)}k</div></div>
    </div>
    <div class="live-actions">
      ${state.docKey === "ernie5" ? `<button class="live-btn connect" type="button" data-live="demo-summary">✨ ${t("演示精读总结", "Demo Summary")}</button><button class="live-btn" type="button" data-live="demo-agent">⚡ ${t("演示自动批注", "Demo Agent")}</button>` : ""}
      <button class="live-btn" type="button" data-live="s2-info">📚 ${t("论文信息 (S2)", "Metadata (S2)")}</button>
      <button class="live-btn" type="button" data-live="s2-refs">🔗 ${t("参考文献", "References")}</button>
      <button class="live-btn" type="button" data-live="s2-cites">↗ ${t("后续引用", "Citations")}</button>
      <button class="live-btn" type="button" data-live="blocks">📑 ${t("浏览坐标块", "Browse Blocks")}</button>
    </div>
  `;
  box.appendChild(w);
  w.querySelectorAll("[data-live]").forEach((b) => b.onclick = () => handleLiveAction(b.dataset.live));
  renderSkills();
  if (!skipAutoDemo && state.docKey === "ernie5" && !state.messages.length) {
    const pre = appendStreamingBubble();
    const entry = DEMO_SCRIPTS.summary;
    const full = hydrateAnchors(state.lang === "zh" ? entry.zh : entry.en);
    pre.innerHTML = renderRich(full);
    bindBubbleClicks(pre);
    const meta = document.createElement("div");
    meta.className = "msg-meta";
    meta.textContent = t(
      "互动演示 · 基于 ERNIE 5.0 真实 PDF 坐标块（点 p1/p3/p9 跳页，点 +高亮 写标注）",
      "Interactive demo · Real ERNIE 5.0 PDF blocks (click p1/p3/p9 to jump, +Highlight to annotate)"
    );
    pre.closest(".msg").appendChild(meta);
    state.messages.push({ role: "assistant", content: full });
  }
}

async function handleLiveAction(kind) {
  if (kind === "blocks") return showBlockBrowser();
  if (kind === "demo-summary") return streamDemoText("summary", t("精读总结", "Summary"));
  if (kind === "demo-agent") return runDemoAgent();
  const bubble = appendStreamingBubble();
  bubble.innerHTML = `<span style="color:var(--ink-3)">Querying Semantic Scholar live API…</span>`;
  scrollChatBottom();
  try {
    if (kind === "s2-info") {
      const p = await s2Lookup();
      if (p.error) { bubble.textContent = p.error; return; }
      const authors = (p.authors || []).slice(0, 6).map((a) => a.name).join(", ");
      bubble.innerHTML = `
        <div class="s2-paper">
          <a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.title)}</a>
          <div class="s2-meta">${esc(p.venue || "arXiv")} · ${esc(p.year || "")} · Cited by ${p.citationCount ?? "—"} · Refs ${p.referenceCount ?? "—"}</div>
          <p style="font-size:12px;color:var(--ink-2);margin-top:4px">${esc(authors)}${(p.authors || []).length > 6 ? " et al." : ""}</p>
          ${p.abstract ? `<p style="font-size:12px;margin-top:6px;line-height:1.55">${esc(p.abstract.slice(0, 600))}${p.abstract.length > 600 ? "…" : ""}</p>` : ""}
        </div>`;
    } else if (kind === "s2-refs" || kind === "s2-cites") {
      const res = kind === "s2-refs" ? await s2References() : await s2Citations();
      if (res.error) { bubble.textContent = res.error; return; }
      const head = kind === "s2-refs" ? t(`参考文献（Semantic Scholar 实时 · ${res.items.length} 条）`, `References (${res.items.length} live)`) : t(`后续引用（Semantic Scholar 实时 · ${res.items.length} 条）`, `Citations (${res.items.length} live)`);
      bubble.innerHTML = `<div style="font-weight:700;margin-bottom:6px">${esc(head)}</div>` +
        (res.items.length ? res.items.map((it) => `
          <div class="s2-paper">
            <a href="${esc(it.url || "#")}" target="_blank" rel="noopener">${esc(it.title)}</a>
            <div class="s2-meta">${esc(it.venue || "")} ${esc(it.year || "")} · Cited ${it.citationCount ?? "—"}</div>
          </div>`).join("") : `<div style="color:var(--ink-3);font-size:12px">No records returned yet.</div>`);
    }
  } catch (e) {
    bubble.textContent = `Semantic Scholar error: ${e.message}`;
  }
  scrollChatBottom();
}

function showBlockBrowser() {
  const m = document.createElement("div");
  m.className = "msg system-card";
  const b = document.createElement("div");
  b.className = "msg-bubble";
  const sample = state.blocks.slice(0, 24);
  b.innerHTML = `<div style="font-weight:700;margin-bottom:4px">${t(`真实提取的 PDF 文本块（共 ${state.blocks.length} 块，预览前 24 块 — 点击跳页并高亮坐标）`, `Extracted PDF Blocks (${state.blocks.length} total — click any block to jump & highlight)`)}</div>` +
    sample.map((blk) => `
      <div class="block-item" data-jump-block="${blk.id}">
        <div class="bh"><span>[B${blk.id} p${blk.page}]</span><button type="button" class="anno-prop" data-quick-hl="${blk.id}" style="margin:0;padding:1px 6px;font-size:10px">+ ${t("高亮", "Highlight")}</button></div>
        <p>${esc(blk.text.slice(0, 140))}${blk.text.length > 140 ? "…" : ""}</p>
      </div>`).join("");
  m.appendChild(b);
  $("#ai-messages").appendChild(m);
  b.querySelectorAll("[data-quick-hl]").forEach((btn) => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const bid = Number(btn.dataset.quickHl);
      if (btn.classList.contains("applied")) {
        removeBlockAnnotations(bid);
        btn.classList.remove("applied");
        btn.textContent = `+ ${t("高亮", "Highlight")}`;
      } else {
        addBlockAnnotation(bid, "user", "", "user");
        jumpToBlock(bid);
        btn.classList.add("applied");
        btn.textContent = `✓ · ✕`;
      }
    };
  });
  bindBubbleClicks(b);
  scrollChatBottom();
}

function appendMsgEl(role, text, images = []) {
  const wrap = document.createElement("div");
  wrap.className = `msg ${role}`;
  for (const img of images) {
    const im = document.createElement("img");
    im.className = "msg-img-thumb";
    im.src = img;
    wrap.appendChild(im);
  }
  const bubble = document.createElement("div");
  bubble.className = "msg-bubble";
  bubble.textContent = text;
  wrap.appendChild(bubble);
  $("#ai-messages").appendChild(wrap);
  scrollChatBottom();
  return bubble;
}

function appendStreamingBubble() {
  const wrap = document.createElement("div");
  wrap.className = "msg assistant";
  const bubble = document.createElement("div");
  bubble.className = "msg-bubble";
  bubble.innerHTML = `<span style="color:var(--ink-3)">…</span>`;
  wrap.appendChild(bubble);
  $("#ai-messages").appendChild(wrap);
  return bubble;
}

function appendToolLog(name, args, out) {
  const det = document.createElement("details");
  det.className = "tool-log";
  det.innerHTML = `<summary>tool · ${esc(name)}(${esc(JSON.stringify(args))})</summary><pre>${esc(String(out).slice(0, 1200))}</pre>`;
  $("#ai-messages").appendChild(det);
}

function appendSystemNotice(txt) {
  const el = document.createElement("div");
  el.className = "tool-log";
  el.style.borderLeftColor = "var(--crimson)";
  el.style.color = "var(--crimson)";
  el.textContent = txt;
  $("#ai-messages").appendChild(el);
}

function bindBubbleClicks(el) {
  el.querySelectorAll("[data-jump-block]").forEach((btn) => {
    btn.onclick = () => jumpToBlock(btn.dataset.jumpBlock);
  });
  el.querySelectorAll("[data-prop-block]").forEach((btn) => {
    btn.onclick = () => {
      const bid = Number(btn.dataset.propBlock);
      const kind = btn.dataset.propKind;
      const note = btn.dataset.propNote || "";
      const isApplied = btn.classList.contains("applied");
      const blk = state.blockById.get(bid);
      const pg = blk ? `p${blk.page}` : `B${bid}`;
      if (isApplied) {
        removeBlockAnnotations(bid);
        btn.classList.remove("applied");
        btn.textContent = `+ ${kind === "hl" ? t("高亮", "Highlight") : t("批注", "Note")} ${pg}`;
      } else {
        addBlockAnnotation(bid, kind === "hl" ? "contribution" : "method", note, "ai");
        jumpToBlock(bid);
        btn.classList.add("applied");
        btn.textContent = `✓ ${pg} · ✕`;
      }
    };
  });
}

function scrollChatBottom() {
  const m = $("#ai-messages");
  m.scrollTop = m.scrollHeight;
}

function renderSkills() {
  const sel = $("#skill-select");
  sel.innerHTML = SKILLS.map((s) => `<option value="${s.id}"${s.id === state.skill ? " selected" : ""}>${state.lang === "zh" ? s.zh : s.en}</option>`).join("");
  const cur = SKILLS.find((s) => s.id === state.skill) || SKILLS[0];
  const chips = $("#ai-chips");
  chips.innerHTML = cur.chips.map((c, i) => `<button class="chip-btn" type="button" data-chip="${i}">${state.lang === "zh" ? c.zh : c.en}</button>`).join("");
  chips.querySelectorAll("[data-chip]").forEach((b) => {
    b.onclick = () => sendMessage(cur.chips[Number(b.dataset.chip)].q);
  });
}

function renderAttachments() {
  const strip = $("#attach-strip");
  strip.innerHTML = state.attachments.map((a, i) =>
    a.type === "image"
      ? `<span class="attach-pill"><img src="${a.dataUrl}" alt="" /><span>p${a.page} fig</span><button type="button" data-rm="${i}">✕</button></span>`
      : `<span class="attach-pill"><span>[p${a.page}] ${esc(a.text.slice(0, 32))}…</span><button type="button" data-rm="${i}">✕</button></span>`
  ).join("");
  strip.querySelectorAll("[data-rm]").forEach((b) => {
    b.onclick = () => { state.attachments.splice(Number(b.dataset.rm), 1); renderAttachments(); };
  });
}

function updateSendBtn() {
  const btn = $("#btn-send");
  if (state.streaming) { btn.classList.add("stop"); btn.textContent = t("停止", "Stop"); }
  else { btn.classList.remove("stop"); btn.textContent = t("发送", "Send"); }
}

/* =========================================================================
 * Illustrated Share Page Generator (paper-craft style + 4 themes + Live Preview)
 * ========================================================================= */
let currentShareTheme = "journal";
let currentShareHtml = "";
let cachedFig1DataUrl = null;

async function getFig1DataUrl() {
  if (cachedFig1DataUrl) return cachedFig1DataUrl;
  try {
    const r = await fetch("assets/ernie5-fig1.webp");
    if (!r.ok) return null;
    const blob = await r.blob();
    cachedFig1DataUrl = await new Promise((res) => {
      const fr = new FileReader();
      fr.onload = () => res(fr.result);
      fr.readAsDataURL(blob);
    });
    return cachedFig1DataUrl;
  } catch { return null; }
}

function renderShareMarkdown(raw) {
  let s = String(raw || "");
  const svgs = [];
  s = s.replace(/```svg\s*([\s\S]*?)```/gi, (_, code) => { svgs.push(sanitizeSvg(code)); return `%%SH_SVG_${svgs.length - 1}%%`; });
  const maths = [];
  s = s.replace(/\$\$([\s\S]+?)\$\$/g, (_, m) => { maths.push({ tex: m, display: true }); return `%%SH_MATH_${maths.length - 1}%%`; });
  s = s.replace(/(^|[^\\$])\$([^\n$]+?)\$/g, (_, pre, m) => { maths.push({ tex: m, display: false }); return `${pre}%%SH_MATH_${maths.length - 1}%%`; });
  s = s.replace(/\[\[(hl|note):(\d+)(?:\|([^\]]*))?\]\]/g, "");
  s = s.replace(/\[B(\d+)(?:\s+p\d+)?\]/g, (_, bid) => {
    const blk = state.blockById.get(Number(bid));
    return `\`${blk ? `p.${blk.page}` : `B${bid}`}\``;
  });
  let html = window.marked ? window.marked.parse(s, { breaks: true, gfm: true }) : esc(s).replace(/\n/g, "<br>");
  html = sanitizeHtml(html);
  html = html.replace(/%%SH_MATH_(\d+)%%/g, (_, i) => {
    const it = maths[Number(i)];
    if (!it || !window.katex) return `<code>${esc(it?.tex || "")}</code>`;
    try { return window.katex.renderToString(it.tex, { displayMode: it.display, throwOnError: false }); }
    catch { return `<code>${esc(it.tex)}</code>`; }
  });
  html = html.replace(/%%SH_SVG_(\d+)%%/g, (_, i) => `<div class="svg-card">${svgs[Number(i)] || ""}</div>`);
  return html;
}

function buildShareHtml(theme = "journal", fig1DataUrl = null) {
  const isErnie = state.docKey === "ernie5";
  const meta = isErnie ? ERNIE_META : { title: state.docTitle, authors: [], venue: "", year: "", arxiv: state.arxivId, url: state.arxivId ? `https://arxiv.org/abs/${state.arxivId}` : "", tags: [], abstract: "" };
  const s2 = state.s2Cache.get(`lookup:${state.arxivId}`) || state.s2Cache.get(`lookup:${state.docTitle}`);
  const citeTxt = s2?.citationCount != null ? `Cited by ${s2.citationCount}` : "";
  const catColors = { contribution: "#b4690e", method: "#2b6cb0", result: "#2f6f4e", limitation: "#c22936", keyterm: "#6b4fa0", user: "#8b6914" };
  const catLabels = { contribution: "核心贡献 · Contribution", method: "方法设计 · Method", result: "实验结果 · Result", limitation: "局限/未来 · Limitation", keyterm: "关键概念 · Term", user: "个人批注 · Note" };

  const primaryMsg = state.messages.find((m) => m.role === "assistant")?.content || (isErnie ? hydrateAnchors(DEMO_SCRIPTS.summary.zh) : "");
  const primaryHtml = primaryMsg ? renderShareMarkdown(primaryMsg) : `<p>当前尚未生成总结内容。</p>`;

  const userFigs = state.messages.flatMap((m) => (m.images || []).map((src) => ({ src, cap: "用户框选图表" })));
  const figs = [
    ...(isErnie && fig1DataUrl ? [{ src: fig1DataUrl, cap: "Figure 1 · ERNIE 5.0 统一自回归全模态架构（原始论文 p.4 裁剪）" }] : []),
    ...userFigs,
  ];
  const extraMsgs = state.messages.slice(1);

  const toc = [
    { id: "sec-summary", label: "01 精读总览" },
    ...(figs.length ? [{ id: "sec-figs", label: "02 论文原图" }] : []),
    ...(isErnie ? [{ id: "sec-matrix", label: "03 亮点与边界" }] : []),
    { id: "sec-annos", label: `04 标注清单 (${state.annotations.length})` },
    ...(extraMsgs.length ? [{ id: "sec-qa", label: `05 问答记录 (${extraMsgs.length})` }] : []),
  ];

  const katexCss = `<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css" crossorigin="anonymous" media="print" onload="this.media='all'"/>`;
  return `<!DOCTYPE html>
<html lang="zh-CN" data-theme="${esc(theme)}">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1.0"/>
<title>${esc(meta.title)} · AI Reader 图文精读</title>
${katexCss}
<style>
:root,html[data-theme="journal"]{--bg:#f6f3ec;--surface:#fff;--soft:#fbf9f4;--ink:#1b1a17;--ink2:#4a463e;--muted:#7b7568;--line:rgba(27,26,23,.12);--accent:#2b6cb0;--accent-soft:rgba(43,108,176,.11);--crimson:#c22936;--sage:#2f6f4e;--amber:#b4690e;--r:12px;--shadow:0 8px 28px -14px rgba(27,26,23,.18);--serif:'Iowan Old Style','New York','Songti SC',Georgia,serif}
html[data-theme="modern"]{--bg:#f4f7fb;--surface:#fff;--soft:#f8fafd;--ink:#0f172a;--ink2:#475569;--muted:#64748b;--line:rgba(15,23,42,.10);--accent:#2563eb;--accent-soft:rgba(37,99,235,.10);--serif:-apple-system,'SF Pro Display','PingFang SC',sans-serif}
html[data-theme="swiss"]{--bg:#f3f3f0;--surface:#fff;--soft:#fafaf7;--ink:#0a0a0a;--ink2:#333;--muted:#666;--line:#1a1a1a;--accent:#d12026;--accent-soft:rgba(209,32,38,.09);--r:2px;--shadow:none;--serif:'Helvetica Neue',-apple-system,'PingFang SC',sans-serif}
html[data-theme="dark"]{--bg:#0b0e14;--surface:#131823;--soft:#181e2c;--ink:#f0efe9;--ink2:#abb3c4;--muted:#747e93;--line:rgba(255,255,255,.10);--accent:#60a5fa;--accent-soft:rgba(96,165,250,.16);--crimson:#f05a67;--sage:#34d399;--amber:#f59e0b;--shadow:0 12px 36px rgba(0,0,0,.55)}
*{box-sizing:border-box;margin:0;padding:0}
html{scroll-behavior:smooth;background:var(--bg);color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','SF Pro Text',sans-serif}
body{line-height:1.72;padding:24px 20px 64px;background:var(--bg);color:var(--ink)}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
.layout{display:grid;grid-template-columns:216px minmax(0,1fr);gap:34px;max-width:1120px;margin:0 auto;align-items:start}
.toc{position:sticky;top:24px;padding:14px 12px;background:var(--surface);border:1px solid var(--line);border-radius:var(--r);box-shadow:var(--shadow)}
.toc .lbl{font-family:ui-monospace,monospace;font-size:10.5px;letter-spacing:.1em;text-transform:uppercase;color:var(--muted);margin-bottom:10px;display:block;padding-left:8px}
.toc a{display:block;padding:6px 9px;border-radius:6px;font-size:13px;color:var(--ink2);border-left:2px solid transparent;margin-bottom:2px}
.toc a.active,.toc a:hover{color:var(--accent);background:var(--accent-soft);border-left-color:var(--accent);text-decoration:none;font-weight:600}
.theme-bar{display:flex;gap:5px;margin-top:14px;padding-top:10px;border-top:1px solid var(--line);padding-left:4px}
.theme-bar button{width:18px;height:18px;border-radius:999px;border:1.5px solid rgba(0,0,0,.18);cursor:pointer}
.theme-bar button.on{border-color:var(--crimson);transform:scale(1.12)}
.content{min-width:0}
.hero{background:var(--surface);border:1px solid var(--line);border-radius:var(--r);padding:30px 32px;box-shadow:var(--shadow);margin-bottom:22px;border-top:4px solid var(--accent)}
.kicker{font-family:ui-monospace,monospace;font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--accent);margin-bottom:10px}
.hero h1{font-family:var(--serif);font-size:clamp(26px,3.2vw,36px);line-height:1.18;letter-spacing:-.02em;margin-bottom:10px}
.authors{font-size:13.5px;color:var(--ink2);margin-bottom:10px}
.badges{display:flex;flex-wrap:wrap;gap:7px;margin-bottom:14px}
.badge{font-family:ui-monospace,monospace;font-size:11.5px;padding:3px 10px;border-radius:999px;border:1px solid var(--line);background:var(--soft);color:var(--ink2)}
.badge.link{background:var(--accent-soft);color:var(--accent);border-color:transparent;font-weight:600}
.abstract{background:var(--soft);border-left:3px solid var(--accent);padding:13px 16px;border-radius:0 8px 8px 0;font-size:13.8px;color:var(--ink2);line-height:1.68}
.abstract strong{display:block;font-family:ui-monospace,monospace;font-size:10.5px;letter-spacing:.08em;color:var(--muted);margin-bottom:4px;text-transform:uppercase}
.tags{display:flex;flex-wrap:wrap;gap:6px;margin-top:12px}
.tag{font-size:11.5px;padding:2px 9px;border-radius:6px;background:var(--soft);border:1px solid var(--line);color:var(--ink2)}
section.card{background:var(--surface);border:1px solid var(--line);border-radius:var(--r);padding:24px 28px;margin-bottom:20px;box-shadow:var(--shadow);scroll-margin-top:20px}
section.card h2{font-family:var(--serif);font-size:21px;margin-bottom:14px;padding-bottom:8px;border-bottom:1px solid var(--line);display:flex;align-items:center;gap:10px}
section.card h2 .n{font-family:ui-monospace,monospace;font-size:11px;padding:2px 7px;border-radius:4px;background:var(--ink);color:var(--bg)}
.prose h3{font-size:16px;margin:14px 0 8px}
.prose p{margin:8px 0;color:var(--ink2);font-size:14.6px}
.prose ul,.prose ol{padding-left:20px;margin:8px 0}
.prose li{margin:6px 0;font-size:14.5px;color:var(--ink2)}
.prose strong{color:var(--ink)}
.prose code{font-family:ui-monospace,monospace;font-size:12px;background:var(--accent-soft);color:var(--accent);padding:1px 6px;border-radius:999px;font-weight:600}
.katex-display{overflow-x:auto;padding:12px;margin:14px 0;background:var(--soft);border:1px solid var(--line);border-radius:8px}
.svg-card{background:var(--soft);border:1px solid var(--line);border-radius:10px;padding:16px;margin:14px 0;text-align:center}
.svg-card svg{max-width:100%;height:auto}
.fig-card{background:var(--soft);border:1px solid var(--line);border-radius:10px;padding:16px;margin:12px 0;text-align:center}
.fig-card img{max-width:100%;height:auto;border-radius:6px;background:#fff;box-shadow:0 2px 12px rgba(0,0,0,.08)}
.fig-cap{font-size:12.5px;color:var(--muted);margin-top:10px}
.split-2{display:grid;grid-template-columns:1fr 1fr;gap:14px}
.panel{border:1px solid var(--line);border-radius:8px;padding:14px 16px;background:var(--soft)}
.panel.good{border-top:3px solid var(--sage)}
.panel.warn{border-top:3px solid var(--crimson)}
.panel h4{font-size:13.5px;margin-bottom:8px}
.panel ul{padding-left:18px;font-size:13.6px;color:var(--ink2)}
.panel li{margin:5px 0}
.anno-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px}
.anno-item{border:1px solid var(--line);border-left:4px solid var(--accent);border-radius:8px;padding:11px 14px;background:var(--soft);font-size:13.3px;color:var(--ink2)}
.anno-top{display:flex;justify-content:space-between;font-family:ui-monospace,monospace;font-size:10.5px;font-weight:700;margin-bottom:5px}
.qa-item{border:1px solid var(--line);border-radius:8px;padding:14px 16px;margin-bottom:10px;background:var(--soft)}
.qa-role{font-family:ui-monospace,monospace;font-size:10.5px;font-weight:700;color:var(--accent);margin-bottom:5px;text-transform:uppercase}
footer{text-align:center;color:var(--muted);font-size:12px;margin-top:20px}
@media(max-width:860px){.layout{grid-template-columns:1fr}.toc{position:static}.split-2{grid-template-columns:1fr}}
</style>
</head>
<body>
<div class="layout">
  <nav class="toc">
    <span class="lbl">目录 Contents</span>
    ${toc.map((t, i) => `<a href="#${t.id}" class="${i === 0 ? "active" : ""}">${esc(t.label)}</a>`).join("")}
    <div class="theme-bar" title="Switch Theme">
      <button data-t="journal" style="background:#f2ece0" class="${theme === "journal" ? "on" : ""}"></button>
      <button data-t="modern" style="background:#2563eb" class="${theme === "modern" ? "on" : ""}"></button>
      <button data-t="swiss" style="background:#d12026" class="${theme === "swiss" ? "on" : ""}"></button>
      <button data-t="dark" style="background:#131823" class="${theme === "dark" ? "on" : ""}"></button>
    </div>
  </nav>
  <main class="content">
    <header class="hero">
      <div class="kicker">AI Reader · Paper-Craft Note · ${state.numPages} Pages</div>
      <h1>${esc(meta.title)}</h1>
      ${meta.authors?.length ? `<div class="authors">${meta.authors.map(esc).join(" · ")}</div>` : ""}
      <div class="badges">
        ${meta.venue || meta.year ? `<span class="badge">${esc([meta.venue, meta.year].filter(Boolean).join(" · "))}</span>` : ""}
        ${meta.arxiv ? `<a class="badge link" href="https://arxiv.org/abs/${esc(meta.arxiv)}" target="_blank" rel="noopener">arXiv:${esc(meta.arxiv)} ↗</a>` : ""}
        ${citeTxt ? `<span class="badge">${esc(citeTxt)}</span>` : ""}
        <span class="badge">${state.annotations.length} Annotations</span>
      </div>
      ${meta.abstract ? `<div class="abstract"><strong>Abstract · 摘要</strong>${esc(meta.abstract)}</div>` : ""}
      ${meta.tags?.length ? `<div class="tags">${meta.tags.map((g) => `<span class="tag">${esc(g)}</span>`).join("")}</div>` : ""}
    </header>

    <section class="card" id="sec-summary">
      <h2><span class="n">01</span> 精读总览</h2>
      <div class="prose">${primaryHtml}</div>
    </section>

    ${figs.length ? `<section class="card" id="sec-figs">
      <h2><span class="n">02</span> 论文原图与图表摘录</h2>
      ${figs.map((f) => `<figure class="fig-card"><img src="${f.src}" alt="${esc(f.cap)}"/><figcaption class="fig-cap">${esc(f.cap)}</figcaption></figure>`).join("")}
    </section>` : ""}

    ${isErnie ? `<section class="card" id="sec-matrix">
      <h2><span class="n">03</span> 核心亮点与阅读边界</h2>
      <div class="split-2">
        <div class="panel good">
          <h4>架构与训练亮点</h4>
          <ul>
            <li>统一 next-group-of-tokens 自回归覆盖文本 / 图像 / 视频 / 音频</li>
            <li>模态无关超稀疏 MoE 路由，消除手工分模态专家切分</li>
            <li>Elastic Training 单次预训练产出多尺寸子模型</li>
            <li>UM-RL + MISC 抑制训练-推理失配</li>
          </ul>
        </div>
        <div class="panel warn">
          <h4>局限与审阅关注点</h4>
          <ul>
            <li>万亿参数 + 超稀疏 MoE 使 RL 开销与稳定性要求极高</li>
            <li>部分评测采用内部评测框架，复现需核对具体口径</li>
            <li>层级感知专家分配与自适应负载均衡仍为后续方向</li>
          </ul>
        </div>
      </div>
    </section>` : ""}

    <section class="card" id="sec-annos">
      <h2><span class="n">04</span> 标注清单（${state.annotations.length} 条）</h2>
      ${state.annotations.length
        ? `<div class="anno-grid">${state.annotations.map((a) => `<div class="anno-item" style="border-left-color:${catColors[a.cat] || "#2b6cb0"}"><div class="anno-top"><span style="color:${catColors[a.cat] || "#2b6cb0"}">${esc(catLabels[a.cat] || a.cat)}</span><span>p.${a.page}</span></div><div>${esc(a.text)}</div></div>`).join("")}</div>`
        : `<p style="color:var(--muted);font-size:13.8px">尚未写入标注。返回工作台点击「⚡ 演示自动批注」或正文中的 <code>+ 高亮</code>，重新打开分享页即可自动收录。</p>`}
    </section>

    ${extraMsgs.length ? `<section class="card" id="sec-qa">
      <h2><span class="n">05</span> 问答与推导记录</h2>
      ${extraMsgs.map((m) => `<div class="qa-item"><div class="qa-role">${m.role === "user" ? "Question" : "AI Reader"}</div><div class="prose">${m.role === "user" ? esc(m.content) : renderShareMarkdown(m.content)}</div></div>`).join("")}
    </section>` : ""}

    <footer>Generated by <a href="https://github.com/dongZheX/zotero-ai-reader" target="_blank" rel="noopener">AI Reader for Zotero</a> · Single-file standalone HTML (4 switchable themes)</footer>
  </main>
</div>
<script>
(function(){
  document.querySelectorAll('.theme-bar button').forEach(function(b){
    b.onclick=function(){
      document.documentElement.setAttribute('data-theme',b.dataset.t);
      document.querySelectorAll('.theme-bar button').forEach(function(x){x.classList.toggle('on',x===b);});
    };
  });
  var links=[].slice.call(document.querySelectorAll('.toc a[href^="#"]'));
  var map={}; links.forEach(function(a){map[a.getAttribute('href').slice(1)]=a;});
  if('IntersectionObserver' in window){
    var io=new IntersectionObserver(function(es){
      es.forEach(function(e){if(e.isIntersecting){links.forEach(function(l){l.classList.remove('active');});if(map[e.target.id])map[e.target.id].classList.add('active');}});
    },{rootMargin:'-15% 0px -70% 0px'});
    document.querySelectorAll('section.card[id]').forEach(function(s){io.observe(s);});
  }
})();
</script>
</body>
</html>`;
}

async function openShareModal() {
  currentShareTheme = state.theme || "journal";
  const fig1 = state.docKey === "ernie5" ? await getFig1DataUrl() : null;
  const render = () => {
    currentShareHtml = buildShareHtml(currentShareTheme, fig1);
    $("#share-iframe").srcdoc = currentShareHtml;
    $$("[data-share-theme]").forEach((b) => b.classList.toggle("active", b.dataset.shareTheme === currentShareTheme));
  };
  render();
  $$("[data-share-theme]").forEach((b) => b.onclick = () => { currentShareTheme = b.dataset.shareTheme; render(); });
  $("#share-download").onclick = () => {
    const blob = new Blob([currentShareHtml], { type: "text/html;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${(state.docTitle || "paper").toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 48)}-share.html`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  };
  $("#share-open-tab").onclick = () => {
    const blob = new Blob([currentShareHtml], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    window.open(url, "_blank", "noopener");
    setTimeout(() => URL.revokeObjectURL(url), 15000);
  };
  $("#modal-share").hidden = false;
}

/* =========================================================================
 * Annotations Modal
 * ========================================================================= */
function openAnnosModal() {
  const el = $("#annos-list");
  if (!state.annotations.length) {
    el.innerHTML = `<p style="color:var(--ink-3)">${t("暂无标注。划词点击「高亮」，或在 AI 对话中应用标注提案 / 运行通读批注 Agent。", "No annotations yet. Select text in the PDF or run the Auto-Annotate Agent.")}</p>`;
  } else {
    el.innerHTML = state.annotations.map((a) => `
      <div class="block-item" data-jump-anno="${a.id}">
        <div class="bh"><span>p.${a.page} · ${esc(a.cat)} (${esc(a.source)})</span><button type="button" data-del-anno="${a.id}" style="color:var(--crimson)">✕</button></div>
        <p>${esc(a.text)}</p>
      </div>`).join("");
    el.querySelectorAll("[data-jump-anno]").forEach((row) => {
      row.onclick = (e) => {
        if (e.target.dataset.delAnno) return;
        const a = state.annotations.find((x) => x.id === row.dataset.jumpAnno);
        if (a) { $("#modal-annos").hidden = true; scrollToPage(a.page, a.rects?.[0]?.y || 0); }
      };
    });
    el.querySelectorAll("[data-del-anno]").forEach((btn) => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const a = state.annotations.find((x) => x.id === btn.dataset.delAnno);
        state.annotations = state.annotations.filter((x) => x.id !== btn.dataset.delAnno);
        saveAnnotations();
        if (a) paintPageHighlights(a.page);
        openAnnosModal();
      };
    });
  }
  $("#modal-annos").hidden = false;
}

/* =========================================================================
 * Events & Wiring
 * ========================================================================= */
function runPdfSearch(term) {
  const q = term.trim().toLowerCase();
  state.searchHits = [];
  state.searchIdx = -1;
  if (!q) { $("#pdf-search-count").textContent = ""; return; }
  for (const b of state.blocks) {
    if (b.text.toLowerCase().includes(q)) state.searchHits.push(b);
  }
  if (!state.searchHits.length) { $("#pdf-search-count").textContent = "0"; return; }
  state.searchIdx = 0;
  $("#pdf-search-count").textContent = `1/${state.searchHits.length}`;
  jumpToBlock(state.searchHits[0].id);
}

function wireEvents() {
  // Themes & Language
  $$("[data-set-theme]").forEach((btn) => {
    btn.onclick = () => {
      state.theme = btn.dataset.setTheme;
      document.documentElement.setAttribute("data-theme", state.theme);
      $$("[data-set-theme]").forEach((b) => b.classList.toggle("active", b === btn));
    };
  });
  $("#lang-toggle").onclick = () => {
    state.lang = state.lang === "zh" ? "en" : "zh";
    document.documentElement.setAttribute("data-lang", state.lang);
    document.documentElement.setAttribute("lang", state.lang === "zh" ? "zh-CN" : "en");
    $("#lang-toggle").textContent = state.lang === "zh" ? "EN" : "中文";
    updateSendBtn();
    renderSkills();
    if (!state.messages.length) renderWorkspace();
  };

  // Sources
  $("#btn-sample-ernie").onclick = () => bootErnieInstant();
  $("#file-input").onchange = async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const buf = new Uint8Array(await f.arrayBuffer());
    await openPdfBytes(buf, f.name, `local_${f.name}_${f.size}`);
  };
  $("#arxiv-form").onsubmit = (e) => {
    e.preventDefault();
    const raw = $("#arxiv-input").value.trim();
    const id = raw.match(/(\d{4}\.\d{4,5})/)?.[1];
    if (!id) return;
    loadPdfFromUrl(`https://arxiv.org/pdf/${id}`, `arXiv:${id}`, `arxiv_${id}`, id);
  };

  // Drag-drop local PDF
  const pdfCol = $("#pdf-column");
  pdfCol.addEventListener("dragover", (e) => { e.preventDefault(); $("#drop-overlay").hidden = false; });
  pdfCol.addEventListener("dragleave", (e) => { if (!pdfCol.contains(e.relatedTarget)) $("#drop-overlay").hidden = true; });
  pdfCol.addEventListener("drop", async (e) => {
    e.preventDefault(); $("#drop-overlay").hidden = true;
    const f = [...(e.dataTransfer?.files || [])].find((x) => x.type === "application/pdf" || x.name.toLowerCase().endsWith(".pdf"));
    if (!f) return;
    await openPdfBytes(new Uint8Array(await f.arrayBuffer()), f.name, `local_${f.name}_${f.size}`);
  });

  // PDF Toolbar
  $("#pg-prev").onclick = () => scrollToPage((Number($("#pg-input").value) || 1) - 1);
  $("#pg-next").onclick = () => scrollToPage((Number($("#pg-input").value) || 1) + 1);
  $("#pg-input").onchange = () => scrollToPage(Number($("#pg-input").value) || 1);
  $("#zoom-in").onclick = () => rezoom(state.scale + 0.15);
  $("#zoom-out").onclick = () => rezoom(state.scale - 0.15);
  $("#zoom-fit").onclick = async () => {
    if (!state.pdfDoc) return;
    const p1 = await state.pdfDoc.getPage(1);
    const v1 = p1.getViewport({ scale: 1 });
    rezoom(($("#pdf-scroll").clientWidth - 40) / v1.width);
  };
  $("#pdf-search-form").onsubmit = (e) => { e.preventDefault(); runPdfSearch($("#pdf-search-input").value); };
  $("#search-next").onclick = () => {
    if (!state.searchHits.length) return;
    state.searchIdx = (state.searchIdx + 1) % state.searchHits.length;
    $("#pdf-search-count").textContent = `${state.searchIdx + 1}/${state.searchHits.length}`;
    jumpToBlock(state.searchHits[state.searchIdx].id);
  };
  $("#btn-crop").onclick = () => setCropMode(!state.cropMode);
  $("#btn-annos").onclick = openAnnosModal;

  // PDF Text Selection Popup
  document.addEventListener("mouseup", () => {
    setTimeout(() => {
      const sel = window.getSelection();
      const txt = (sel?.toString() || "").trim();
      const pop = $("#sel-popup");
      if (!txt || txt.length < 3 || !sel.rangeCount) { pop.hidden = true; return; }
      const range = sel.getRangeAt(0);
      const wrap = range.startContainer.parentElement?.closest?.(".pdf-page-wrap");
      if (!wrap) { pop.hidden = true; return; }
      const rect = range.getBoundingClientRect();
      const pRect = wrap.getBoundingClientRect();
      state.selText = txt;
      state.selInfo = {
        page: Number(wrap.dataset.page),
        rects: [{ x: Math.max(0, (rect.left - pRect.left) / pRect.width), y: Math.max(0, (rect.top - pRect.top) / pRect.height), w: Math.min(1, rect.width / pRect.width), h: Math.min(1, rect.height / pRect.height) }],
      };
      pop.style.left = `${Math.max(8, Math.min(window.innerWidth - 260, rect.left))}px`;
      pop.style.top = `${Math.max(54, rect.top - 38)}px`;
      pop.hidden = false;
    }, 20);
  });
  $("#sel-popup").querySelectorAll("[data-sel]").forEach((btn) => {
    btn.onclick = () => {
      const act = btn.dataset.sel;
      const txt = state.selText;
      const info = state.selInfo;
      $("#sel-popup").hidden = true;
      window.getSelection()?.removeAllRanges();
      if (!txt || !info) return;
      if (act === "highlight") {
        state.annotations.push({ id: `u_${Date.now()}`, page: info.page, rects: info.rects, cat: "user", text: txt.slice(0, 240), source: "user", ts: Date.now() });
        saveAnnotations();
        paintPageHighlights(info.page);
      } else if (act === "quote") {
        state.attachments.push({ type: "quote", page: info.page, text: txt.slice(0, 500) });
        renderAttachments();
        $("#chat-input").focus();
      } else if (act === "summary") {
        sendMessage(t("总结全文", "Summarize"));
      }
    };
  });

  // Split Pane Resizer
  const splitter = $("#splitter");
  splitter.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    splitter.classList.add("dragging");
    const onMove = (ev) => {
      const w = Math.max(320, Math.min(680, window.innerWidth - ev.clientX));
      $("#ai-column").style.width = `${w}px`;
    };
    const onUp = () => {
      splitter.classList.remove("dragging");
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  });

  // AI Sidebar Actions
  $("#btn-run-agent").onclick = () => {
    if (state.docKey === "ernie5") return runDemoAgent();
    showBlockBrowser();
  };
  $("#btn-browse-blocks").onclick = showBlockBrowser;
  $("#btn-export-share").onclick = openShareModal;
  $("#btn-clear-chat").onclick = () => { state.messages = []; renderWorkspace(true); };
  $("#skill-select").onchange = (e) => { state.skill = e.target.value; renderSkills(); };

  $("#btn-send").onclick = () => sendMessage();
  $("#chat-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendMessage(); }
  });

  // Modals
  $("#btn-video").onclick = () => { $("#modal-video").hidden = false; };
  $$("[data-close]").forEach((b) => b.onclick = () => {
    const id = b.dataset.close;
    $("#" + id).hidden = true;
    if (id === "modal-video") $("#demo-video").pause();
  });
  $$(".modal-backdrop").forEach((m) => {
    m.onclick = (e) => {
      if (e.target === m) { m.hidden = true; if (m.id === "modal-video") $("#demo-video").pause(); }
    };
  });
  $("#annos-undo-ai").onclick = () => {
    const pages = new Set(state.annotations.filter((a) => a.source === "ai").map((a) => a.page));
    state.annotations = state.annotations.filter((a) => a.source !== "ai");
    saveAnnotations();
    for (const p of pages) paintPageHighlights(p);
    openAnnosModal();
  };
  $("#annos-export-json").onclick = () => {
    const blob = new Blob([JSON.stringify({ title: state.docTitle, annotations: state.annotations }, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "annotations.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  };
}

// Boot instantly from pre-baked ERNIE 5.0 index + p1 WebP poster!
wireEvents();
bootErnieInstant();
