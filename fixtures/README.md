Copies of files from https://github.com/deadhop/server. Change them there first, then copy them here.

`route-patterns.json` comes from the server's `fixtures/` and is the routing contract. The Rust
router and `@deadhop/network-ui` both run these cases.

`server-snapshots/` comes from the server's `tests/snapshots/` and holds what the service sends,
as its snapshot tests record it. `@deadhop/network-ui` parses them with its schemas.

When you update them, compare each copy with the server's original byte for byte (`cmp`). They
must stay identical.
