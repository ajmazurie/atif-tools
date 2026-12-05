# atif-tools

This repository contains tools to convert Cursor agent sessions into the [Agent Trajectory Interchange Format (ATIF)](https://docs.harborframework.com/agents/atif), then convert ATIF-formatted payloads to other formats. The supported version is [ATIF-v1.8](https://github.com/harbor-framework/harbor/blob/main/rfcs/0001-trajectory-format.md).

For now the only export target is [JSON Canvas](https://jsoncanvas.org/) 1.0. JSON Canvas is a format used by [Obsidian](https://obsidian.md) and other knowledge management tools. The files follow the [JSON Canvas 1.0 specification](https://jsoncanvas.org/spec/1.0/).

The package is private. Run it from a checkout. It needs Node.js 24 or newer, because it uses the built-in `node:sqlite` module. The repository pins pnpm 11.9.0.

## Setup

```sh
pnpm install
pnpm build
```

The build writes `dist/tools/cursor-to-atif/cursor-to-atif.js` and `dist/tools/atif-to-canvas/atif-to-canvas.js`. Both commands accept `--help`.

```sh
pnpm test
pnpm typecheck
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

The root `session_id` is the composer you named. Each embedded subagent keeps that same session id, uses its own composer id as `trajectory_id`, and records its parent in `extra.cursor.parent_trajectory_id`. The agent name is `cursor`. The agent version comes from a local Cursor install at one of these paths, and is `unknown` when none of them has a version:

- `/Applications/Cursor.app/Contents/Resources/app/package.json`
- `/usr/share/cursor/resources/app/package.json`
- `/opt/cursor/resources/app/package.json`

Cursor system blocks are removed from user text. A leading chat selection fence becomes `extra.cursor.selection` on that user step.

## Render a canvas

`atif-to-canvas` reads one ATIF-v1.8 document, including a document that Cursor did not produce, and writes JSON Canvas 1.0. A document that fails validation is rejected. Omit the path, or pass `-`, to read stdin. The default destination is stdout. `-o` creates missing parent directories.

```sh
node dist/tools/atif-to-canvas/atif-to-canvas.js session.json -o session.canvas
node dist/tools/cursor-to-atif/cursor-to-atif.js export 00000000-0000-0000-0000-000000000000 \
  | node dist/tools/atif-to-canvas/atif-to-canvas.js - --timezone UTC -o session.canvas
```

The canvas command omits tool text and thinking unless you pass `--include-tools` or `--include-thinking`. An export includes both unless you disabled them, so a pipe drops that text unless the canvas command asks for it again.

Cards run left to right. Each deeper card moves down one row. Each edge connects the top side of a card to the top side of its parent. A node is 740 by 480 pixels, with a 120 pixel gap and a 260 pixel step between rows. `--width`, `--height`, and `--depth-step` must be positive integers. `--gap` may be zero.

The default color is `#cccccc`. `--color` also accepts a preset from `1` to `6`, or `none` to omit the color.

User turns use a center note callout. `--user-style` accepts `callout`, `heading`, or `blockquote`. A timestamp uses the host timezone unless you pass `--timezone` with a name such as `America/Denver`.

A user turn after the first that carries `extra.cursor.selection` starts a branch card. `--no-branches` keeps that turn on the session card. A subagent attaches to its parent's main card when that card contains the subagent's first user selection. Otherwise it attaches to the last branch card of that parent that contains the selection, or to the main card when none does. The comparison uses the first 120 characters of the selection after whitespace is collapsed and case is folded.

A session title becomes a Markdown link to `extra.cursor.deeplink` when deeplinks are on and the title contains neither `[` nor `]`. Otherwise the title is bold. `--no-deeplinks` leaves every title bold.

`--compact` writes the canvas as one line.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | The command finished. |
| 1 | The arguments or the input could not be used. |
| 2 | The database is missing or unreadable. |
| 3 | The session is missing, or it has no steps to export. |
| 4 | The ATIF document or the canvas failed validation. |

Messages go to stderr.
