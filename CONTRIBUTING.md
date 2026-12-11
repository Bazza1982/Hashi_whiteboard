# Contributing to HASHI Whiteboard

Whiteboard is a standalone shared task-coordination application for people
and AI agents. It does not execute tasks or grant permission to perform actions.

Open an issue with a reproducible problem or a focused pull request. Follow the
existing HTTP, CLI and MCP contracts and preserve the explicit ownership,
workflow and revision semantics. See [README.md](README.md) for setup and
[publication boundary](docs/SOURCE_PUBLICATION.md) for source safety.

Report suspected vulnerabilities through the [security policy](SECURITY.md).

For changes to the service or agent protocol, run the relevant test files and
report the result. For UI changes, also build the client and run the affected
browser checks. Run `node scripts/check-publication.mjs` when changing what
the repository publishes. See the [CI policy](.github/CI_POLICY.md) for full CI. Never commit
live board data, identities, keys, logs, screenshots of private projects,
database files or deployment receipts. Use synthetic fixtures. Contributions
must be suitable for the project's MIT licence; preserve third-party notices.
Maintainers review and merge changes. A pull request does not authorise deployment.
