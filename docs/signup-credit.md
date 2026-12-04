# 让新用户注册后能立刻试用

插件本身不产生额度：**给不给、给多少，是站点运营方的决定**。这一页只讲怎么做，
以及两种做法各自的影响面。

先说结论：**优惠码是有界的那一种，注册直送是无界的那一种。** 先做前者。

---

## 现状（2026-12-04 实测）

| 项 | 值 |
|---|---|
| `auth_source_default_email_grant_on_signup` | `false`（注册不送额度） |
| `promo_code_enabled` | `true`（可以用优惠码） |
| 网关上的优惠码 | **0 个** |
| 账号总数 | 136 |
| 余额为 0 的账号 | **80**（另有 50 个余额为正） |
| 近 7 天新注册 | 29 人 |

超过一半的账号余额为 0，而余额为 0 时 `/v1/models` 和对话都会被拒
（`INSUFFICIENT_BALANCE`）。这就解释了「注册了但没用」——不是插件引导不够，是**没有额度就
什么都试不了**。

（以上数字取自 2026-12-04 的 `sub2api` 库，`select count(*) from users where balance=0`。）

---

## 做法 A：优惠码（有界，推荐先做）

插件已经支持：登录面板的输入框里填码，注册时随请求发出（`promo_code` 字段）。
整条链路我在 2026-12-04 用 `bonus_amount = 0` 的临时码验证过——网关接受了，并在
`promo_code_usages` 记录了一行。**所以只差一个真正的码。**

建码（把金额换成你要给的数）：

```sql
insert into promo_codes (code, bonus_amount, max_uses, status, notes)
values ('WELCOME-DSH', 1.00, 200, 'active', 'dsh 插件推广：注册赠 1 元');
```

要点：

- `max_uses` 是**花费上限**。`1.00 × 200 = 200 元`，用完自动停止。
- `expires_at` 留空表示不过期；想设窗口就填一个时间。
- 码要发出去才有用：README、插件面板的提示语、你在群里发的消息。
- 用户在面板里**手动填**才生效——插件不会替你猜。

验证它真的能用：

```sql
select code, bonus_amount, max_uses, used_count, status from promo_codes;
```

`used_count` 会随着注册增长。

---

## 做法 B：注册直送（无界，想清楚再开）

一行开关注释掉，所有邮箱注册都会自动到账，用户不用填码：

```sql
update settings set value = 'true'
where key = 'auth_source_default_email_grant_on_signup';
```

还需要设置赠送金额（键名以站点实际为准）：

```sql
select key, value from settings where key like '%grant%';
```

影响面：

- **无上限**。有人批量注册就能批量领，是多花多少钱取决于注册量。
- 优点是不需要运营动作，用户也不会忘记填码。

---

## 两者怎么选

| | 优惠码 | 注册直送 |
|---|---|---|
| 花费上限 | 有（`max_uses × bonus_amount`） | 无 |
| 用户要做什么 | 手动填码一次 | 什么都不用 |
| 转化漏斗 | 少一层 | 少两层 |
| 适合 | 先试水、看转化 | 已经确认要放开 |

**建议顺序**：先用优惠码跑一周，看「注册 → 用模型」这一步的转化变化；如果明显变好，
再考虑开注册直送。

---

## 插件这边还要做什么

不需要改代码。已确认：

- 面板有输入框，注册时把码带上（`lib/client.js` → `/auth` 的 `promoCode`）
- 路由把它传给 `api.register` 的 `promo_code`
- 兑换码是**另一条**路径（`/api/v1/redeem`），已经分开

唯一值得做的是**把码写进引导文案**，让用户在填之前就知道有这回事。那需要先把码定下来。
