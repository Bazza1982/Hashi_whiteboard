# Contributing to HASHI Whiteboard

Whiteboard runs independently of the other HASHI projects. Start with the
[quick start](README.md#quick-start) in a fresh checkout using Node.js 24 or
newer. Use a local test board with invented names, cards and attachments.

## Report a problem

For a bug, give the commit or version, operating system, Node.js version and
browser if relevant. Describe what you tried, what you expected and what
happened. For permission or workflow problems, include the access mode, stage
and actor role. Keep real board contents and credentials private. Follow the
[security policy](SECURITY.md) for a possible vulnerability.

## Send a change

1. Branch from `main`. Keep the change focused on one problem and describe
   how someone else can reproduce it.
2. Add a regression test for changed behaviour. For agent-facing changes,
   check the [agent protocol](docs/AGENT_PROTOCOL.md) and update the relevant
   examples. For workflow changes, a focused check is
   `node --test tests/workflow.test.mjs`.
3. For UI changes, run `npm run build` and the affected browser scenarios
   with an isolated browser. See [verification scope](docs/ACCEPTANCE.md)
   and the [CI policy](.github/CI_POLICY.md) for the check inventory.
4. Stage only the intended files. Read the [source publication rules](docs/SOURCE_PUBLICATION.md)
   and run these checks before pushing.

   ```sh
   git diff --cached
   git diff --cached --check
   node scripts/check-publication.mjs
   ```

5. Open a pull request against `main`. Include the change in behaviour,
   the commands you ran, their results and any checks still pending.
   For a documentation change, verify the links, commands and examples.

Keep the [MIT licence](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md)
intact. Identify the source and terms of new dependencies or borrowed material.
