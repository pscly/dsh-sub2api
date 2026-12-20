# dsh-sub2api

[中文](README.md) · English · [Changelog](CHANGELOG.md) · [Report an issue](https://github.com/pscly/dsh-sub2api/issues)

Connect [sub2api](https://github.com/Wei-Shaw/sub2api) to DeepSeek Harness. Check your model list, group multiplier, credit balance, recent usage and payment status. The default service is [sub.svpai.net](https://sub.svpai.net), operated by the author. A self-hosted gateway works too. For New API accounts use [dsh-apis](https://github.com/pscly/dsh-api).

## Install or upgrade

```sh
dsh plugin --profile web add dsh-sub2api@latest
```

Use your active profile in place of `web`. Restart that DSH process, open **Settings → dsh-sub2api** and verify the version. The current release is 0.16.102.

**Reload every open DSH tab after upgrading.** An older tab may be unable to submit an action because it lacks the current sign-in identifier. If asked to refresh the panel, check which account is active. If a payment, redemption or key change was interrupted, verify the result on the original account before trying again.

**Which model is active?** Check the name in the composer. DSH may save the default for new conversations a little later. Open panels follow that change. Selecting a model sends no test message. Verify the model and site pricing before sending a message.

**Changing accounts?** Wait for active tools and replies to finish. Switching the login, key or site during a DSH turn stops the automatic follow-up on supported hosts. Earlier requests may still be billed. Refresh other tabs, confirm the active account and start a new conversation to avoid sending previous messages. Use separate DSH profiles for independent logins.

With focus on a panel tab, use the left and right arrows to switch tabs or Home and End to jump to either end. The browser remembers the last dismissed announcement as a local digest of the site, account ID and announcement ID. If an ID, secure hashing or storage is unavailable, closing the notice hides it for the current panel only.

Run `dsh plugin --profile web list dsh-apis dsh-sub2api --depth 0` on an existing profile to check the installed versions. If the panel shows a different version, check which device, profile and running DSH process you are connected to.

If the DSH welcome prompt appears, close it and open Settings from the bottom menu or avatar in the sidebar. On a narrow screen, swipe left across the settings tabs to reach dsh-sub2api.

**Multiple profiles on one machine?** You can inspect the [offline version checker](https://github.com/pscly/dsh-sub2api/blob/main/scripts/check-dsh-versions.mjs), save the raw file and run `node check-dsh-versions.mjs` with Node 22+. It reads local package manifests under `DSH_HOME/profiles` (default `~/.dsh/profiles`) without loading plugins or contacting a site. Profile names are hidden unless you add `--show-names`. Look for `legacy` first (before probe removal), then `titles` (earlier title defaults), `picker` (a stale chat model list after top-up), `logout` (earlier sign-out handling), `account` (stale tabs can mix up usage after an account switch), `timeout` (a partial response can leave the panel waiting), `checkout` (payment links may remain usable after a connection loss or account change), `pricing` (missing quotes after top-up), `group` (the active key group is unclear), `context` (a family estimate may look measured) and `reassigned` (stale catalog or rate after a site-side group change). `view` means a tab may keep displaying the previous account after a new sign-in. `baseline` checks the installed version only. Check `other`, `unverified` and `incomplete` manually. Repeat on each device and restart DSH.

**Still on an older version?** Some DSH installations use pnpm with a 24-hour release age check. During that window `@latest` may select the previous version. Keep the check enabled and retry after the waiting period. See the [latest release](https://github.com/pscly/dsh-sub2api/releases/latest) for the version and package checksum. If you see `ERR_PNPM_NO_MATCHING_VERSION`, check whether your package mirror lists that version. Keep your plugin and account in place.

For an immediate fix, verify the release and its checksum first. Run `dsh plugin --profile web add dsh-sub2api@0.16.102 --save-exact` to pin this release. Specify a newer version explicitly for future upgrades. Restart the profile and confirm the panel version.

**Check every device and running process.** Automatic availability and context probes were removed in 0.16.90. Starting with 0.16.93 the plugin handles automatic session titles locally by default, disables automatic chat retries and leaves the host's default model unchanged on install. Existing selections remain under your control.

An upgrade can require a fresh sign-in if local records cannot confirm which site owns the old session. Check the domain and use your existing account. You do not need to register or pay again.

## Does viewing a context window use credit?

Opening the model list does not call a model. **Built-in (内置)** refers to a historical record for the same model and site. **History (历史)** comes from old local measurements. **Reference (参考)** covers estimates from related models, other sites or public registries. For example, `deepseek-flash-poxian` can inherit a family estimate. Confirm current limits with your provider.

## Missing a model on the same account?

Check the active key group under **Keys and account (密钥与账户)**. `sub2api` is the provider name. Run **Diagnostics (诊断)** to compare the group with your sign-in configuration and check how many aliases were merged. Neither check sends a model request.

- Reset filters and sync the catalog. If the site refuses access, verify your key, credit and permissions. If sync succeeds and a model is still missing, check the group. A top-up will not change groups. Keep your working key while you investigate.
- Upgrades can preserve an active session with an older key. The bundle and direct public installs request `-用户-` by default. Signing in again can select or create a key in the configured group while retaining the working key from the old group. Check rates and model availability before switching.
- If an operator changes a group while keeping the same key, reopen the account tab or run diagnostics and sync the models. Verify both model availability and pricing before continuing existing chats. Repeat on every device. A confirmed group change clears the previous catalog and rate, even if the new group refuses the catalog request.
- For `poxian` on the public gateway, compare the active group with `-用户-`. Sync the catalog, clear filters and check which models are visible. Verify any existing conversations and default models before changing groups. Avoid rotating keys to test access.
- The picker groups related names. Conversations using `deepseek/deepseek-v4.1-flash` retain that exact ID. Switching to `deepseek-v4.1-flash` can change the cost. Compare the complete model ID in the usage record, even if the group multipliers match.
- Masked keys and partial lists can prevent verification. Check the group on the site. Keep key values private.

## First conversation

1. Verify the domain before entering credentials. The selected gateway receives sign-in and inference requests. Self-hosted users should configure their server first.
2. Sign in or explicitly select registration. Use the website for email verification, captcha, invitations or agreements. By default the plugin reuses or creates a key named `dsh`.
3. Check the balance and group rate. New accounts can start without credit. If needed, redeem a code or check the principal and estimated credit before opening checkout.
4. After delivery or redemption, choose **去选模型**. Choose a visible model. Check the site and pricing, then select **确认并回到对话**. This switches the current chat without sending a message. If the action is unavailable, choose a model under `sub2api` in the chat composer.

**Which chats change?** On the DSH versions tested, both the plugin switch and the native composer also remember your choice for new chats. Use the separate default action to change future conversations only.

![Account and balance with simulated data](https://cdn.jsdelivr.net/npm/dsh-sub2api@0.16.95/assets/screenshots/panel.png)

The screenshot uses a simulated account. Prices, models and balances come from your own site. [Open the screenshot](https://github.com/pscly/dsh-sub2api/blob/main/assets/screenshots/panel.png)

## Charges and payment

Sign-in, registration, synchronisation and diagnostics do not send inference probes. A catalogue entry alone cannot guarantee upstream availability. Chat, subsequent model calls after tools and context compaction may each incur a charge. Enabling `billableSessionTitles` or increasing `retries` may create extra requests. An interrupted request may already be billed. Check usage before trying again.

The amount paid, the credit deposited and the amount debited are separate. For example, a ¥10 payment might add 20 credits. A request with a base cost of 0.01 and a multiplier of 3 would deduct 0.03 credits. This is an illustration only. Check actual costs in the site's usage records. Do not multiply historical debits by today's group ratio. Usage can include other clients on the same account.

- Some sites block model listings at zero balance. A built-in `deepseek-flash` entry is a placeholder. Refresh the catalogue after credit arrives.
- **Waiting for the checkout link?** Starting in 0.16.98, the plugin checks the account, payment site and order before opening or copying the link. If the status check fails, review your balance and order history, then check the original order again when online. Do not pay twice. Close old checkout tabs before changing accounts and keep payment links private.
- **Changed account or site during checkout?** Starting in 0.16.97 the panel hides old payment details on detection. Refresh the panel, verify your site and account, then open the recharge tab when ready. If you already paid, check the order and balance on the original account.
- Since 0.16.97, switching tabs within the same page keeps the reminder to verify the original order. After a full page reload, check your account on the site before submitting again.
- Since 0.16.96, a lost checkout response triggers one read-only check. Verify the original order number and amount due. If no order appears, check again or sign in to the same account on the site. Return to the form only after confirming you have not paid.
- Check an existing order before attempting a new one. Verify the amount and any revised quote.
- Two tabs on the same signed-in DSH instance can confirm a delivered order for two minutes after the first confirmation. After a restart, account change or longer delay, check the original order on the site.
- If you have paid, if confirmation is pending, or if delivery failed, **do not pay twice**. Retain the order number and time for private support. An expired link alone does not settle an order.
- The website may require a separate login. Check that it is the same account. The website link does not carry the gateway access token.

**Several models in a minute?** Open **密钥与账户 → 近期用量**. The panel checks up to 100 records on the page and highlights the latest minute with non-streaming usage across at least eight distinct models. Other clients can appear here. This sample cannot identify the source or establish a full charge. Refresh older tabs after switching accounts.

**Usage after closing the browser?** Stop the old DSH process. A background process may keep running after its tab is closed. If the offline check reports `legacy`, compare the installed version with the following ranges. Avoid reproducing charges by restarting an old version.

- Versions 0.9.0 through 0.16.87 could probe models in the background, often at 15- or 20-minute intervals. Starting with 0.16.21 a key obtained during sign-in or registration could also prompt an immediate check.
- Versions 0.16.88 and 0.16.89 cached successful checks for 72 hours. Failed checks, new models and forced checks could still cause requests.
- Manual context measurement appeared in 0.7.0 and availability checks on refresh in 0.8.0. Both were removed along with scheduled checks in 0.16.90. Treat timing and version as clues and verify charges against the site's usage records.

**Check usage after a timeout.** Automatic retries are off by default. Even with `retries` enabled, the plugin stops on recognized cancellations, timeouts and HTTP 408, 504 or 524. Other failures such as HTTP 429 and 502 may still trigger an opted-in retry before the first output. The site may have processed the original request and may charge for another attempt.

**Compare this DSH process with your bill.** In usage history, expand up to eight completed attempts for the current account. Compare the local time and model with the site's records. A tool result, context compaction, automatic review or timeline report can trigger another request. Unknown purposes are grouped under Other. An attempt can fail, stop early or be retried. Only the site can confirm a charge. These local records reset on a restart or account change.

**More than one charge for one message?** A model may ask to read a file and answer after the tool returns. [Check the local steps and token counts](https://github.com/pscly/dsh-sub2api/blob/main/scripts/check-dsh-turn.md#check-one-conversation-offline) against site usage. Keep your original conversation file private.

## Troubleshooting

| Symptom | Check |
|---|---|
| Missing panel or 403 | Restart the correct profile and open an authenticated DSH page. Review proxy headers if hosted remotely. |
| Key has no group | Confirm access to the group at your site before syncing models. Adding funds leaves the group unchanged. |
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

`groupId` or `keyGroup` selects a group. If your server lacks `-用户-`, specify a group on your server, or clear `groupId` and set `keyGroup` to `""` for automatic selection. An unverified group name stops provisioning. `autoProvision: false` disables automatic key provisioning. Management calls use `controlTimeoutMs` (12000). Model and idle limits use `requestTimeoutMs` and `streamIdleTimeoutMs` (300000 each). Values are in milliseconds. Review [historical context limits](docs/context-windows.md) if the gateway does not publish its own.

Commands include `/sub2api status`, `/sub2api balance`, `/sub2api models`, `/sub2api models all` and `/sub2api recharge`. Read-only agent tools are `sub2api_status` and `sub2api_models`.

## Compatibility

The package declares Node `>=24.9` and DSH `>=0.2.1-rc.2 <0.3.0`. Meet the host's Node requirement as well. Web profiles were checked on 0.2.1-rc.2, 0.2.2-rc.1, 0.2.2-rc.5, 0.2.3-alpha.4, 0.3.0-rc.1, 0.3.0-rc.2 and 0.3.0-rc.3. On 0.2.1-rc.2, complete or dismiss the host's initial welcome dialog to open settings.

<details>
<summary>Selected changes affecting billing and sign-in</summary>

| Version | Change |
|---|---|
| 0.16.102 | Follow model changes, hide old account forms on a new login and fix DSH dependency conflicts. |
| 0.16.101 | Recheck models and rates after the site changes a key’s group. Ignore stale diagnostics and model choices. |
| 0.16.100 | Preserve valid keys across group changes, clear stale catalogs and clarify alias pricing and capacity sources |
| 0.16.99 | Check the active key group, sign-in preferences and merged aliases |
| 0.16.98 | Verify the account and order before opening or copying a payment link |
| 0.16.97 | Hide stale checkout details until a fresh status is available and check incomplete order confirmations |
| 0.16.96 | Recover an interrupted checkout and bound the wait for response bodies |
| 0.16.95 | Confirm the current chat model from settings, review usage clusters and refresh stale tabs after account changes |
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

[Privacy](docs/security.md) · [Signup credit](docs/signup-credit.md) · [Host compatibility](docs/host-constraints.md) · [GPL-3.0-only](LICENSE)

## Development and offline testing

The source repository includes `DEVELOPMENT.md` and the test suite. With dependencies available and the local host linked, use a separate `HOME` and `DSH_HOME` for `npm test` and `npm run check:pack`. The full `npm run check:all` also visits external links.
