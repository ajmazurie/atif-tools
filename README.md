# atif-tools

This repository contains tools to convert agent harness sessions into the [Agent Trajectory Interchange Format (ATIF)](https://docs.harborframework.com/agents/atif), then convert ATIF-formatted payloads to downstream formats. The supported version is [ATIF-v1.8](https://github.com/harbor-framework/harbor/blob/main/rfcs/0001-trajectory-format.md).

For now the supported producer is Cursor (`cursor-to-atif`) and the supported export targets are [JSON Canvas](https://jsoncanvas.org/) 1.0 (`atif-to-canvas`), pure Markdown (`atif-to-md`), and self-contained HTML (`atif-to-html`). JSON Canvas is a format used by [Obsidian](https://obsidian.md) and other knowledge management tools. The files follow the [JSON Canvas 1.0 specification](https://jsoncanvas.org/spec/1.0/).

The package is private. Run it from a checkout. It needs Node.js 24 or newer, because it uses the built-in `node:sqlite` module. The repository pins pnpm 11.9.0.

## Setup

```sh
pnpm install
pnpm build
```

The build writes `dist/tools/cursor-to-atif/cursor-to-atif.js`, `dist/tools/atif-to-canvas/atif-to-canvas.js`, `dist/tools/atif-to-md/atif-to-md.js`, and `dist/tools/atif-to-html/atif-to-html.js`. Every command accepts `--help`.

To install standalone shell shims for all four commands into `~/.local/bin` (override with `prefix=/some/path`):

```sh
make install
```

```sh
pnpm test
pnpm typecheck
pnpm format:check
```

## Read Cursor sessions

`cursor-to-atif` opens Cursor's `state.vscdb` read-only. Pass `--db` to use another file. Otherwise it uses:

- macOS: `~/Library/Application Support/Cursor/User/globalStorage/state.vscdb`
- Windows: `%APPDATA%\Cursor\User\globalStorage\state.vscdb`
- Linux: `$XDG_CONFIG_HOME/Cursor/User/globalStorage/state.vscdb`, or `~/.config/Cursor/User/globalStorage/state.vscdb` when `XDG_CONFIG_HOME` is unset

A session argument is a UUID (universally unique identifier), or any string that contains one. The id is matched in lowercase.

```sh
node dist/tools/cursor-to-atif/cursor-to-atif.js list
node dist/tools/cursor-to-atif/cursor-to-atif.js tree 00000000-0000-0000-0000-000000000000
node dist/tools/cursor-to-atif/cursor-to-atif.js export 00000000-0000-0000-0000-000000000000 -o session.json
```

`list` prints a text table and stops at 25 rows. `tree` prints an indented outline. `--json` switches either command to JSON. Archived composers and subagents stay out of `list` unless you pass `--include-archived` or `--include-subagents`. `--workspace` keeps rows whose workspace path contains the given text. `--limit` changes the row cap. `0` is allowed.

`tree` and `export` include side-chats. `--include-subagents` adds every other subagent type. `--no-children` skips both.

`export` writes indented ATIF-v1.8 JSON to stdout, or to the file given by `-o`. `--compact` writes one line. Tools and thinking are included unless you pass `--no-tools` or `--no-thinking`. The document is checked against ATIF-v1.8 before it is written, unless you pass `--no-validate`.

The root `session_id` is the composer you named. Each embedded subagent keeps that same session id, uses its own composer id as `trajectory_id`, and records its parent in `extra.atif_tools.parent_trajectory_id`. Cursor-specific fields live under `extra.cursor`. The agent name is `cursor`. The agent version comes from a local Cursor install at one of these paths, and is `unknown` when none of them has a version:

- `/Applications/Cursor.app/Contents/Resources/app/package.json`
- `/usr/share/cursor/resources/app/package.json`
- `/opt/cursor/resources/app/package.json`

Cursor system blocks are removed from user text. A leading chat selection fence becomes `extra.atif_tools.selection` on that user step. Embedded `<cursor-content kind="visualization" src="...">` tags stay verbatim in agent messages and have their `src` paths listed in `extra.atif_tools.visualizations`.

## Shared ATIF extensions

Any ATIF-v1.8 producer may populate producer-neutral metadata under `extra.atif_tools` while keeping harness-specific fields under its own `extra.<harness>` key:

- Trajectory `extra.atif_tools`: `title`, `workspace`, `deeplink`, and `parent_trajectory_id`.
- Step `extra.atif_tools`: `selection`, `preceded_by_tool`, and `visualizations`.

All fields are optional. Documents without `extra.atif_tools` remain valid ATIF-v1.8 inputs.

## Render a canvas

`atif-to-canvas` reads one ATIF-v1.8 document, including a document that Cursor did not produce, and writes JSON Canvas 1.0. A document that fails validation is rejected. Omit the path, or pass `-`, to read stdin. The default destination is stdout. `-o` creates missing parent directories.

```sh
node dist/tools/atif-to-canvas/atif-to-canvas.js session.json -o session.canvas
node dist/tools/cursor-to-atif/cursor-to-atif.js export 00000000-0000-0000-0000-000000000000 \
  | node dist/tools/atif-to-canvas/atif-to-canvas.js - --timezone UTC -o session.canvas
```

The canvas command omits tool text and thinking unless you pass `--include-tools` or `--include-thinking`. An export includes both unless you disabled them, so a pipe drops that text unless the canvas command asks for it again. Subagents that have no renderable steps and no remaining children are omitted.

Cards run left to right. Each deeper card moves down one row. Each edge connects the top side of a card to the top side of its parent. A node is 740 by 480 pixels, with a 120 pixel gap and a 260 pixel step between rows. `--width`, `--height`, and `--depth-step` must be positive integers. `--gap` may be zero.

The default color is `#cccccc`. `--color` also accepts a preset from `1` to `6`, or `none` to omit the color.

User turns use a center note callout. `--user-style` accepts `callout`, `heading`, or `blockquote`. A timestamp uses the host timezone unless you pass `--timezone` with a name such as `America/Denver`.

A user turn after the first that carries `extra.atif_tools.selection` starts a branch card. `--no-branches` keeps that turn on the session card. A subagent attaches to its parent's main card when that card contains the subagent's first user selection. Otherwise it attaches to the last branch card of that parent that contains the selection, or to the main card when none does. The comparison uses the first 120 characters of the selection after whitespace is collapsed and case is folded.

A session title becomes a Markdown link to `extra.atif_tools.deeplink` when deeplinks are on, escaping `[` and `]` in the label and falling back to `Session <first-8-chars>` when an untitled session carries a deeplink. Otherwise the title is bold. `--no-deeplinks` leaves every title bold.

`--inspect` emits a JSON summary of the card tree, per-card `stepIds`, and structural warnings (`consecutive_agent_steps` and `embedded_visualization`) instead of writing a canvas.

`--compact` writes the output as one line.

## Render Markdown

`atif-to-md` reads one validated ATIF-v1.8 document from a file or stdin and writes a single tool-agnostic pure Markdown document to stdout or `-o`. It emits no raw HTML tags, no YAML frontmatter, no viewer-specific callout syntax, and no internal anchor links.

```sh
node dist/tools/atif-to-md/atif-to-md.js session.json -o session.md
node dist/tools/cursor-to-atif/cursor-to-atif.js export 00000000-0000-0000-0000-000000000000 \
  | node dist/tools/atif-to-md/atif-to-md.js - --timezone UTC -o session.md
```

Headings mirror the conversation tree (root session at level 1, branches and subagents nested up to level 6) and are separated by `---` horizontal rules. Root metadata (agent, model, workspace, and final metrics) renders as a bullet list under the top heading. User and system turns render as standard blockquotes. Embedded Cursor visualization tags outside code blocks become standard Markdown links, and relative media paths are rebased from the input file directory to the output file directory (or the current working directory for stdin/stdout). Tool calls and thinking are omitted unless you pass `--include-tools` or `--include-thinking`; when included, tool arguments and text observations are fenced with dynamically sized backtick runs. Selection branching, subagent attachment, `--timezone`, `--no-branches`, and `--no-deeplinks` match `atif-to-canvas`.

## Render HTML

`atif-to-html` reads one validated ATIF-v1.8 document from a file or stdin and writes a single HTML5 file with inline CSS and minimal inline JavaScript. Documents without Mermaid code fences load no external stylesheets, scripts, or frameworks; when a document contains a `mermaid` fenced block, it includes a deferred Mermaid script from jsDelivr that renders diagrams in the browser and falls back to the raw code block when offline. Referenced local images, audio, and visualizations remain external links, rebased from the input file directory to the output file directory (or the current working directory for stdin/stdout).

```sh
node dist/tools/atif-to-html/atif-to-html.js session.json -o session.html
node dist/tools/cursor-to-atif/cursor-to-atif.js export 00000000-0000-0000-0000-000000000000 \
  | node dist/tools/atif-to-html/atif-to-html.js - --timezone UTC -o session.html
```

Branched or multi-subagent sessions include a sticky navigation tree sidebar; single-node sessions omit it. Quoted snippets in parent steps receive inline pill links to their child sections, and child headers carry matching pill links back to the quoted parent location. Code blocks wrap long lines and include copy buttons, a search bar filters visible steps, and thinking and tool calls use native `<details>` elements (expanded automatically when printing) when `--include-thinking` or `--include-tools` is set. `--timezone`, `--no-branches`, and `--no-deeplinks` match `atif-to-canvas`.

## Exit codes

| Code | Meaning                                               |
| ---- | ----------------------------------------------------- |
| 0    | The command finished.                                 |
| 1    | The arguments or the input could not be used.         |
| 2    | The database is missing or unreadable.                |
| 3    | The session is missing, or it has no steps to export. |
| 4    | The ATIF document or the canvas failed validation.    |

Messages go to stderr.
