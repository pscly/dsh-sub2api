# dsh-sub2api

English | [中文](README.md)

Connect a [sub2api](https://github.com/Wei-Shaw/sub2api) gateway to DeepSeek Harness. Install it, sign in once with an email and password, and you are done.

**One plugin, two ways to use it:**

- **The hosted Psapi gateway** — `sub.svpai.net` is the default, so installing and signing in is all there is to it.
- **Your own sub2api deployment** — change "gateway address" in the settings to your domain. Everything else is identical: sign-in or sign-up, key provisioning, model sync, balance, recharge, redeem codes.

> sub2api is an open-source gateway and plenty of people run their own. This
> plugin is not tied to any one of them: sign-in, keys, the model catalogue,
> balance and recharge all go through the gateway's own API, so any deployment
> that speaks sub2api will work.

If your deployment has no pay centre, leave the recharge address empty — balance,
models, keys and redeem codes keep working, and online top-up controls simply do not appear.

After installing, open **Settings → dsh-sub2api** and enter an email and password
once. The rest is automatic:

- Existing account: signed in. New email: registered, without leaving DSH.
- A dedicated key named `dsh` is created on the account and stored in the local credential store.
- The upstream model catalogue is synced into the model picker — no base URL, API key or model list to type.
- Balance, usage, subscription, redeem codes, recharge and diagnostics live in one panel.

The first conversation needs no manual configuration. If a step did not take
effect, the panel's **Run diagnostics** names the exact step that failed.

```
npm:     dsh-sub2api          https://www.npmjs.com/package/dsh-sub2api
repo:    pscly/dsh-sub2api    https://github.com/pscly/dsh-sub2api
install: dsh plugin add dsh-sub2api      requires DSH >= 0.2.2-rc.1 and < 0.3.0 (the 0.2.3 alphas included), then restart DSH
```

![Models and balance panel](https://raw.githubusercontent.com/pscly/dsh-sub2api/main/assets/screenshots/models.png)

The Models tab: which models reach the picker, each one's measured context window, and the balance with its refresh button.

![Full settings panel](https://raw.githubusercontent.com/pscly/dsh-sub2api/main/assets/screenshots/panel.png)

## Three steps

1. Install and restart DSH: `dsh plugin add dsh-sub2api`
2. Open **Settings → dsh-sub2api** and enter an email and password
3. Pick one of the gateway's models in the picker and start talking

No API key, no base URL, no model list to prepare — the account, the key and the
catalogue all become ready on their own.

---

## What it removes

Wiring up a gateway by hand takes four steps: get an account, create a key in the
dashboard, paste the key into settings, remember the model names. Any one of them
going wrong is where people stop.

| By hand | With this plugin |
|---|---|
| Register (sometimes in a browser) | Email and password in the panel |
| Create an API key and copy it | A key named `dsh` is created for you |
| Paste the key into settings | Written to the credential store |
| Type the base URL and model list | Synced from `/v1/models` |
| Guess what broke | **Run diagnostics** names the failing step |

## Model context windows are measured, not assumed

Most OpenAI-compatible gateways return model names from `/v1/models` with **no
context length at all**, so a client falls back to 128k — and a model that
actually takes 950k gets shown as 128k, which is what makes long sessions fail
with a confusing 400 from upstream.

This plugin carries measured values for 24 models, and the method is public:

- Technical write-up and the full table: [docs/context-windows.md](docs/context-windows.md) ([web version](docs/context-windows.html))
- The data itself: [`lib/model-registry.js`](lib/model-registry.js), every row tagged `measured` or `open`
- The scripts that produce it: `scripts/measure-context.mjs`, `scripts/build-model-registry.mjs`

Measurements always win over the open registry, because the open registry is
wrong in both directions for a real gateway — it claimed 922,000 for a model that
takes 524,288, and 500,000 for one that takes 131,072. Over-claiming is the
dangerous direction: the client compacts too late and the upstream answers 400.

## Install

### npm (recommended)

```sh
dsh plugin --profile web add dsh-sub2api
```

### From GitHub

```sh
dsh plugin --profile web add github:pscly/dsh-sub2api
```

A GitHub install runs build scripts at first use, which pnpm blocks until you
approve them. If it stops with `ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED`, DSH prints
the exact line to add under `allowBuilds` in your profile's
`pnpm-workspace.yaml`; retry after adding it.

### Requirements

- DSH `>= 0.2.2-rc.1` and `< 0.3.0`
- A sub2api gateway (the hosted one, or your own)

## Configuration

Everything has a working default; you only touch this if you self-host.

| Key | Default | Meaning |
|---|---|---|
| `apiBase` | `https://sub.svpai.net` | Gateway address; a trailing `/v1` is stripped |
| `payBase` | `https://pay.svpai.net` | Recharge page. **Empty means "no pay centre"** |
| `keyName` | `dsh` | Name of the API key created on the account |
| `visibleModels` | `[]` | Allowlist for the model picker; empty shows everything |
| `contextWindow` | unset | Force one window for every model |
| `defaultContextWindow` | `128000` | Used only when nothing else knows the real value |
| `retries` | `2` | Retries before the first chunk, for dropped connections and 5xx |

## Commands and tools

- `/sub2api [status|models|balance|recharge|help]`
- Tools exposed to the agent: connection status, model list, balance

## How it works

The plugin registers one provider route (`sub2api`) and speaks the
OpenAI-compatible protocol through `@dsh-ai-providers/openai-compatible`, so it
inherits the harness's own transport behaviour: streaming, idle timeouts, context
handling and reasoning efforts.

Signing in is a two-part flow against the gateway's control API: authenticate,
then ensure a key exists and belongs to a group. A key without a group is
rejected by the gateway with `API key is not assigned to any group`, so the
plugin treats an ungrouped key as one to replace rather than reuse — a login that
looks successful and fails on the first message is the worst outcome available.

Retries only happen **before the first streamed chunk**, so a partially shown
answer is never repeated. A dropped connection, a 5xx, a rate limit or an empty
response is retried; a 401, a quota rejection or a context overflow is returned
immediately, because asking again cannot change those answers.

## Running DSH on a server or in Docker

The panel rides on DSH's own web server, so it works wherever the DSH page loads:

- **Same machine** — plain `127.0.0.1`.
- **Another machine** — Docker, a home server, a tunnel or a reverse proxy all work. The write routes accept **same-origin** requests (the `Origin` host matches `Host`) and refuse a cross-site page, so the panel is protected without being limited to the local host.

Inside Docker, DSH has to bind the container interface or the published port forwards nothing:

```sh
dsh web --host <container-ip> --port 3080 --trusted-host <host:port>
```

## What the recent versions actually changed

The engineering log lives in [CHANGELOG.md](CHANGELOG.md). This section only lists what
you would notice, and every row came from reproducing the problem first.

### Things that could lose your data

| Version | Before | Now |
|---|---|---|
| 0.16.30 | A key named `dsh` that the plugin did not create was **deleted** and replaced | only its own key is removed |
| 0.16.31 | A crash mid-write left half a JSON file — allowlist and overrides gone | atomic write: old contents or new |
| 0.16.33 | Two sign-ins at once left **several keys with the same name** on the account | exactly one |

### Things you could not read

| Version | Before | Now |
|---|---|---|
| 0.16.35 | `terminated`, `This operation was aborted` | the connection dropped, and which timeout to raise |
| 0.16.36 | `Insufficient balance` | out of balance, with the button that fixes it |
| 0.16.29 | `redeem code not found` | wrong / expired / already used, separately |
| 0.16.15 | `Invalid request: Key: 'RegisterRequest.Password'` | the password does not meet the site's rule |
| 0.16.16 | `{"code":"INVALID_API_KEY"}` | the key stopped working, rebuild it |

### Things that got in your way

| Version | Before | Now |
|---|---|---|
| 0.16.28 | measuring a long-context model **failed outright** | a conservative lower bound |
| 0.16.21 | up to five minutes after sign-in before dead models were hidden | swept at sign-in |
| 0.16.19 | `/sub2api models` reported estimates as measurements | labelled (measured / reference / setting / default) |

### Things that stopped it installing

| Version | Before | Now |
|---|---|---|
| 0.16.10 | refused on DSH 0.2.3 | `>=0.2.2-rc.1 <0.3.0` |
| 0.16.14 | the code ran but a storefront said it could not (two version declarations disagreed) | one value, held by a test |
| 0.16.11 / 0.16.12 | opening the panel from another machine gave `forbidden: loopback-only` / `415` | same-origin works |

### If you use more than one profile

| Version | Before | Now |
|---|---|---|
| 0.16.22 | profiles shared one credential file, so they **shared one account** and a sign-out hit both | scoped per profile |

## Security and privacy

The plugin handles an email and password, so the boundaries are written down:
**[docs/security.md](docs/security.md)** (Chinese).

The short version: the password is never stored — it is used for the single sign-in request
and dropped. The API key lives in DSH's own credential store (`$DSH_HOME/.credentials.yaml`,
mode `0600`), scoped per profile, and disappears with the plugin. Nothing is logged or shown
unmasked. A password is never sent over plain HTTP: a non-local `http://` base is refused
outright. The default gateway is the author's public one, `https://sub.svpai.net` — point the
setting at your own sub2api and nothing else changes. There is no telemetry; data goes only to
the gateway you configure and, if you use it, the pay centre.

The panel's `/api/sub2api/*` routes accept loopback or same-origin requests only and require
JSON for writes, but they carry **no DSH permission check** (the host does not offer one), so
do not expose the DSH port directly to the internet.

A same-origin check cannot stop DNS rebinding (the attacker's page is same-origin from the
browser's point of view), so `strictHost: true` adds a fence on the one header rebinding
cannot forge: the request's `Host` must name loopback or the listener's bind address. It is
off by default because a deployment reached through a domain would refuse itself. Whatever
you do, put authentication in front before exposing this port.

## Before changing this plugin

The host has a handful of hard constraints that fail loudly rather than degrade — the
grammar of a credential key, the methods the credential provider actually has,
compatibility being decided by `engines.dsh` alone, binding a concrete address inside
Docker. Each one was learned by hitting it, and both the rule and the error it produced
are recorded in [docs/host-constraints.md](docs/host-constraints.md) (Chinese).

## Feedback

设置 → dsh-sub2api → **反馈**. Write what happened and press 打开邮件发送.

- **A reasonable report earns a 20 CNY credit**: bugs, unusable models, confusing billing, or a
  feature request all count.
- The button attaches the context a maintainer would ask for — plugin version, gateway, account,
  model count, and the self-check summary.
- **No API key and no conversation content** are included.
- Without a mail client, use 复制内容 and send it to `pscly@outlook.com` yourself.

The recipient is the `feedbackEmail` setting (default `pscly@outlook.com`); a self-hosted
operator can point it at their own address.

## A reply that stops halfway

Four different things look identical from outside: the model decided it was done, the upstream
returned a 5xx mid-stream, the plugin's idle timer fired, or the client dropped the connection.

The plugin keeps the **last eight stream outcomes** in memory (设置 → dsh-sub2api → 诊断 →
最近流式请求):

```
14:22:31 glm-5.3 · 12.3s · 42 chunks · ok
14:23:02 gpt-6.2-sol · 30.1s · 118 chunks · interrupted · HTTP 503 · SERVER
```

- **ok** — the model finished on its own; not a fault. Ask more explicitly, or switch models.
- **interrupted** — the upstream broke off; the status and code are on that line.
- **aborted** — your side dropped the connection (proxy/network), or you stopped it.
- **failed** — nothing was shown at all; usually a key or quota problem.

The ring is in memory only, cleared on restart, and holds no prompt or reply text.

> Image models such as `gpt-image-*` and `muse-image` fail immediately when driven through the
> chat endpoint — which also looks like "it stopped after one line". They do not belong in the
> chat model picker.

## Errors you may see

### `还没有登录 dsh-sub2api`

The plugin refuses before sending anything, rather than letting a keyless request
come back as `401 API key is required in Authorization header` — a message about
credentials, for someone who simply has not signed in. Open Settings and sign in.

### Error messages the plugin translates

The gateway's errors are turned into sentences with a next step. The full table
lives in the Chinese README; the classes covered are:

| Gateway says | You see |
|---|---|
| `API key is required in Authorization header` | **not signed in** — and the request is never sent |
| `INSUFFICIENT_BALANCE` (nothing left) | **out of balance** — with the button that fixes it |
| `INSUFFICIENT_BALANCE` (still funded) | **not enough for this request** — the gateway reserves an estimate per request: wait a moment or pick a cheaper model |
| `GROUP_DELETED` | **the key's group was deleted** — rebuild the key |
| `INVALID_API_KEY` | **this key stopped working** — rebuild it |
| `Invalid request: Key: 'RegisterRequest.Password'` | **the password does not meet the site's rule** |
| `Invalid request: Key: 'RegisterRequest.Email'` | **the address does not meet the site's rule** |
| context length exceeded | **start a new conversation or pick a bigger model** |
| `Model "x" is not available for this group` | **that model is gone from the group** — refresh |
| 502 `Upstream service temporarily unavailable` | the gateway's upstream has no capacity right now |

Retries only happen **before the first streamed chunk**, so a partly shown answer
is never repeated.

### `the endpoint answered 502 Bad Gateway: Upstream service temporarily unavailable`

This comes from the gateway, not the plugin: the account pool has no usable
upstream for that model right now. Check the gateway log:

```sh
docker logs --since 1h sub2api | grep account_select_failed | tail -5
```

The counts in the log (`excluded`, `model_not_supported`, `runtime_blocked`) say
which. Retrying cannot conjure capacity, so the plugin reports it instead.

### A model shows 128k but should show more

The gateway did not report a window and the model is not in the measured table.
Fill it in from the panel, or run the measurement script above.

## Development

```sh
npm install
node scripts/link-host.mjs   # link the host packages an installed DSH provides
npm test
```

Tests are offline: a fake gateway, a fake pay centre and a fake host, so no
network and no credentials are needed.

## License

GPL-3.0-only. See [LICENSE](LICENSE).
