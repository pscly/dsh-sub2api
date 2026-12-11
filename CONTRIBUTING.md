# Contributing

Short version: read [DEVELOPMENT.md](DEVELOPMENT.md) first, then make the smallest change that has a
test.

```sh
npm install --ignore-scripts --legacy-peer-deps   # Node >= 24.9
node scripts/link-host.mjs                        # link the host's @deepseek-ai/* packages
npm test                                          # must be green before you commit
```

Rules that actually get enforced:

- **Add the test with the fix.** The suite already gates credential-key syntax, host-API usage, key
  ownership, session migration, tool output contracts and the `strictHost` fence; a fix without one is
  the next regression.
- **Numbers in docs are checked.** `test/all.mjs` compares the test counts in
  [DEVELOPMENT.md](DEVELOPMENT.md) with the run, and `test/edges.mjs` checks the DSH range quoted in
  the READMEs against `package.json`. Change the code and the numbers together, or the suite fails.
- **Version bumps are patch-only** (`npm version patch`). New behaviour does not need a minor bump —
  this is a plugin, users upgrade by reinstalling.
- **Every release gets a `CHANGELOG.md` section** that says what was wrong and how it showed up. "Fixed
  a bug" is not an entry; "the panel showed another account's billing rate for five minutes" is.
- **Publishing** is described in [DEVELOPMENT.md](DEVELOPMENT.md#发版): registry check, `npm run
  check:all`, `npm publish --ignore-scripts`, tag, GitHub Release.

Before touching credentials, configuration or startup, read
[docs/host-constraints.md](docs/host-constraints.md): those ten constraints fail loudly, and each one
was learned by hitting it.

Security reports do **not** belong in an issue or a pull request — see [SECURITY.md](SECURITY.md).
