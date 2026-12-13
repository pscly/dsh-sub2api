# dsh-sub2api

English | [中文](README.md)

[![npm](https://img.shields.io/npm/v/dsh-sub2api)](https://www.npmjs.com/package/dsh-sub2api)
[![downloads](https://img.shields.io/npm/dm/dsh-sub2api)](https://www.npmjs.com/package/dsh-sub2api)
[![DSH](https://img.shields.io/badge/DSH-0.2.2%E2%80%930.3-4f46e5)](#install)
[![License](https://img.shields.io/npm/l/dsh-sub2api)](LICENSE)

Connect a [sub2api](https://github.com/Wei-Shaw/sub2api) gateway to DeepSeek Harness (DSH).
Sign in once with an email and password, and the plugin provisions an API key, pulls the model
catalogue, and wires up balance and recharge on its own without manual key pasting or config edits.

Out of the box it points at the public gateway `https://sub.svpai.net` (run by the author, ready
after install with no setup). Change "gateway address" to your own sub2api deployment and the rest
works the same way: sign-in and registration, automatic key provisioning, model sync, balance,
recharge, and redeem codes. If your deployment has no pay centre, leave the recharge address empty;
the recharge entry hides itself while everything else keeps working.

```sh
dsh plugin --profile web add dsh-sub2api    # or: Plugins → Add plugin → search dsh-sub2api
```

| Requirement | Value |
|---|---|
| DSH | `>=0.2.1-rc.2 <0.3.0` (the package's `engines.dsh`, the only range the host enforces). 0.2.2-rc.1+ is recommended; see [Install](#install). |
| Node | `>=24.9` |
| Restart | Required after installing, because the new bundle only joins the loader composition on boot. |

> **The panel UI is Chinese only** for now. Command names, config keys and API paths are ASCII; the
> screenshots below show the actual strings you will see.

![Panel: account and balance, model catalogue, recharge tiers](https://raw.githubusercontent.com/pscly/dsh-sub2api/main/assets/screenshots/panel.png)

## Quick start

1. Install and restart: `dsh plugin --profile web add dsh-sub2api`
2. Open **Settings → dsh-sub2api** and enter an email and password (existing accounts sign in, new
   ones register automatically; there is no separate signup form)
3. Return to a conversation, pick a model from the `sub2api` group, and send a message

> **A new account on the public gateway starts at zero balance.** While balance is zero,
> `/v1/models` returns `403 INSUFFICIENT_BALANCE` and chat requests fail. To keep the picker from
> appearing empty, the plugin includes a built-in `deepseek-flash` entry; once a top-up or redeem
> code lands, the real catalogue syncs automatically.

For npm, GitHub, Desktop, and Docker installation details, see [Install](#install) below. If
something breaks, start with the panel's diagnostics page or [Common errors](#common-errors).

<details>
<summary><b>Contents</b></summary>

- [What it solves](#what-it-solves) · [Install](#install) · [Built-in model and default model](#built-in-model-and-default-model) · [Balance badge](#balance-badge-in-the-composer) · [Panel](#panel)
- [Reasoning levels](#reasoning-levels) · [Commands and tools](#commands-and-tools) · [Security and privacy](#security-and-privacy) · [Key group](#put-the-users-key-in-a-chosen-group) · [Configuration](#configuration)
- [Three things worth knowing](#three-things-worth-knowing) · [Where context windows come from](#where-context-windows-come-from) · [Unavailable models](#unavailable-models-stay-out-of-the-picker) · [Automatic retry](#automatic-retry) · [Deploying on a server](#deploying-on-a-server--docker)
- [Common errors](#common-errors) · ["The reply just stops"](#the-reply-just-stops) · [Feedback](#feedback) · [Development](#development) · [License](#license) · [CHANGELOG](CHANGELOG.md)

</details>

---

## What it solves

Wiring a gateway by hand takes four steps: get an account → create a key in the dashboard → paste
that key into settings → remember which model names exist. Any one of them goes wrong and the user
is stuck.

| By hand | With this plugin |
|---|---|
| Register (possibly in a browser) | Email and password in the panel |
| Create an API key and copy it | A key named `dsh` is created for you |
| Paste the key into settings | Written into the host's credential store |
| Type the base URL and model list | Synchronised from `/v1/models` |
| Guess what broke | Diagnostics names the failing step |

## Install

### npm (recommended)

```sh
dsh plugin --profile web add dsh-sub2api     # use your own profile name
```

Or search for `dsh-sub2api` under **Plugins → Add plugin** in DSH. Restart DSH afterwards, then open
**Settings → dsh-sub2api**.

### From GitHub

Every release is tagged, so a tag pins an exact version (the newest tag is on the
[Releases](https://github.com/pscly/dsh-sub2api/releases) page):

```sh
dsh plugin --profile web add github:pscly/dsh-sub2api#vX.Y.Z   # replace vX.Y.Z with a tag
```

Without a tag you get whatever the default branch holds. The package ships no `install` or `prepare`
lifecycle script, so a source install triggers no build approval.

### DSH Desktop

Desktop uses the same official plugin system; this plugin only depends on official contracts
(`llm` / `webServer` / `tools` / `commands` / `slots`), so it works there unchanged. The terminal
opened from the tray menu already targets the active profile; from an ordinary shell, pass it
yourself:

```sh
dsh plugin --profile <your profile> add dsh-sub2api
```

Restart DSH Desktop afterwards, since the bundle only joins the loader composition on boot.

Compatibility is gated solely by `engines.dsh` (`>=0.2.1-rc.2 <0.3.0`); once that field is present,
the host ignores `peerDependencies`. Use 0.2.2-rc.1+ in practice, since the `@deepseek-ai/dsh-*`
peers declare that floor and 0.2.1 can lack newer registration APIs (in that case the panel loads,
but the provider never registers and logs `provider 注册失败`).

One-click marketplace install requires a single npm package name, a stable `latest` tag on the
official registry, and a `dsh.bundle.patch` manifest; this package satisfies all three.

---

## Built-in model and default model

Two things happen automatically after install:

1. **DSH's default model switches to this plugin once.** The setting is written to the profile
   (`agent-default-model`) so it survives restarts, and the plugin never overwrites it if you later
   pick another provider. It prefers `sub2api/deepseek-flash`, falling back to the first deepseek
   model in the catalogue and then the first available model, logging the choice
   (`[sub2api] 已把 DSH 默认模型设为 …`). It never selects a model that would 404.

2. **One `deepseek-flash` entry stays in the picker — once you are signed in.** A zero-balance
   account gets `403 INSUFFICIENT_BALANCE` from `/v1/models`. Earlier versions left the picker
   completely empty in that state, making a fresh install look broken. Now the plugin keeps a
   built-in `deepseek-flash` (context 1,048,576, measured) in the list until the upstream returns the
   real catalogue. A profile that is **not signed in** shows no models at all: a selectable model
   that answers every send with "not signed in" is worse than an empty list.

In the panel, that entry carries a "built-in" tag to distinguish it from models advertised by the
gateway.

## Balance badge in the composer

A small badge sits at the bottom-right of the composer (`conversation.input.right`):

![Balance badge](https://raw.githubusercontent.com/pscly/dsh-sub2api/main/assets/screenshots/badge.png)

```
● ¥12.34            normal
● ¥3.00             low (under ¥5, amber)
● ¥0.00  去充值      zero (red)
```

- Hover shows the account, available model count, whether a top-up is pending, and what clicking will
  do
- Normal balance: clicking refreshes the balance. **Zero balance: clicking opens the panel's recharge
  tab** so you can either pay or redeem a code; jumping straight to checkout would assume payment
- Shown **only while the current conversation uses a `sub2api` model**. Switching providers or
  signing out removes the badge (leaving no placeholder) and stops polling
- Shares one status snapshot and one 45-second poll with the settings panel, avoiding duplicate
  requests

## Panel

The settings rail gets its own gateway icon. The panel opens on an account-and-balance card (state,
email, today's spend, model count, balance and billing multiplier, a recharge shortcut), followed by
five tabs (arrow keys move between them):

| Tab | What is in it |
|---|---|
| Models | Search, catalogue sync, per-model visibility, inline context-window editing, unroutable-model warnings with a re-check |
| Recharge (shows "redeem code" only when there is no pay centre) | The pay centre's preset amounts (default `10 / 20 / 50 / 100 / 200`, plus a custom field), estimated credit, checkout with an order countdown, redeem codes |
| Key and account | Masked key with copy and safe rotation, today/total usage, subscription progress, gateway info, sign-out |
| Feedback | Composes a message for the maintainer with version, gateway, account, model count, and self-check summary (never the key) |
| Diagnostics | One pass over login, token, key, profile, balance, key group and catalogue, plus the ending of the last 8 streamed requests |

Copy, refresh, save selection, redeem, and key rotation each show a toast, and each button tracks its
own busy state so the rest of the page stays usable.

Dark mode uses the same hierarchy with a different token set, not a second design:

![The same panel in dark mode](https://raw.githubusercontent.com/pscly/dsh-sub2api/main/assets/screenshots/panel-dark.png)

### Account

Shows email, balance, today/total usage, and subscription progress (daily, weekly, and monthly).
Concurrency is omitted because the site hides it from users as well. When signed out, the card
becomes an email-and-password sign-in form.

Submitting the form tries login first and falls through to registration only if credentials are
rejected. A new address registers, a known address with the right password signs in, and a known
address with the wrong password reports the error and **never creates a second account**.

That only means anything on a site that leaves open registration on, which sub2api does by default;
a site that has turned it off answers "registration closed" and the plugin passes that on rather than
working around it. (The same author's [dsh-api](https://github.com/pscly/dsh-api) does **not**
auto-register, because New API signups usually need an invite code or an email round-trip.)

#### Forgot the password

**Forgot password?** sits under the sign-in card and completes both steps **inside the panel**, so
there is no trip to the site's reset page:

1. **Send reset link** mails the address bound to the account in the field above. The answer is the
   same whether or not that address exists — the site does not disclose it to the plugin, and the
   plugin does not disclose it to you;
2. Paste the link from the mail into **reset code** — the whole link is fine, the plugin pulls out
   `token=` — then type the new password twice.

You come back to the sign-in form, sign in with the new password, and **the existing `dsh` key keeps
working**: changing a password does not invalidate API keys.

Two cases are stated instead of leaving you waiting for mail that never comes: the site has password
reset switched off (`password_reset_enabled: false` in its public settings) — the panel says so and
points at the administrator; or the site predates that endpoint — the panel still offers the send
button and lets the gateway answer.

A **reset on the site** link stays next to it, because an operator may have enabled recovery on the
site but not through the API. It defaults to `<gateway>/reset`; override `resetPasswordUrl` when the
deployment puts that form elsewhere.

### API key

The key (named `dsh`) is masked; "copy" fetches the plaintext once and hides it again after 8
seconds. "Rebuild" asks for confirmation, creates the replacement **before** deleting the old one so
keys do not accumulate, and only deletes keys created by this plugin.

### Balance and recharge

Tiers apply to the **principal** of a single top-up; a payment reconciliation tail does not count.
The default tiers are "2.4× from ¥100, 2× below it", and credit = `principal ÷ cost rate`, rounded to
the cent:

| Principal | Credit | Note |
|---|---|---|
| ¥99.99 | ¥199.98 | below the threshold, 2× (`rate 0.5`) |
| ¥100 | ¥240.00 | at the threshold, 2.4× (`rate 0.4166667`) |
| ¥200 | ¥480.00 | same |

Preset buttons and the custom amount use the same arithmetic. **Rates come from the pay centre's own
price table** (fetched when the tab opens and cached for an hour). If that fetch is unavailable, the
panel falls back to the configured `rechargeTiers` and labels the estimate "按插件配置估算" so it
is clear the numbers are not live.

"Go to checkout" opens the pay page in a new tab (following the current light/dark theme); after
payment the panel polls the order status and refreshes the balance, showing the order number and the
remaining validity window. Below that is the redeem-code entry; a self-hosted deployment with an
empty `payBase` hides online payment and keeps the code entry.

### Models

- Every upstream model is listed; ticked ones are what the picker offers (all ticked = no restriction)
- Context windows are editable inline, per model
- With more than four models a search box appears, matching id or name
- Each row shows where its capacity came from: 设置 (config), 手填 (typed in), 实测 (measured),
  上游 (declared upstream), 参考 (open registry, a hint), 默认 (fallback)

### Diagnostics

Runs seven checks in one pass (login, access token, API key, account profile, balance, key group,
and model catalogue), reporting the specific failure reason on whichever step broke. Below the
checks, it lists the outcome of the last 8 streamed requests (see below).

---

## Reasoning levels

The host only renders a thinking control for effort ids the adapter **declares**. This plugin
declares `reasoning_effort` for:

| Family | Levels |
|---|---|
| `deepseek-v4*`, `deepseek-flash`, `deepseek-reasoner`, `deepseek-r1`, `gpt-5*`, `o3*`, `o4*` | four: 极低 / 低 / 中 / 高 |
| `gpt-6.1-*`, `gpt-6.2-*` | five: 低 / 中 / 高 / 很高 / 最高 (`minimal` is omitted because these two families **reject** it and return nothing) |
| other `gpt-6*` | four, as the first row |

Everything else gets no levels by default: there is no evidence the upstream understands the field
(it may ignore it, or answer 400). To opt a model in, add to the profile's `cordis.patch.yml`:

```yaml
- id: llm-sub2api
  name: "dsh-sub2api"
  config:
    reasoningModels: ["glm-5", "kimi-k3"]   # id fragments, declared as supporting levels
    defaultReasoningEffort: medium           # optional; silently dropped for models that do not accept it
```

The chosen level is merged into the request body as `{"reasoning_effort": "<id>"}`, on the same path
as the sampling controls. The model list marks such models with "思考 N 档".

## Commands and tools

```
/sub2api           account, key, balance, model count
/sub2api models    models the picker offers
/sub2api balance   balance and subscriptions
/sub2api recharge  where to top up
/sub2api help      usage
```

Two read-only agent tools, so the model can answer "how much is left" without opening the panel:

| Tool | Returns |
|---|---|
| `sub2api_status` | signed in?, email, balance, key (masked), subscription progress, model count |
| `sub2api_models` | id, display name, context window and vision support, with the provenance of each window |

Neither can spend credit or rotate a key.

## Security and privacy

This plugin handles your email password, so the boundary is written down: the full page is
[docs/security.md](docs/security.md), and how to report a vulnerability privately is
[SECURITY.md](SECURITY.md).

**What is stored, and where**

| Data | Location | Mode |
|---|---|---|
| Session (tokens) | host credential record `llm-sub2api-<profile>/session` | 0600 |
| API key | credential reference `SUB2API_API_KEY_<PROFILE>` | 0600 |
| Catalogue cache | `$DSH_HOME/sub2api-models.json` (shared across profiles) | 0600 |
| Panel state (allowlist + per-model windows) | `$DSH_HOME/sub2api-panel-<profile>.json` | 0600 |
| Password | **not stored** (used for the sign-in request, then dropped) | — |

Sessions and keys are scoped per profile: a second profile on the same `$DSH_HOME` does not inherit
the first one's account. (A pre-scoping global record is claimed by exactly one profile; the rest stay
signed out.)

**Hard rules**

- **The password never goes out in the clear**: a non-HTTPS, non-local base is refused outright with
  `insecure_transport` before any request is made
- **Everything is masked when displayed**: logs, status routes and the panel never show a full key;
  error bodies are unwrapped into sentences so the UI never displays `[object Object]`
- **The default gateway is the public one** `https://sub.svpai.net` (author-run). Point the setting at
  your own sub2api and nothing else changes
- **No telemetry**: traffic goes only to the configured gateway and, if enabled, the pay centre
- Payment links carry a token generated when you press checkout; it is neither stored nor logged

**Route exposure**

`/api/sub2api/*` accepts loopback or same-origin requests only, rejects anything a browser marks
`Sec-Fetch-Site: cross-site` with 403, and requires `Content-Type: application/json` for writes (a
same-origin form-style request passes the origin check and is then refused with 415). These routes
carry **no DSH permission check** (the host provides none), so do not expose the DSH port directly to
the internet.

To keep a browser from reaching them through DNS rebinding, turn on `strictHost` (default off, see
[Configuration](#configuration)): every request's `Host` must then be loopback or the address DSH is
bound to, otherwise 403. It is off by default because a deployment reached through a domain would
refuse itself; it is meant for installations that sit behind their own authentication.

## Put the user's key in a chosen group

The bundle this plugin installs **already sets `keyGroup` to the public gateway's aggregate group
`-用户-`**, so nobody on the default gateway has to do anything: at sign-in the plugin checks whether
the account's key sits in that group, and if not, creates one there, switches to it, and keeps the old
key (it never deletes a secret someone else may be using).

If a self-hosted gateway does not have that group name, the plugin falls back to matching by platform
(the OpenAI-compatible group first, then any non-exclusive group). To choose a specific group,
override the config line:

```yaml
- id: llm-sub2api
  name: "dsh-sub2api"
  config:
    keyGroup: "your-group-name"     # a name or a numeric id
```

Either form works: the site shows names, the API takes ids, and translating between them is one more
place to get it wrong.

> **Group membership does not guarantee routability.** On 2026-12-07 this gateway's `-用户-`
> advertised 134 models and could route none of them because its `model_allowlist` was not enabled
> yet, leaving a stale list. After the operator fixed it, the group advertised 31 models, 20 of
> which answered 200; the rest hit configuration issues (ambiguous mapping inside a composite group,
> a plan limit, or a retired model) plus five image models that do not answer chat by design.
>
> After switching groups, run the panel's re-check. It sends one single-token request per model,
> hides unroutable models from the picker, and records the failure reason in the panel.

## Configuration

The plugin row lives in `$DSH_HOME/profiles/<profile>/cordis.patch.yml`:

```yaml
- id: llm-sub2api
  name: "dsh-sub2api"
  config:
    apiBase: "https://sub.svpai.net"
    payBase: "https://pay.svpai.net"
    apiKeyEnv: SUB2API_API_KEY
```

| Field | Default | Meaning |
|---|---|---|
| `apiBase` | `https://sub.svpai.net` | Gateway address; a trailing `/v1` is stripped |
| `payBase` | `https://pay.svpai.net` | Pay centre address; empty disables online recharge |
| `apiKeyEnv` | `SUB2API_API_KEY` | Credential reference holding the key (scoped per profile at runtime) |
| `keyName` | `dsh` | Name of the key this plugin creates and reuses |
| `groupId` | auto | Force the key's group (numeric id) |
| `keyGroup` | `-用户-` in the shipped bundle | Put the key in this group (name or id); a missing name falls back to the automatic choice |
| `requestTimeoutMs` | 300000 | Ordinary request deadline |
| `streamIdleTimeoutMs` | 300000 | Idle deadline inside a stream |
| `modelsCachePath` | `$DSH_HOME/sub2api-models.json` | Catalogue cache |
| `visibleModels` | all | Operator-side allowlist, wins over the panel selection |
| `contextWindow` | per model | Force one context window for every model |
| `defaultContextWindow` | 128000 | Fallback when nothing else knows |
| `rechargeMultiplier` | 2 | Base credit per yuan, used when the pay page has no price table |
| `rechargeTiers` | `[{minYuan: 100, rate: 0.4166667}]` | Fallback tiers; credit = principal ÷ rate |
| `retries` | 2 | Retries before the first token (0–5) |
| `reasoningModels` | none | Extra id fragments declared as supporting reasoning levels |
| `defaultReasoningEffort` | none | Default level; ignored per model when unsupported |
| `builtinModel` | true | Keep one `deepseek-flash` while the catalogue is empty |
| `showSidebarQuota` | false | Balance card in the sidebar |
| `autoProvision` | true | Create and store the key after sign-in |
| `announceToAgent` | true | Inject the plugin description into the agent |
| `feedbackEmail` | `pscly@outlook.com` | Where the Feedback tab sends |
| `strictHost` | false | Accept only requests whose `Host` is loopback or the bind address (DNS-rebinding fence). Must stay `false` when DSH is reached through a domain |
| `panelPath` / `selectionPath` | per profile | Advanced: state file paths. YAML only; not exposed in the settings schema |

---

## Three things worth knowing

### 1. Key group

Covered above: the shipped default uses the aggregate group, self-hosted gateways fall back by
platform, and the plugin creates a key in that group when the existing one cannot reach it.

### 2. Zero balance means no catalogue, and it syncs by itself

The gateway gates `/v1/models` on balance, returning `403 INSUFFICIENT_BALANCE` for a fresh account
(which is why the picker keeps a built-in model). Because the panel polls status every 45 seconds, it
detects when the balance turns positive, refetches the catalogue, and updates the open picker with no
manual refresh or reload. A failed sync backs off for two minutes to avoid hammering an empty group.

### 3. Context windows

DSH must know a model's capacity before switching to it, and refuses otherwise:

```
Cannot switch to sub2api/...: no context capacity; configure contextWindow on that adapter model
```

Most upstreams return no `context_length` at all, so the plugin falls back through measured values and
a default. The full order, the confidence of each step and the panel labels are in
[Where context windows come from](#where-context-windows-come-from). **Over-claiming makes the
upstream answer 400; under-claiming compacts early.** When unsure, let the panel measure the model.

## Where context windows come from

> The 24 measured values and the method live in [docs/context-windows.md](docs/context-windows.md)
> (Chinese). A static `docs/context-windows.html` also exists; download it to open locally, because
> GitHub displays the HTML source.

`/v1/models` returns model ids and **no capacity field at all** (all 46 models in the 2026-11-20
probe). So the plugin has to know these numbers itself; otherwise every model shows up as the
default, which is where "why is this model only 128k" comes from. Over-claiming is the dangerous
direction: the host compacts too late and the upstream answers 400.

Resolution order, and what the panel shows for each:

| Priority | Source | Panel label | Notes |
|---|---|---|---|
| 1 | `contextWindow` config | 设置 | Forced globally |
| 2 | Typed into the panel | 手填 | Per model |
| 2 | Measured from the panel's button | 实测 | Per model, verified by probing |
| 3 | Declared by `/v1/models` | 上游 | Believed when present |
| 4 | **Measured table** `lib/model-registry.js` | 实测 | Probed on this gateway |
| 4 | Open registry (LiteLLM) | 参考 | A hint only: it over- and under-claimed here |
| 5 | `defaultContextWindow` (128000) | 默认 | Nothing else knew |

The measured table comes from live probing: sending an oversized prompt makes the server refuse
before generating and report its exact limit. For models that only reply "your input exceeds the
context window", the probe bisects between the largest accepted and smallest rejected prompt so the
recorded size never over-claims. The table is built by `scripts/build-model-registry.mjs`, and
rejected requests are not billed.

Frequently asked values (the full 24 are in [docs/context-windows.md](docs/context-windows.md)):

| Model | Context |
|---|---|
| `deepseek-flash` / `deepseek-pro` / `deepseek-v4-pro` / `deepseek-v4.1-flash` (and the `deepseek/` aliases) | 1,048,576 |
| `gpt-5.6-*` / `gpt-6-*` / `gpt-6.1-*` / `gpt-reserve` / `codex-auto-review` | 950,272 |
| `gpt-6.2-astra` | 524,288 |
| `glm-5.3` | 1,048,576 |
| `grok-4.7` | 131,072 |
| `qwen3.8-max` | 1,015,808 |
| `muse-image` / `muse-spark` | 2,097,152 |
| `muse-video` | 262,144 |

**Self-hosting caveat**: these measurements come from the default gateway. On another sub2api
deployment, the same model id may route to a smaller upstream, so the panel downgrades built-in
entries to 参考 instead of trusting them as 实测 (under-reporting avoids mid-conversation 400
errors). Press "measure" once on your own gateway for exact numbers.

A model labelled 默认 in the panel simply was not measured (its upstream was unavailable); the panel
lists those, and the number on the right can be edited.

### Filling gaps with one click

The model card lists the models whose real capacity is unknown, with a **measure** button: the plugin
sends oversized requests with your current key and stores what it learns, effective immediately.
**Rejected requests are not billed; the ones that succeed are** (a 1M model usually takes a handful
of probes, a few hundred thousand input tokens in total). Models whose account is unusable are skipped
and reported.

If no account can serve a model at all, the repository has a batch path:

```sh
# 1) probe again (--only is optional, to restrict to specific models)
node scripts/measure-context.mjs --key sk-... --out /tmp/ctx.json

# 2) rebuild the table (first argument: open registry, second: measurements)
node scripts/build-model-registry.mjs /tmp/lm_resume.json /tmp/ctx.json
npm test && npm publish
```

## Unavailable models stay out of the picker

A group's catalogue can include models that no configured account can actually serve, which otherwise
fails only when you send a message. "Refresh models" therefore probes each model with a single-token
request. Unroutable models (404 or 502) are removed from the conversation picker but stay visible in
the panel alongside their failure reason, so nothing disappears without explanation.

- A sweep costs a few dozen tokens and can be re-run from the panel on demand
- **Timeouts stay visible**: image and video models never answer a chat probe, and keeping an
  uncertain model is safer than hiding a working one

## Automatic retry

Before the first token, these failures are retried automatically:

| Kind | Typical shape | Retried |
|---|---|---|
| Connection dropped | `fetch failed`, `could not be reached`, socket reset | ✅ |
| Gateway 5xx | openresty's `502 Bad Gateway` (backend restart, bad upstream account) | ✅ |
| Rate limit | HTTP 429 | ✅ |
| Empty response | 200 with no content | ✅ |
| Business error | 401/403, insufficient balance, context overflow | ❌ returned immediately |

Once content starts streaming, **nothing is retried**, since retrying mid-stream would stitch a
second answer onto a partial first one.

```yaml
- id: llm-sub2api
  name: "dsh-sub2api"
  config:
    retries: 2   # 0 disables, max 5
```

> Trade-off: in rare cases the gateway accepted and billed a request whose response was lost on the
> way back, and a retry bills again. The window is small; if you care about exact accounting, set
> `retries: 0`.

## Deploying on a server / Docker

The panel rides DSH's own web server, so if the DSH page opens, the panel works. Both access shapes
are supported:

- **Same machine**: `127.0.0.1`.
- **Another machine** (Docker, home server, tunnel, reverse proxy): works, because writes only require
  a **same-origin** request (`Origin` matching `Host`) and cross-site pages are refused with 403.
  That way another web page cannot quietly drive the panel, and "not loopback" does not lock you out.

Inside Docker, bind DSH to the container's interface, or port mapping forwards into nothing:

```sh
dsh web --host <container IP> --port 3080 --trusted-host <host address:port>
```

**Before exposing DSH to the internet**: put an authenticated reverse proxy in front, because these
routes have no host-level authorization. Enabling `strictHost` (see [Configuration](#configuration))
blocks DNS rebinding by rejecting any request whose `Host` is neither loopback nor DSH's bind
address; when enabled, domain traffic must reach DSH via loopback or the bind address.

## Recent changes

The full record is in [CHANGELOG.md](CHANGELOG.md) and
[Releases](https://github.com/pscly/dsh-sub2api/releases). A few you would have felt directly, all
reproduced on a real gateway and host:

| Version | Before | Now |
|---|---|---|
| 0.16.67 | the agent tool's result was rejected by the host (undeclared field); rebuilding a key only ever added one; a second profile wore the first one's account | tool works, key rotates, sessions are claimed per profile |
| 0.16.36 | insufficient balance surfaced as English `Insufficient balance` | Chinese explanation plus where to top up |
| 0.16.35 | a dropped stream surfaced only as `terminated` / `This operation was aborted` | says the connection dropped, and which timeout to raise |
| 0.16.33 | two simultaneous sign-ins left several same-named keys | serialised, exactly one |
| 0.16.31 | a crash mid-write left half a JSON file — allowlist and overrides gone | atomic write: old contents or new |
| 0.16.30 | a same-named `dsh` key that was not ours got deleted | only keys this plugin created |
| 0.16.29 | a wrong redeem code only said `redeem code not found` | wrong / expired / already used, separately |
| 0.16.22 | two profiles shared one credential record | scoped per profile |
| 0.16.21 | up to five minutes before models that answer 502 were filtered out | filtered at sign-in |
| 0.16.19 | `/sub2api models` reported estimates as measurements | labelled (measured / reference / setting / default) |
| 0.16.14 | code ran, the store said it could not install (two version declarations drifted) | both agree, and a test watches |
| 0.16.10 | refused on DSH 0.2.3 | `engines.dsh` upper bound widened to `<0.3.0` |

## Running your own gateway?

On a self-hosted gateway, you decide whether new signups receive starting credit. The plugin never
grants credit itself, though both gateway options work: a bounded promo code or an unbounded signup
grant. Setup steps, spend caps, and recommended order are documented in
[docs/signup-credit.md](docs/signup-credit.md) (Chinese).

## Before changing this plugin

The DSH host enforces several strict constraints that fail immediately: credential key syntax, which
methods the credential provider actually exposes, `engines.dsh` acting as the sole compatibility gate,
and binding a concrete interface address inside Docker. Each constraint was discovered by hitting it
in practice, and [docs/host-constraints.md](docs/host-constraints.md) (Chinese) records both the rule
and the exact error it produced.

## Common errors

The plugin translates what the gateway returns into a sentence you can act on. This table is every
case the code currently handles: what you used to see on the left, what you see now on the right.

| Gateway text | Now shown | What to do |
|---|---|---|
| `API key is required in Authorization header` | **还没有登录 dsh-sub2api** (not signed in) | Sign in under Settings → dsh-sub2api (the request is never sent) |
| `INSUFFICIENT_BALANCE` (balance is zero) | **账户余额不足，无法调用模型** | Press recharge in the panel; it recovers on arrival |
| `INSUFFICIENT_BALANCE` (balance remains) | **额度不够这次请求** | The gateway reserves an estimate per in-flight request: wait a minute, or pick a cheaper model |
| `GROUP_DELETED` | **密钥所属的分组已被站点删除** | Press rebuild in the panel |
| `The input is longer than the model's context length` | **这条会话已经超过模型能接受的上下文长度** | Start a new conversation, or pick a bigger window |
| `Model "x" is not available for this group` | **模型 x 当前分组已经不再提供** | Pick another model, or refresh the catalogue |
| `INVALID_API_KEY` | **这个密钥在站点上已失效** | Press rebuild |
| `Invalid request: Key: 'RegisterRequest.Password'` | **密码不符合站点要求** | Use 6+ characters, not equal to the email |
| `Invalid request: Key: 'RegisterRequest.Email'` | **邮箱地址不符合站点要求** | Use a normal mailbox |
| `Upstream service temporarily unavailable` (502) | **中转站的上游暂时不可用** | Wait or switch models; retrying does not conjure an account |
| `acp-proxy failure: connect-timeout` (502) | **上游代理连不上它的目标** | Internal network / VPN problem, not the plugin |
| `<html>…502 Bad Gateway…openresty</html>` | **网关返回 502，后端当时不可用** | Check `docker logs sub2api` |

Retry rule: retries run **only before the first token** (up to 2 attempts by default for connection
drops, 5xx, 429, and empty responses), so partial output on screen is never re-sent. Business errors
(401, insufficient balance, context overflow) return immediately because retrying cannot change the
outcome.

### 没有可用模型 (no models available)

You are signed in, but the catalogue is empty. Usually the **balance is zero**, causing `/v1/models`
to return `INSUFFICIENT_BALANCE`. Topping up triggers an automatic re-sync without reinstalling or
restarting, and the built-in `deepseek-flash` keeps the picker populated in the meantime.

### "HTTP 404: the response is not JSON" on the settings page

The **backend half of the plugin is not mounted**: the browser half loaded (the page renders) but no
`/api/sub2api/*` route exists. Since plugin 0.2.8 the panel says so and gives steps. Common causes:

| Cause | How to confirm |
|---|---|
| Installed but not restarted | Restart DSH and reopen |
| Plugin disabled | Check the plugins page |
| The host half failed to load | Look for `sub2api` errors in `~/.dsh/logs/startup-*.log` |
| Two copies in one profile | `dsh plugin list` shows two |

The startup log line `[sub2api] 面板路由已注册：N 条（vX.Y.Z）` means the backend is alive.

### `fetch failed` / connection dropped

This is a **transport** failure: the TCP/TLS connection either failed to establish or dropped
mid-flight.

1. One-off drops are usually absorbed by automatic retry before you see them.
2. Very long contexts can take tens of seconds before the first token; once a request exceeds Node's
   built-in 300-second response-header timeout, it fails with `fetch failed`. Raise
   `streamIdleTimeoutMs` to allow longer waits.
3. If the gateway has no record of the request, inspect the network path (DNS, CDN, or proxy) rather
   than the gateway itself.

### A model shows 128k but should be larger

The gateway reports no capacity and the model is not in the measured table. Type it into the panel, or
run the measurement script (see [Where context windows come from](#where-context-windows-come-from)).

## "The reply just stops"

These four look identical from the outside: the model decided it was done, the upstream returned a 5xx
mid-stream, the plugin hit its idle timeout, or the client dropped the connection.

The plugin keeps the **last 8 streamed requests** in memory (Settings → dsh-sub2api → diagnostics →
recent streams):

```
14:22:31 glm-5.3 · 12.3s · 42 chunks · finished normally
14:23:02 gpt-6.2-sol · 30.1s · 118 chunks · interrupted · HTTP 503 · SERVER
```

- **finished normally** (正常结束): the model stopped on its own; rephrase or switch models
- **interrupted** (中途中断): the upstream dropped; quote that line's status and error code when
  reporting
- **aborted** (被取消): the client side (proxy, network, or cancel action) closed the connection
- **failed before the first chunk** (未出字即失败): nothing was emitted, usually due to auth or quota
- **retried** (已重试): a retryable failure was attempted again

The record is **memory only**, cleared on restart, and contains no conversation content.

> Related: image models (`gpt-image-*`, `muse-image` and friends) error out immediately when driven
> through the chat endpoint, which also looks like "it stopped after one line". They should not be in
> the conversation picker.

## Feedback

Settings → dsh-sub2api → **Feedback** (反馈). Fill the box and press "open mail client".

- **Useful reports earn a ¥20 credit bonus**, covering errors, unusable models, confusing pricing,
  and feature requests
- One click attaches the context: plugin version, gateway, account, model count, self-check summary
- **No API key and no conversation content** are included
- Without a mail client, "copy contents" and send it to `pscly@outlook.com`

The recipient is the `feedbackEmail` setting (default `pscly@outlook.com`); a self-hosted operator can
point it at themselves, and this page then mails the operator instead.

## Development

```sh
npm install --ignore-scripts --legacy-peer-deps   # Node >= 24.9
node scripts/link-host.mjs     # link the @deepseek-ai/* packages the host provides
npm test                       # all offline unit/boundary/client tests (119 at the moment)
npm run check:all              # before publishing: unused imports, dead exports, pack, links
```

The test count is cross-checked by `test/all.mjs` against the table in
[DEVELOPMENT.md](DEVELOPMENT.md), so no stale number can survive here.

The host packages are **peer dependencies**: the plugin must share the host's single copy of
`LlmAdapter`, or the registry's `instanceof` fails. npm will not install a package it also treats as a
peer, so `scripts/link-host.mjs` links them from an installed DSH (CI does the same).

The tests run the **real plugin entry** against a fake sub2api, a fake pay centre and a fake host:
provisioning, key reuse on re-login, wrong password, zero-balance state, recharge unblocking, streaming
chat, model visibility, per-model context overrides, diagnostics, commands, logout cleanup, headless
hosts, missing services, error unwrapping, group selection, client module contract.

CI (GitHub Actions) runs the same suite on Node 24 (the floor `engines.node` declares) and verifies the
packed contents.

## License

GPL-3.0-only. The protocol layer reuses `@dsh-ai-providers/openai-compatible` (GPL-3.0-only).
