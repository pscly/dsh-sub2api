# Security Policy

## Supported versions

Security fixes land in the latest release only. Since the plugin ships on npm, that means whatever
`https://registry.npmjs.org/dsh-sub2api/latest` points to (currently `0.16.x`), running on a DSH
version matching its `engines.dsh`.

| Version | Supported |
|---|---|
| Latest `0.16.x` on npm | ✅ |
| Older releases | ❌ (upgrade first, then re-test) |

## Reporting a vulnerability

**Do not open a public issue for a security problem.** Anything that could leak a credential, reach
the panel's routes from another origin, or write outside the plugin's own state files belongs here:

1. **GitHub Security Advisories** (preferred):
   <https://github.com/pscly/dsh-sub2api/security/advisories/new>. Reports stay private and threaded,
   and a fix can reference the report.
2. Email **pscly@outlook.com** with `dsh-sub2api security` in the subject.

Include the plugin version (`npm ls dsh-sub2api`), the DSH version, how the plugin is exposed
(loopback, LAN, or behind a proxy), and the smallest reproduction you have. Do not paste a real API
key or account password; a redacted value carries the same information.

## What to expect

- First reply within about 48 hours.
- A fix ships as a patch release, with a line in [CHANGELOG.md](CHANGELOG.md) that says what was wrong
  without turning the report into an exploit recipe.
- Credit in that entry if you want it.

## Scope

In scope:

- Credential handling: storage, masking, what reaches a log, and what leaves the machine.
- Browser-facing routes under `/api/sub2api/*`: origin checks, CSRF, cross-site reachability, and the
  optional `strictHost` fence.
- Anything that writes outside `$DSH_HOME/sub2api-*`, the host credential store, or the DSH profile
  where the plugin is installed.

Out of scope:

- **The DSH host itself.** Report host bugs to the DSH project.
- **Gateways and upstreams** (sub2api, the pay centre, model providers). The plugin calls their public
  APIs; bugs on their side belong with them.
- **No DSH-level authorization on the panel.** The host exposes no authorization layer for plugin
  routes, so this is documented behavior by design. See [docs/security.md](docs/security.md): keep
  the port unexposed and enable `strictHost` instead of filing a CVE.
- Configuration mistakes on your side, except a public `http://` base (the code refuses that outright;
  see `insecure_transport`).
