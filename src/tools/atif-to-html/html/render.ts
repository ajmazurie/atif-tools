import type { ContentPart, ObservationResult, Step, ToolCall, Trajectory } from "../../../commons/atif/types.js";
import {
  formatMetricsSummary,
  formatSessionLabel,
  formatTurnTimestamp,
  rebaseMediaPath,
  trimOuterBlankLines,
  type DocumentOptions,
} from "../../../commons/trajectory/format.js";
import {
  atifToolsBag,
  buildTrajectoryTree,
  preorder,
  stepSelection,
  type TrajectoryNode,
} from "../../../commons/trajectory/tree.js";
import { escapeHtml, markdownToHtml, sanitizeUrl } from "./markdown.js";
import { linkChildQuotesInSteps, type ChildQuoteRef, type StepHtmlEntry } from "./refs.js";

const STYLES = `:root {
  --bg: #ffffff;
  --surface: #f6f8fa;
  --border: #d8dee4;
  --text: #1f2328;
  --muted: #59636e;
  --accent: #0969da;
  --user-bg: #eef5ff;
  --user-border: #b6d4fe;
  --sys-bg: #f6f8fa;
  --quote-border: #8c959f;
  --code-bg: #f3f4f6;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0d1117;
    --surface: #161b22;
    --border: #30363d;
    --text: #e6edf3;
    --muted: #8b949e;
    --accent: #58a6ff;
    --user-bg: #122138;
    --user-border: #264873;
    --sys-bg: #161b22;
    --quote-border: #6e7681;
    --code-bg: #161b22;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font: 15px/1.6 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
}
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
code { background: var(--code-bg); padding: 0.1em 0.35em; border-radius: 4px; font-size: 0.9em; }
pre {
  position: relative;
  background: var(--code-bg);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 0.85rem 1rem;
  overflow-x: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 0.86rem;
  line-height: 1.5;
}
pre code { background: none; padding: 0; font-size: inherit; }
.copy-btn {
  position: absolute;
  top: 0.4rem;
  right: 0.4rem;
  font: 12px/1 system-ui, sans-serif;
  padding: 0.28rem 0.5rem;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--bg);
  color: var(--muted);
  cursor: pointer;
}
.copy-btn:hover { color: var(--text); }
.page { max-width: 1180px; margin: 0 auto; padding: 1.5rem 1.25rem 3rem; }
.session-header { border-bottom: 1px solid var(--border); padding-bottom: 1rem; margin-bottom: 1.5rem; }
.session-header h1 { margin: 0 0 0.6rem; font-size: 1.6rem; line-height: 1.25; }
.meta-list { display: flex; flex-wrap: wrap; gap: 0.45rem; list-style: none; padding: 0; margin: 0 0 0.85rem; }
.meta-list li {
  font-size: 0.82rem;
  color: var(--muted);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 0.15rem 0.65rem;
}
.toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 0.6rem; }
.toolbar input[type="search"] {
  flex: 1 1 220px;
  max-width: 380px;
  padding: 0.4rem 0.65rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  color: var(--text);
  font: inherit;
  font-size: 0.9rem;
}
.toolbar button {
  padding: 0.4rem 0.75rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-size: 0.85rem;
  cursor: pointer;
}
.filter-count { font-size: 0.82rem; color: var(--muted); }
.layout { display: block; }
.layout.has-nav { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1.5rem; align-items: start; }
@media (min-width: 960px) {
  .layout.has-nav { grid-template-columns: 260px minmax(0, 1fr); }
  .tree-nav { position: sticky; top: 1rem; max-height: calc(100vh - 2rem); overflow-y: auto; }
}
.tree-nav {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 0.75rem 0.85rem;
  font-size: 0.86rem;
}
.tree-nav h2 { margin: 0 0 0.5rem; font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
.tree-nav ul { list-style: none; padding: 0; margin: 0; }
.tree-nav li { margin: 0.25rem 0; padding-left: calc(var(--depth, 0) * 0.85rem); }
.tree-nav .nav-meta { color: var(--muted); font-size: 0.78rem; margin-left: 0.35rem; }
.transcript { min-width: 0; }
.node { margin-bottom: 2rem; }
.node + .node { border-top: 1px solid var(--border); padding-top: 1.5rem; }
.node-header { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 0.5rem; margin-bottom: 0.75rem; }
.node-header h2 { margin: 0; font-size: 1.2rem; }
blockquote, .selection-quote {
  margin: 0.75rem 0;
  padding: 0.45rem 0.9rem;
  border-left: 3px solid var(--quote-border);
  background: var(--surface);
  border-radius: 0 6px 6px 0;
}
.step {
  margin: 0.9rem 0;
  padding: 0.9rem 1rem;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
}
.step.is-hidden { display: none; }
.step-user { background: var(--user-bg); border-color: var(--user-border); }
.step-system { background: var(--sys-bg); }
.step-header {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.5rem;
  margin-bottom: 0.5rem;
  font-size: 0.82rem;
  color: var(--muted);
}
.step-role { font-weight: 600; color: var(--text); }
.step-body > :first-child { margin-top: 0; }
.step-body > :last-child { margin-bottom: 0; }
.step-body table { border-collapse: collapse; width: 100%; margin: 0.75rem 0; font-size: 0.9rem; }
.step-body th, .step-body td { border: 1px solid var(--border); padding: 0.35rem 0.55rem; text-align: left; }
.step-body th { background: var(--surface); }
.step-body img { max-width: 100%; height: auto; border-radius: 6px; }
.step-body figure { margin: 0.75rem 0; }
details.thinking, details.tool-call {
  margin: 0.65rem 0;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface);
  padding: 0.45rem 0.75rem;
}
details summary { cursor: pointer; font-weight: 600; font-size: 0.88rem; }
.details-body { margin-top: 0.6rem; }
.viz-link {
  display: inline-block;
  padding: 0.1rem 0.45rem;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--surface);
  font-size: 0.88rem;
}
a.child-ref-link, a.parent-ref-link {
  display: inline-block;
  padding: 0.05em 0.5em;
  font-size: 0.78em;
  line-height: 1.45;
  vertical-align: baseline;
  color: var(--accent);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 999px;
  white-space: nowrap;
}
a.child-ref-link { margin-left: 0.35em; }
a.child-ref-link::before { content: "\\2197\\00a0"; }
a.parent-ref-link::before { content: "\\2196\\00a0"; }
a.child-ref-link:hover, a.parent-ref-link:hover { border-color: var(--accent); text-decoration: none; }
.mermaid-diagram {
  margin: 0.9rem 0;
  padding: 0.75rem;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 6px;
  overflow-x: auto;
  text-align: center;
}
.mermaid-diagram svg { max-width: 100%; height: auto; }
@media print {
  .toolbar, .tree-nav, .copy-btn { display: none !important; }
  .layout.has-nav { display: block; }
  .step { break-inside: avoid; }
  details > * { display: block; }
}`;

const SCRIPT = `(() => {
  const filter = document.getElementById("turn-filter");
  const count = document.getElementById("filter-count");
  const steps = Array.from(document.querySelectorAll(".step"));
  if (filter) {
    filter.addEventListener("input", () => {
      const q = filter.value.trim().toLowerCase();
      let shown = 0;
      for (const step of steps) {
        const match = !q || (step.textContent || "").toLowerCase().includes(q);
        step.classList.toggle("is-hidden", !match);
        if (match) shown += 1;
      }
      if (count) count.textContent = q ? shown + " / " + steps.length + " steps" : "";
    });
  }
  const toggle = document.getElementById("toggle-details");
  const details = Array.from(document.querySelectorAll("details.thinking, details.tool-call"));
  if (toggle && details.length > 0) {
    let expanded = false;
    toggle.addEventListener("click", () => {
      expanded = !expanded;
      for (const item of details) item.open = expanded;
      toggle.textContent = expanded ? "Collapse all" : "Expand all";
    });
  }
  if (details.length > 0) {
    let closedBeforePrint = [];
    window.addEventListener("beforeprint", () => {
      closedBeforePrint = details.filter((item) => !item.open);
      for (const item of closedBeforePrint) item.open = true;
    });
    window.addEventListener("afterprint", () => {
      for (const item of closedBeforePrint) item.open = false;
      closedBeforePrint = [];
    });
  }
  if (navigator.clipboard) {
    for (const pre of document.querySelectorAll("pre")) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "copy-btn";
      btn.textContent = "Copy";
      btn.addEventListener("click", () => {
        const code = pre.querySelector("code");
        const text = code ? code.textContent || "" : pre.textContent || "";
        navigator.clipboard.writeText(text).then(() => {
          btn.textContent = "Copied";
          setTimeout(() => { btn.textContent = "Copy"; }, 1500);
        }).catch(() => {});
      });
      pre.appendChild(btn);
    }
  }
})();`;

const MERMAID_CDN_URL = "https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js";

const MERMAID_SCRIPT = `window.addEventListener("DOMContentLoaded", async () => {
  if (!window.mermaid) return;
  const blocks = Array.from(document.querySelectorAll("pre > code.language-mermaid"));
  if (blocks.length === 0) return;
  const dark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  window.mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    theme: dark ? "dark" : "default",
  });
  for (let i = 0; i < blocks.length; i += 1) {
    const code = blocks[i];
    const pre = code.parentElement;
    if (!pre) continue;
    const id = "mermaid-" + i;
    try {
      const rendered = await window.mermaid.render(id, code.textContent || "");
      const box = document.createElement("div");
      box.className = "mermaid-diagram";
      box.innerHTML = rendered.svg;
      if (rendered.bindFunctions) rendered.bindFunctions(box);
      pre.replaceWith(box);
    } catch {
      const leftover = document.getElementById("d" + id);
      if (leftover) leftover.remove();
    }
  }
});`;

/**
 * Render a validated ATIF-v1.8 trajectory as a single HTML5 document with inline CSS and JS.
 * Documents containing `mermaid` code fences also include a deferred jsDelivr Mermaid loader
 * that falls back to the raw `<pre><code>` block when offline or on syntax errors.
 */
export function trajectoryToHtml(trajectory: Trajectory, options: DocumentOptions): string {
  const root = buildTrajectoryTree(trajectory, options);
  const nodes = preorder(root);
  const rootHeading = resolveSessionHeading(root, true, options.deeplinks);
  const hasNav = nodes.length > 1;
  const renderedState = { hasDetails: false, matchedChildIds: new Set<string>() };
  const sectionsHtml = nodes
    .map((node, index) => renderNodeSection(node, index === 0, options, renderedState))
    .join("\n");
  const hasMermaid = sectionsHtml.includes('<code class="language-mermaid">');
  const metadataHtml = renderMetadataList(trajectory);
  const navHtml = hasNav ? renderSidebar(nodes, options) : "";
  const toggleHtml = renderedState.hasDetails ? `<button id="toggle-details" type="button">Expand all</button>` : "";
  const mermaidTag = hasMermaid ? `<script defer src="${MERMAID_CDN_URL}"></script>` : "";
  const inlineScript = hasMermaid ? `${SCRIPT}\n${MERMAID_SCRIPT}` : SCRIPT;

  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(rootHeading.label)}</title>`,
    `<style>\n${STYLES}\n</style>`,
    "</head>",
    "<body>",
    '<div class="page">',
    '<header class="session-header">',
    `<h1>${renderHeadingLink(rootHeading)}</h1>`,
    metadataHtml,
    '<div class="toolbar">',
    '<input id="turn-filter" type="search" placeholder="Filter steps..." aria-label="Filter steps">',
    toggleHtml,
    '<span id="filter-count" class="filter-count" aria-live="polite"></span>',
    "</div>",
    "</header>",
    `<div class="layout${hasNav ? " has-nav" : ""}">`,
    navHtml,
    `<main class="transcript">\n${sectionsHtml}\n</main>`,
    "</div>",
    "</div>",
    mermaidTag,
    `<script>\n${inlineScript}\n</script>`,
    "</body>",
    "</html>",
    "",
  ]
    .filter((line, idx, arr) => line !== "" || idx === arr.length - 1)
    .join("\n");
}

function renderMetadataList(trajectory: Trajectory): string {
  const items: string[] = [];
  items.push(`<li>Agent: ${escapeHtml(`${trajectory.agent.name} ${trajectory.agent.version}`)}</li>`);
  if (trajectory.agent.model_name) items.push(`<li>Model: ${escapeHtml(trajectory.agent.model_name)}</li>`);
  const workspace = atifToolsBag(trajectory.extra)?.["workspace"];
  if (typeof workspace === "string" && workspace.length > 0) {
    items.push(`<li>Workspace: <code>${escapeHtml(workspace)}</code></li>`);
  }
  const metrics = formatMetricsSummary(trajectory.final_metrics);
  if (metrics) items.push(`<li>Metrics: ${escapeHtml(metrics)}</li>`);
  return `<ul class="meta-list">${items.join("")}</ul>`;
}

function renderSidebar(nodes: TrajectoryNode[], options: DocumentOptions): string {
  const items = nodes.map((node, index) => {
    const label = nodeDisplayLabel(node, index === 0, options);
    const turns = node.steps.filter((step) => step.source === "user").length;
    const turnText = turns === 1 ? "1 turn" : `${turns} turns`;
    return `<li style="--depth:${node.depth}"><a href="#node-${node.id}">${escapeHtml(label)}</a><span class="nav-meta">${turnText}</span></li>`;
  });
  return `<nav class="tree-nav" aria-label="Session tree"><h2>Navigation</h2><ul>${items.join("")}</ul></nav>`;
}

function renderNodeSection(
  node: TrajectoryNode,
  isRoot: boolean,
  options: DocumentOptions,
  state: { hasDetails: boolean; matchedChildIds: Set<string> },
): string {
  const parts: string[] = [];
  if (!isRoot) {
    const heading =
      node.kind === "branch"
        ? { label: nodeDisplayLabel(node, false, options) }
        : resolveSessionHeading(node, false, options.deeplinks);
    const parentTarget = state.matchedChildIds.has(node.id)
      ? `#ref-${node.id}`
      : node.parent
        ? `#node-${node.parent.id}`
        : "";
    const parentLabel = node.parent ? nodeDisplayLabel(node.parent, node.parent.depth === 0, options) : "";
    const parentLink = parentTarget
      ? `<a class="parent-ref-link" href="${parentTarget}">${escapeHtml(parentLabel)}</a>`
      : "";
    parts.push(`<div class="node-header"><h2>${renderHeadingLink(heading)}</h2>${parentLink}</div>`);
  }
  if (node.quote) {
    parts.push(`<blockquote class="selection-quote">${markdownToHtml(node.quote, mdOptions(options))}</blockquote>`);
  }

  const rawStepHtmlEntries: StepHtmlEntry[] = node.steps.map((step) => ({
    stepId: step.step_id,
    ...(step.timestamp ? { timestamp: step.timestamp } : {}),
    html: renderMessageContent(step.message, options),
  }));
  const childRefs: ChildQuoteRef[] = node.children
    .filter(
      (child): child is TrajectoryNode & { quote: string } => typeof child.quote === "string" && child.quote.length > 0,
    )
    .map((child) => ({
      childId: child.id,
      label: nodeDisplayLabel(child, false, options),
      quote: child.quote,
      firstTimestamp: child.firstTimestamp,
    }));
  const { htmlByStepId, matchedChildIds } = linkChildQuotesInSteps(rawStepHtmlEntries, childRefs);
  for (const id of matchedChildIds) state.matchedChildIds.add(id);

  for (const step of node.steps) {
    const rendered = renderStepArticle(step, node, options, state, htmlByStepId.get(step.step_id) ?? "");
    if (rendered) parts.push(rendered);
  }
  return `<section id="node-${node.id}" class="node node-${node.kind}" data-depth="${node.depth}">\n${parts.join("\n")}\n</section>`;
}

function renderStepArticle(
  step: Step,
  node: TrajectoryNode,
  options: DocumentOptions,
  state: { hasDetails: boolean; matchedChildIds: Set<string> },
  messageHtml: string,
): string | undefined {
  const roleLabel = step.source === "user" ? "User" : step.source === "system" ? "System" : "Agent";
  const bodyParts: string[] = [];

  if (step.source === "user") {
    const selection = stepSelection(step);
    if (selection && step.step_id !== node.quoteStepId) {
      bodyParts.push(
        `<blockquote class="selection-quote">${markdownToHtml(selection, mdOptions(options))}</blockquote>`,
      );
    }
  }

  if (step.source === "agent" && options.includeThinking && step.reasoning_content?.trim()) {
    state.hasDetails = true;
    bodyParts.push(
      `<details class="thinking"><summary>Thinking</summary><div class="details-body">${markdownToHtml(step.reasoning_content.trim(), mdOptions(options))}</div></details>`,
    );
  }

  if (messageHtml) bodyParts.push(messageHtml);

  if (step.source === "agent" && options.includeTools) {
    const toolsHtml = renderToolsAndObservations(step.tool_calls ?? [], step.observation?.results ?? [], options);
    if (toolsHtml) {
      state.hasDetails = true;
      bodyParts.push(toolsHtml);
    }
  }

  if (step.source !== "user" && bodyParts.length === 0) return undefined;

  const metaBits: string[] = [`<span class="step-role">${roleLabel}</span>`];
  const stamp = formatTurnTimestamp(step.timestamp, options.timeZone);
  if (stamp) metaBits.push(`<span>${escapeHtml(stamp)}</span>`);
  if (step.model_name) metaBits.push(`<span>${escapeHtml(step.model_name)}</span>`);
  const metrics = formatMetricsSummary(step.metrics);
  if (metrics) metaBits.push(`<span>${escapeHtml(metrics)}</span>`);

  return [
    `<article class="step step-${step.source}" data-step-id="${step.step_id}">`,
    `<div class="step-header">${metaBits.join(" · ")}</div>`,
    bodyParts.length > 0 ? `<div class="step-body">${bodyParts.join("\n")}</div>` : "",
    "</article>",
  ]
    .filter(Boolean)
    .join("\n");
}

function renderMessageContent(message: string | ContentPart[], options: DocumentOptions): string {
  const mdOpts = mdOptions(options);
  if (typeof message === "string") {
    const trimmed = message.trim();
    return trimmed ? markdownToHtml(trimmed, mdOpts) : "";
  }
  const chunks: string[] = [];
  let textBuffer = "";
  const flushText = (): void => {
    const trimmed = textBuffer.trim();
    if (trimmed) chunks.push(markdownToHtml(trimmed, mdOpts));
    textBuffer = "";
  };
  for (const part of message) {
    if (part.type === "text") {
      textBuffer += part.text;
      continue;
    }
    flushText();
    chunks.push(renderMediaPartHtml(part, options));
  }
  flushText();
  return chunks.join("\n");
}

function renderMediaPartHtml(part: Exclude<ContentPart, { type: "text" }>, options: DocumentOptions): string {
  const rebased = rebaseMediaPath(part.source.path, options.mediaBaseDir, options.outputBaseDir);
  const safe = sanitizeUrl(rebased);
  if (part.type === "image") {
    return safe
      ? `<figure><img src="${escapeHtml(safe)}" alt="image"></figure>`
      : `<p>${escapeHtml(`[image: ${part.source.path}]`)}</p>`;
  }
  return safe
    ? `<p><audio controls src="${escapeHtml(safe)}"></audio></p>`
    : `<p>${escapeHtml(`[audio: ${part.source.path}]`)}</p>`;
}

function renderToolsAndObservations(calls: ToolCall[], results: ObservationResult[], options: DocumentOptions): string {
  if (calls.length === 0 && results.length === 0) return "";
  const knownCallIds = new Set(calls.map((call) => call.tool_call_id));
  const byCallId = new Map<string, ObservationResult[]>();
  const detached: ObservationResult[] = [];

  for (const result of results) {
    if (result.source_call_id && knownCallIds.has(result.source_call_id)) {
      const list = byCallId.get(result.source_call_id) ?? [];
      list.push(result);
      byCallId.set(result.source_call_id, list);
    } else {
      detached.push(result);
    }
  }

  const blocks: string[] = [];
  for (const call of calls) {
    const argsHtml = `<pre><code class="language-json">${escapeHtml(JSON.stringify(call.arguments, null, 2))}</code></pre>`;
    const obsHtml = (byCallId.get(call.tool_call_id) ?? [])
      .map((obs) => renderObservationContent(obs.content, options))
      .filter(Boolean)
      .join("\n");
    blocks.push(
      `<details class="tool-call"><summary>Tool: <code>${escapeHtml(call.function_name)}</code></summary><div class="details-body">${argsHtml}${obsHtml}</div></details>`,
    );
  }

  for (const obs of detached) {
    const obsHtml = renderObservationContent(obs.content, options);
    if (obsHtml) {
      blocks.push(
        `<details class="tool-call"><summary>Observation</summary><div class="details-body">${obsHtml}</div></details>`,
      );
    }
  }

  return blocks.join("\n");
}

function renderObservationContent(
  content: string | ContentPart[] | null | undefined,
  options: DocumentOptions,
): string {
  if (content === undefined || content === null) return "";
  if (typeof content === "string") {
    if (!content.trim()) return "";
    return `<pre><code>${escapeHtml(trimOuterBlankLines(content))}</code></pre>`;
  }
  const chunks: string[] = [];
  let textBuffer = "";
  const flushText = (): void => {
    if (textBuffer.trim()) {
      chunks.push(`<pre><code>${escapeHtml(trimOuterBlankLines(textBuffer))}</code></pre>`);
    }
    textBuffer = "";
  };
  for (const part of content) {
    if (part.type === "text") {
      textBuffer += part.text;
      continue;
    }
    flushText();
    chunks.push(renderMediaPartHtml(part, options));
  }
  flushText();
  return chunks.join("\n");
}

function mdOptions(options: DocumentOptions): { rebasePath?: (rawPath: string) => string } {
  if (!options.mediaBaseDir || !options.outputBaseDir) return {};
  return {
    rebasePath: (rawPath) => rebaseMediaPath(rawPath, options.mediaBaseDir, options.outputBaseDir),
  };
}

function resolveSessionHeading(
  node: TrajectoryNode,
  isRoot: boolean,
  includeDeeplinks: boolean,
): { label: string; href?: string } {
  const sessionLabel = formatSessionLabel(node, includeDeeplinks);
  const label = sessionLabel?.label ?? (isRoot ? "Session" : "Subagent");
  const safeHref = sessionLabel?.href ? sanitizeUrl(sessionLabel.href) : undefined;
  return safeHref ? { label, href: safeHref } : { label };
}

function renderHeadingLink(heading: { label: string; href?: string }): string {
  if (!heading.href) return escapeHtml(heading.label);
  const rel = /^https?:/i.test(heading.href) ? ' rel="noopener noreferrer"' : "";
  return `<a href="${escapeHtml(heading.href)}"${rel}>${escapeHtml(heading.label)}</a>`;
}

function nodeDisplayLabel(node: TrajectoryNode, isRoot: boolean, options: DocumentOptions): string {
  if (node.kind === "branch") {
    const stamp = formatTurnTimestamp(node.firstTimestamp, options.timeZone);
    return stamp ? `Branch · ${stamp}` : "Branch";
  }
  return resolveSessionHeading(node, isRoot, false).label;
}
