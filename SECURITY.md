# Reporting a security issue

Use [GitHub Security](https://github.com/Bazza1982/Hashi_whiteboard/security)
and choose **Report a vulnerability** if available. If you cannot report
privately there and have no existing private contact, open an issue asking
only for a private security contact. Keep details out of public issues,
pull requests and attachments.

In a private report, include the Whiteboard version or commit, Node.js
version, operating system, access mode and the role involved. Describe the
expected permission, the result and the impact using an empty test board
and synthetic data. Omit actual keys, network addresses, board exports,
screenshots of live work and unredacted logs.

## Access boundaries

- **Key** is the default. The default client allowlist is loopback, while
  the HTTP listener binds to `0.0.0.0`. Set `WHITEBOARD_HOST=127.0.0.1`
  for a local-only listener.
- **LAN** allows anyone in the allowed subnets to read and edit every card
  without a key. Keep this mode on a trusted network.
- **Free** gives every reachable client administrative access, including
  actor management and workflow changes. Neither a key nor a matching subnet
  is required. Reserve this mode for isolated, disposable boards.

The built-in HTTP service sends traffic in clear text. Keep it off the
public Internet. Protect the entire data directory and its backups, including
the owner key. If a credential was shared, restrict access and revoke or
replace the exposed credential. Removing a post alone leaves copies usable.

See the [setup and access guide](README.md#share-with-a-trusted-lan)
for configuration details.
