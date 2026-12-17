# dsh-sub2api

[中文](README.md) · English · [Changelog](CHANGELOG.md) · [Report an issue](https://github.com/pscly/dsh-sub2api/issues)

Connect [sub2api](https://github.com/Wei-Shaw/sub2api) to DeepSeek Harness. Check your model list, group multiplier, credit balance, recent usage and payment status. The default service is [sub.svpai.net](https://sub.svpai.net), operated by the author. A self-hosted gateway works too. For New API accounts use [dsh-apis](https://github.com/pscly/dsh-api).

## Install or upgrade

```sh
dsh plugin --profile web add dsh-sub2api@latest
```

Use your active profile in place of `web`. Restart that DSH process, open **Settings → dsh-sub2api** and verify the version. This guide covers 0.16.93 and later.

Run `dsh plugin --profile web list dsh-apis dsh-sub2api --depth 0` on an existing profile to check the installed versions. If the panel shows a different version, check which device, profile and running DSH process you are connected to.

**Multiple profiles on one machine?** You can inspect the [offline version checker](https://github.com/pscly/dsh-sub2api/blob/main/scripts/check-dsh-versions.mjs), save the raw file and run `node check-dsh-versions.mjs` with Node 22+. It reads local package manifests under `DSH_HOME/profiles` (default `~/.dsh/profiles`) without loading plugins or contacting a site. Profile names are hidden unless you add `--show-names`. Look for `legacy` first (before probe removal), then `titles` (earlier title defaults), `picker` (a stale chat model list after top-up) and `logout` (earlier sign-out handling). `baseline` checks the installed version only. Check `other`, `unverified` and `incomplete` manually. Repeat on each device and restart DSH.

**Still on an older version?** Some DSH installations use pnpm with a 24-hour release age check. During that window `@latest` may select the previous version. Keep the check enabled and retry after the waiting period. See the [latest release](https://github.com/pscly/dsh-sub2api/releases/latest) for the version and package checksum.

**Check every device and running process.** Automatic availability and context probes were removed in 0.16.90. Starting with 0.16.93 the plugin handles automatic session titles locally by default, disables automatic chat retries and leaves the host's default model unchanged on install. Existing selections remain under your control.

An upgrade can require a fresh sign-in if local records cannot confirm which site owns the old session. Check the domain and use your existing account. You do not need to register or pay again.

## First conversation

1. Verify the domain before entering credentials. The selected gateway receives sign-in and inference requests. Self-hosted users should configure their server first.
2. Sign in or explicitly select registration. Use the website for email verification, captcha, invitations or agreements. By default the plugin reuses or creates a key named `dsh`.
3. Check the balance and group rate. New accounts can start without credit. If needed, redeem a code or check the principal and estimated credit before opening checkout.
4. After delivery or redemption, use **去选模型** to see your available models. Pick a listed model under `sub2api` in the composer. Only set a default if you want it for future conversations. Existing chats may keep their previous selections.

![Account and balance with simulated data](https://raw.githubusercontent.com/pscly/dsh-sub2api/main/assets/screenshots/panel.png)

The screenshot uses a simulated account. Prices, models and balances come from your own site.

## Charges and payment

Sign-in, registration, synchronisation and diagnostics do not send inference probes. A catalogue entry alone cannot guarantee upstream availability. Chat, subsequent model calls after tools and context compaction may each incur a charge. Enabling `billableSessionTitles` or increasing `retries` may create extra requests. An interrupted request may already be billed. Check usage before trying again.

The amount paid, the credit deposited and the amount debited are separate. For example, a ¥10 payment might add 20 credits. A request with a base cost of 0.01 and a multiplier of 3 would deduct 0.03 credits. This is an illustration only. Check actual costs in the site's usage records. Do not multiply historical debits by today's group ratio. Usage can include other clients on the same account.

- Some sites block model listings at zero balance. A built-in `deepseek-flash` entry is a placeholder. Refresh the catalogue after credit arrives.
- Check an existing order before attempting a new one. Verify the amount and any revised quote.
- If you have paid, if confirmation is pending, or if delivery failed, **do not pay twice**. Retain the order number and time for private support. An expired link alone does not settle an order.
- The website may require a separate login. Check that it is the same account. The website link does not carry the gateway access token.

**More than one charge for one message?** A model may ask to read a file and answer after the tool returns. [Check the local steps and token counts](https://github.com/pscly/dsh-sub2api/blob/main/scripts/check-dsh-turn.md#check-one-conversation-offline) against site usage. Keep your original conversation file private.

## Troubleshooting

| Symptom | Check |
|---|---|
| Missing panel or 403 | Restart the correct profile and open an authenticated DSH page. Review proxy headers if hosted remotely. |
| Empty list or invalid key | Verify balance, subscription and key group before changing keys. |
| Missing model | Refresh the catalogue, select an available model and review the current default. |
| Context limit exceeded | Start a shorter conversation or adjust the window to the site's limit. |
| Interrupted response | Check recent requests in diagnostics and the account usage log before resending. |

When reporting unexpected usage, include the versions, timestamp and zone, model, token counts and debit. Keep email, credentials, payment links, orders, statements and prompts private.

## Self-hosting

Merge this entry into the active profile's `cordis.patch.yml`, restart and verify the domain. Only configure a compatible, trusted payment service. An empty `payBase` disables online checkout. Registration and redemption still use the gateway.

```yaml
- id: llm-sub2api
  config:
    apiBase: "https://relay.example.com"
    payBase: ""
    keyName: "dsh"
    keyGroup: ""
    retries: 0
    billableSessionTitles: false
```

`groupId` or `keyGroup` selects a group. `autoProvision: false` disables automatic key provisioning. Management calls use `controlTimeoutMs` (12000). Model and idle limits use `requestTimeoutMs` and `streamIdleTimeoutMs` (300000 each). Values are in milliseconds. Review [historical context limits](docs/context-windows.md) if the gateway does not publish its own.

Commands include `/sub2api status`, `/sub2api balance`, `/sub2api models`, `/sub2api models all` and `/sub2api recharge`. Read-only agent tools are `sub2api_status` and `sub2api_models`.

## Compatibility

The package declares Node `>=24.9` and DSH `>=0.2.1-rc.2 <0.3.0`. Meet the host's Node requirement as well. Web profiles were checked on 0.2.1-rc.2, 0.2.2-rc.1, 0.2.2-rc.5, 0.2.3-alpha.4, 0.3.0-rc.1 and 0.3.0-rc.3. On 0.2.1-rc.2, complete or dismiss the host's initial welcome dialog to open settings.

<details>
<summary>Selected changes affecting billing and sign-in</summary>

| Version | Change |
|---|---|
| 0.16.94 | Ask the original site to revoke the current refresh token on sign-out and flag unconfirmed requests |
| 0.16.93 | Local session titles, actual vs base cost, payment confirmation and account isolation |
| 0.16.92 | Consistent catalogue counts and recovery after funding |
| 0.16.91 | Latest request cache information |
| 0.16.90 | Removed availability and context probes |
| 0.16.89 | Distinguished missing cache data from zero hits |
| 0.16.85 | Grouped aliases and improved model ordering |
| 0.16.67 | Tool outputs and migration of legacy credentials |
| 0.16.36 | Clearer insufficient balance errors |
| 0.16.33 | Serialised concurrent sign-ins |
| 0.16.31 | Atomic panel settings writes |
| 0.16.30 | Protected reused keys from deletion |
| 0.16.29 | Distinguished incorrect, expired and redeemed codes |
</details>

[Privacy](docs/security.md) · [Signup credit](docs/signup-credit.md) · [Host compatibility](docs/host-constraints.md) · [Development](DEVELOPMENT.md) · [GPL-3.0-only](LICENSE)
