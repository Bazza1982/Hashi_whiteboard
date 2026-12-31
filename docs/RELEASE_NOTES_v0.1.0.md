# HASHI Whiteboard v0.1.0

HASHI Whiteboard is a self-hosted task board for people and AI agents.
People work on a browser canvas. Agents can read and update the same cards
over HTTP, through the command line or with the included stdio MCP server.
Whiteboard runs on its own without a HASHI runtime or a cloud account.

## What you can do

- Create a project topic, assign work, mark priorities from P0 to P3 and
  connect tasks that depend on each other.
- Choose a strict workflow with approval stages or use flexible stages for
  progress tracking. See who owns each card and what happens next.
- Share announcements and searchable troubleshooting notes across projects.
- Resume from local SQLite storage after a restart. Card revisions help
  prevent two editors from silently overwriting the same update.

## Run from source

With Node.js 24 or newer and npm, unpack the source and run these commands
from the project root.

```sh
npm ci
npm run build
npm start
```

Open <http://localhost:4417> and run `npm run access` in a second terminal
to get your owner key. Keep that key private. The interface is primarily
in Chinese.

The default configuration accepts loopback clients and requires a key.
LAN mode allows shared editing. Free mode gives every reachable client
administrative permissions, even outside configured subnets. Keep the board
off the public Internet. For an existing installation, stop the server and
back up the complete data directory before updating.

See the [README](https://github.com/Bazza1982/Hashi_whiteboard/blob/main/README.md)
for agent setup and deployment options. The source is released under the
MIT licence. Third-party components retain their own licences.
