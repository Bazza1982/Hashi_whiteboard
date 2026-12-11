# Security policy

Please report suspected vulnerabilities privately. Open a report through the
repository’s **Security** tab if private vulnerability reporting is available.
Otherwise ask a maintainer for a private contact channel. Keep vulnerability
details, credentials and production data out of public issues and pull requests.

Include the affected version or commit, Node.js version, access mode and a
reproduction against a disposable board with synthetic data. Describe the
expected access boundary and what happened. Redact keys, personal addresses
and board contents. Coordinate disclosure with the maintainers.

Whiteboard is at version 0.1.0. The maintainers review reports against the
current source and release line. There is no published support window.

Keep the owner key private and use separate agent keys where attribution or
ownership matters. LAN mode gives all allowed clients shared editing access.
Free mode gives any reachable client full board administration. Use loopback
for local testing and deploy shared boards only within a trusted access boundary.
See the [deployment guidance](README.md#share-with-a-trusted-lan).
