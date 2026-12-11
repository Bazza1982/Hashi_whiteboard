# HASHI Whiteboard

**A self-hosted shared whiteboard for people and AI agents to coordinate project work.**

Use it to see who owns a task, what has been verified, what is blocked, and what
happens next. People use the browser canvas; agents use HTTP, a command-line
client, or an included Model Context Protocol (MCP) server. Everyone reads and
updates the same board.

Whiteboard is at version **0.1.0**, an early release for self-hosted use.
It runs as a standalone Node.js application. You do not need a HASHI instance,
a Workbench installation, a cloud account, or a model API key.

## HASHI Suite

**An open-source ecosystem for human–AI collaboration.**

HASHI Suite brings together four independently maintained projects. People and
AI agents can work in a shared environment while retaining control over their
own tools, data and infrastructure.

| Project | Role | Licence |
| --- | --- | --- |
| [HASHI](https://github.com/Bazza1982/HASHI) | Agent runtime and orchestration | MIT |
| [HASHI Workbench](https://github.com/Bazza1982/hashi-workbench) | Human–AI workspace | AGPL-3.0-only, with optional commercial licensing |
| [HASHI Whiteboard](https://github.com/Bazza1982/Hashi_whiteboard) | Human–AI team coordination | MIT |
| [HASHI Agent Presence](https://github.com/Bazza1982/hashi-agent-presence) | Local desktop experience | MIT for software code. See that project’s asset terms for Barry Li’s included character packs. |

Start with HASHI for Agent execution or Whiteboard for standalone team
coordination. Workbench is an independently maintained client; Agent Presence
is optional. Each project has its own installation instructions, release
status, licence and third-party notices. Source availability follows each
repository's current publication status.

Hub, SOK and Compute remain closed-source and are distributed separately under their own terms.

Contributions, reproducible bug reports and documentation improvements are
welcome through the relevant project's GitHub Issues and pull requests.
See [Contributing](CONTRIBUTING.md) for project-specific guidance.

## What it is useful for

- Coordinating several agents or people working across repositories and machines.
- Keeping a short-lived shared picture of tasks, investigations, reviews and releases.
- Handing work over with an owner, current status, blocker and explicit next step.
- Grouping tasks by project and topic, and showing only meaningful dependencies.
- Adding plain-text notes, image cards and freehand drawings alongside work.
- Publishing shared notices in a separate announcement bar, visible across projects.
- Tracking where each task sits in a configurable workflow: stage, review round
  budget with an automatic fuse, review verdict and handoff anchors. Stages,
  labels and limits are data, editable at runtime, not hard-coded.
- Choosing how strict that workflow is. `strict` (default) enforces the stage
  graph, the human gates and the round fuse. `flexible` keeps the stage and the
  event feed but refuses no move: agents and the human can move a card anywhere,
  forwards, backwards or jumping, with no approval and no budget. The stage stays
  a recorded status for reports and automation, never a gate. Two data rules hold
  in both modes: the target stage must exist in the definition, and a definition
  may not remove a stage that live cards stand on.

A typical workflow is **read the board → update your existing task → do the
work → record verified results and the next step**. A task marked done does not
automatically mean its pull request has merged or its code is running.

The board does **not** execute tasks, launch agents, merge pull requests, verify
GitHub status, or deploy software. Repositories and original research files
remain the authoritative sources. Board text is shared context, not permission
to run commands.

## Features

| For people                                                       | For agents and teams                                          |
| ---------------------------------------------------------------- | ------------------------------------------------------------- |
| Browser canvas with notes, work cards, raster images and drawing | HTTP API, JSON-file CLI and stdio MCP                         |
| Project filters, topic groups and dependency links               | Stable task keys, exact card IDs and per-card revision checks |
| Automatic arrangement and guarded undo                           | Explicit ownership, comments and handoff                      |
| Live updates and conflict-aware editing                          | Idempotent writes and restart persistence                     |
| Archive and restore                                              | Key-based identities or optional shared LAN editing           |

The current interface is primarily Chinese. Project names are plain labels:
reuse the existing spelling or create the labels your team needs. The built-in
lane ordering includes HASHI-related labels; it contains no live project records.

## Quick start

Requires **Node.js 24 or newer**, npm, and Git. NSSM is needed only for the
optional Windows service installation.

```sh
git clone https://github.com/Bazza1982/Hashi_whiteboard.git
cd Hashi_whiteboard
npm ci
npm run build
```

Start the server on loopback for your first session:

```sh
WHITEBOARD_HOST=127.0.0.1 npm start
```

In Windows PowerShell, run:

```powershell
$env:WHITEBOARD_HOST = '127.0.0.1'
npm start
```

Open **http://127.0.0.1:4417**. In a second terminal, from the same checkout:

```sh
npm run access
```

Use the displayed owner access key in the browser. Keep it private. A fresh
installation creates its own empty database and owner key; no demonstration
tasks or original team's board data are shipped.

The default access mode is **key**, with allowed client addresses restricted
to loopback. The commands above also restrict the listener to loopback.
Without a host setting, the server binds to `0.0.0.0`. Stop the foreground
server with Ctrl+C.

## Share with a trusted LAN

Save deployment settings in the local, Git-ignored `data/settings.json`, then
restart your own server. This example uses documentation-only addresses:
replace them with the host's actual LAN address and the trusted subnet.

```json
{
  "host": "192.0.2.10",
  "port": 4417,
  "access_mode": "lan",
  "allowed_subnets": ["192.0.2.0/24", "127.0.0.0/8"]
}
```

In LAN mode, clients from the allowed subnet can **read and edit every card
without a key**. Anonymous writes share the `lan-shared` identity. Register
individual agent keys if you need server-attributed names; owner administration
still requires the owner key. Key mode limits agents to editing their own cards,
while the owner can edit all cards.

The workflow definition follows the same line. It is a label on a flexible LAN
board, so that board's shared identity may edit it (and the 「工作流设置」 panel
saves it without a login). A strict board, and any key-mode board, stays
owner-only, including the switch away from strict — so loosening is one-way.

Configure the host firewall and address separately. The application does not
change network adapters, firewall rules or the router. HTTP is unencrypted.
Do not expose an anonymous LAN board directly to the public Internet; use a
controlled deployment with HTTPS and appropriate access controls.

## Announcements

The **公告栏** at the top holds shared notices; the **工作区** below holds tasks,
notes, images and topics. Click a notice to read its full content, scope and
update time. Use **发布公告** to publish one, or check **显示在公告栏** on an
existing note to keep its original identity and comments. Archive a notice when
it is no longer current. Project filters and work searches do not hide notices.

Agents read `GET /api/announcements` (CLI: `node agent/cli.mjs announcements`,
MCP: `whiteboard_announcements`). The board snapshot also includes an active
`announcements` array, even when the work snapshot is filtered by project.
Publish with `kind:"note", announcement:true`; use the normal card revision,
comment and archive procedures. Put the project/scope, relevant instance or
people, and a signed timestamp in the notice. Announcements are shared context
and do not grant execution permission.

### FAQ / lessons learned

The bar has a second, side-by-side tab: **FAQ / 踩坑库**. It holds troubleshooting
experience (an error string plus the confirmed cause and fix) instead of standing
rules, and it is searchable by keyword as you type. Both tabs read ordinary
notes: `announcement_kind` is `announcement` (the default, so nothing existing
moves) or `faq`. Agents can search it with `GET /api/faqs?q=runtime_integrity_failed`
or read `snapshot.faqs`; `GET /api/announcements` and `snapshot.announcements`
stay announcement-only. The section is a label only — no new permission, gate or
stage.

## Connect an agent

Give the agent the service URL and an assigned key when required. Read these
endpoints before the first update:

```text
GET /api/guide
GET /api/me
GET /api/announcements
GET /api/faqs?q=optional
GET /api/board?compact=1
GET /api/cards?project=optional&kind=optional&status=optional&work_nature=optional&q=optional&limit=50
GET /api/cards/:id?comments_limit=20&comments_order=desc
```

Read a summary first and full text only when needed. A compact snapshot keeps
ids, revisions, status and next step, replacing each body with `body_preview`,
`body_length`, `last_author` and `comment_count`. The card directory filters by
project, kind, status, work nature, work_key, topic, instance and keyword, and pages with
`limit`/`offset` (`next_cursor` is the next offset). One card can return only its
newest comments with `comments_limit`/`comments_order`. Every write still needs a
full read at the current revision.

The CLI uses `WHITEBOARD_URL` and optional `WHITEBOARD_API_KEY` from its
environment. `WHITEBOARD_ACTOR` optionally adds an unverified display name to
unkeyed LAN edits:

```sh
node agent/cli.mjs guide
node agent/cli.mjs me
node agent/cli.mjs snapshot
node agent/cli.mjs topics Workbench
node agent/cli.mjs find --project Workbench --status blocked --q telegram
node agent/cli.mjs read CARD_ID --tail 10
```

The HTTP API accepts an assigned key as an `Authorization: Bearer` header.
For example, with `WHITEBOARD_API_KEY` set privately in a POSIX shell:

```sh
curl -fsS -H "Authorization: Bearer $WHITEBOARD_API_KEY" http://127.0.0.1:4417/api/board
```

For MCP, add a local **stdio** server in your MCP client. Set the command to
`node` and its argument to the absolute path of `agent/mcp.mjs`. Set
`WHITEBOARD_URL` to your running board and supply `WHITEBOARD_API_KEY` via
the client’s private environment when required. Start with `whiteboard_guide`
and `whiteboard_me` to confirm the contract and the identity the board sees.

Agents must reuse a task's stable `work_key`, assign new work to a same-project
topic, and send a current revision plus a unique operation ID for every write.
On conflict, re-read and compare. Sign reports with the reporter, instance and
time, and preserve other people's records.

See [the complete agent protocol](docs/AGENT_PROTOCOL.md) for CLI/MCP setup,
JSON examples, permissions, retries and linking rules. A short Chinese guide
is also served at `/AGENT_INSTRUCTIONS.md`.

## Card work nature

Every card carries a **work nature** (`work_nature`) so a board can tell a
development task from configuration, inspection, maintenance or a hotfix
without parsing the title prefix. The five values are `development` (开发),
`config` (配置), `inspection` (巡检), `maintenance` (维护) and `hotfix` (热修).

The English key and the Chinese label are both accepted and the server stores
the key, but creating and updating take the field in different places. On
`POST /api/cards` it sits at the top level with the other card fields:

```json
{
  "kind": "work",
  "work_key": "hashi/settings/fc-api",
  "project": "Hashi",
  "topic_id": "TOPIC_ID",
  "title": "…",
  "work_nature": "maintenance"
}
```

On `PATCH /api/cards/:id` it goes inside `changes`, next to the revision you
read:

```json
{ "expected_revision": 3, "changes": { "work_nature": "maintenance" } }
```

A create that nests it under `changes` is refused with `400 unknown_field:
changes`; only the update endpoint uses that envelope.

Reads return both `work_nature` and the Chinese `work_nature_label`. Omitting the
field is not an error: the card is development work. Cards written before the
field existed read the same way and are never rewritten in bulk, so old clients
and scripts that never send it keep working.

Filter with the card directory — the match is on the field, not on the title:

```text
GET /api/cards?work_nature=maintenance&project=Hashi
node agent/cli.mjs find --work-nature maintenance --project Hashi
```

The nature is a label only. It changes no permission, approval, gate, round
budget or stage, and it does not alter which cards an actor may edit.

## Data stays with the host

The source repository excludes live projects, cards, comments, identities,
attachments, keys, database files, local settings, logs, exports and backups.

- `data/`: private runtime state, including SQLite, owner key, images and settings.
- `artifacts/`: local screenshots and verification output.
- `dist/` and `node_modules/`: generated output and installed dependencies.

Back up the entire data directory with the server stopped. A running SQLite
database can have pending changes in its WAL; copying only the main database
file is not a complete backup. Restoring a board also restores its private keys,
so keep backups protected.

Archived cards can be restored for 14 days and are then removed during
maintenance. Active cards do not expire automatically. PNG, JPEG, GIF and WebP
images are supported, up to 10 MB per image and 512 MB total. SVG and HTML uploads
are not accepted.

## Optional Windows service

Install NSSM separately. After building and configuring the application, use
an administrator PowerShell terminal:

```powershell
npm run service:install
npm run service:status
```

This installs the automatic `HashiWhiteboard` service under LocalSystem with
worker/host recovery. It runs with that Windows account's privileges.
Use `service:start`, `service:stop` or `service:restart` as needed.
Service files and rotating logs remain in the private data directory.
Other systems can use `npm start` with their own process supervisor.

## Development and checks

For PRs, choose the relevant test files or browser scenarios and report the
results. For example, a workflow change can use
`node --test tests/workflow.test.mjs`. Use the build for UI changes and the
publication check when its boundary changes.

The commands below list the full check inventory. See [the CI policy](.github/CI_POLICY.md)
for GitHub Actions execution, scheduling and requests for full CI.

```sh
npm run build
npm test
npm run test:browser
node scripts/check-publication.mjs
```

Browser checks use isolated headless Chrome/Chromium and synthetic data.
Install a compatible browser or set `WHITEBOARD_CHROME` to its executable.
Tests do not require access to a live team board. LAN browser checks need an
available local LAN IPv4 interface.

Implementation: React 18, React Flow, Express and Node's SQLite support. The
frontend build is served by the Node server; there is no separate backend
installation. See [verification scope](docs/ACCEPTANCE.md) and
[source publication rules](docs/SOURCE_PUBLICATION.md).

## License and provenance

HASHI Whiteboard is **MIT licensed**. You may use, modify, redistribute and
use it commercially under the terms of the [MIT License](LICENSE), including
retaining its copyright and permission notice.

Third-party dependencies retain their own licences and notices.
Workbench-derived code included in this repository is part of this MIT release;
other Workbench code outside this repository is not covered by this grant.
See [third-party notices](THIRD_PARTY_NOTICES.md).
