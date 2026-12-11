# Security Policy

## Supported versions

Security fixes land in the newest release only. This plugin is distributed through npm, so "the
supported version" is whatever `https://registry.npmjs.org/dsh-sub2api/latest` says (currently
`0.16.x`), installed on the DSH range its `engines.dsh` declares.

| Version | Supported |
|---|---|
| Latest `0.16.x` on npm | ✅ |
| Older releases | ❌ — upgrade first, then re-test |

## Reporting a vulnerability

**Do not open a public issue for a security problem.** Anything that could leak a credential, reach
the panel's routes from another origin, or write outside the plugin's own state files belongs here:

1. **GitHub Security Advisories** (preferred) —
   <https://github.com/pscly/dsh-sub2api/security/advisories/new> — private, threaded, and it lets a
   fix reference the report.
2. Or email **pscly@outlook.com** with `dsh-sub2api security` in the subject.

Please include: the plugin version (`npm ls dsh-sub2api`), the DSH version, how the plugin is exposed
(loopback / LAN / behind a proxy), and the smallest reproduction you have. Do not paste a real API key
or a real account password — a redacted one carries the same information.

## What to expect

- First reply within about 48 hours.
- A fix ships as a patch release, with a line in [CHANGELOG.md](CHANGELOG.md) that says what was wrong
  without turning the report into an exploit recipe.
- Credit in that entry if you want it.

## Scope

In scope:

- Credential handling — storage, masking, what reaches a log, what leaves the machine
- The browser-facing routes under `/api/sub2api/*` — origin checks, CSRF, what a cross-site page can
  reach, the optional `strictHost` fence
- Anything that could write outside `$DSH_HOME/sub2api-*`, the host credential store, or the DSH
  profile it was installed into

Out of scope:

- **The DSH host itself** — report those to the DSH project.
- **A gateway you run or use** — sub2api, the pay centre, upstream model providers. The plugin talks
  to them over their public APIs; their bugs are theirs.
- **The panel having no DSH-level authorization.** This is documented and by design: the plugin cannot
  add an authorization layer the host does not expose. See
  [docs/security.md](docs/security.md) — the answer there is "do not expose the port", plus
  `strictHost`, not a CVE.
- Configuration mistakes on your side (a public `http://` base excepted — that one is refused by the
  code, see `insecure_transport`).
