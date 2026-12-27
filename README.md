# Power monitor Worker

Cloudflare Worker (strict TypeScript 7, SQLite-backed Durable Object) that tracks home power/connectivity heartbeats and sends Ukrainian alerts and command replies to one Telegram group. All timestamps use `Europe/Kyiv` with DST.

## Architecture

- `src/worker.ts` — HTTP routing (`/heartbeat`, `/telegram`), constant-time secret verification, Durable Object `Home` (storage + alarm scheduling + outage cache)
- `src/status.ts` — state transitions, compact `Europe/Kyiv` formatting, duration formatting, Ukrainian alert text
- `src/outage.ts` — dynamic YASNO address→queue lookup, schedule fetch/cache (optional HTTPS mirror fallback), outage/recovery matching, `/schedule` rendering
- `src/commands.ts` — Telegram update parser (type guards, inline button callbacks), welcome message, Ukrainian command replies
- `src/telegram.ts` — `sendMessage`, `editMessageText`, `answerCallbackQuery` transport (8 s timeout) and rate-limit retry backoff

## Development

Requires Node.js `26.8.1` and pnpm `12.30.0` (configured via `packageManager` and `pnpm-workspace.yaml`, which denies `esbuild`/`workerd` build scripts). `.gitattributes` enforces LF line endings so `oxfmt --check` passes on Windows CI.

```powershell
pnpm install --frozen-lockfile
pnpm run check
```

| Script | Effect |
| --- | --- |
| `pnpm run typecheck` | TypeScript 7 check for `src/` and `test/` |
| `pnpm run lint` | Type-aware Oxlint with warnings denied |
| `pnpm run format` | Format `src/` and `test/` with Oxfmt |
| `pnpm test` | Unit tests + Miniflare integration test (no live secrets or device) |
| `pnpm run bundle` | `wrangler deploy --dry-run` |
| `pnpm run check` | Runs typecheck, lint, format check, tests, and bundle |
| `pnpm run dev` | Local Wrangler dev server |
| `pnpm run deploy` | Deploy with Wrangler |

## Secrets

Set all secrets in Cloudflare (**Settings → Variables and Secrets** as **Secret**) or via `pnpm exec wrangler secret put <NAME>`. Never store secrets in code, chat, or shell history.

| Secret | Format | Used by |
| --- | --- | --- |
| `TELEGRAM_BOT_TOKEN` | Token from `@BotFather` | `/heartbeat` alerts, `/telegram` replies |
| `TELEGRAM_CHAT_ID` | Negative numeric group ID (`^-[0-9]+$`) | `/heartbeat` alerts, `/telegram` replies |
| `DEVICE_TOKEN` | 64 lowercase hex chars (`^[a-f0-9]{64}$`) | `/heartbeat` auth (same value on device) |
| `TELEGRAM_WEBHOOK_SECRET` | 32–256 chars (`^[A-Za-z0-9_-]{32,256}$`) | `/telegram` webhook auth (optional for `/heartbeat`) |
| `OUTAGE_REGION_ID` | Numeric region ID from YASNO `addresses/v2/regions` | Dynamic queue lookup & `/schedule` (required for feature; keep as Secret) |
| `OUTAGE_DSO_ID` | Numeric DSO ID from YASNO `addresses/v2/regions` | Dynamic queue lookup & `/schedule` (required for feature; keep as Secret) |
| `OUTAGE_STREET` | Street name as listed in YASNO (e.g. `вул. ...`) | Dynamic queue lookup & `/schedule` (required for feature; keep as Secret) |
| `OUTAGE_HOUSE` | House number (e.g. `12А`) | Dynamic queue lookup & `/schedule` (required for feature; keep as Secret) |
| `OUTAGE_MIRROR_URL` | Optional HTTPS fallback JSON mirror URL | Used only if YASNO schedule fetch fails |

Generate a 32-byte random hex value for `DEVICE_TOKEN` or `TELEGRAM_WEBHOOK_SECRET`:

```powershell
$bytes = New-Object byte[] 32
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
($bytes | ForEach-Object { $_.ToString("x2") }) -join ""
```

## Telegram setup

1. Create a bot in [BotFather](https://t.me/BotFather) and copy its token (`TELEGRAM_BOT_TOKEN`).
2. Add the bot to your target group with permission to send messages, then send `/start@YourBotUsername` in that group.
3. Fetch the group's negative numeric ID (hidden prompt; clears token afterward):

```powershell
$secure = Read-Host "TELEGRAM_BOT_TOKEN" -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
  $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  $updates = Invoke-RestMethod "https://api.telegram.org/bot$token/getUpdates"
  $updates.result | ForEach-Object {
    $msg = if ($_.message) { $_.message } elseif ($_.channel_post) { $_.channel_post } else { $_.my_chat_member }
    if ($msg -and $msg.chat) {
      [pscustomobject]@{ Id = $msg.chat.id; Type = $msg.chat.type; Title = $msg.chat.title }
    }
  } | Format-Table -AutoSize
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  Remove-Variable token -ErrorAction SilentlyContinue
}
```

If `result` is empty, check `getWebhookInfo` (an active webhook disables `getUpdates`) and send `/start@YourBotUsername` again. If a basic group is later upgraded to a supergroup, its ID changes to `-100...` and `TELEGRAM_CHAT_ID` must be updated.

## Deploy

[wrangler.jsonc](wrangler.jsonc) binds the Worker (`home-power-monitor`) exclusively to its configured custom domain (`workers_dev: false`, `preview_urls: false`). The domain zone must be active on Cloudflare DNS in the same account with no conflicting DNS record for that subdomain.

### CLI deploy

```powershell
pnpm exec wrangler login
pnpm run deploy
pnpm exec wrangler secret put TELEGRAM_BOT_TOKEN
pnpm exec wrangler secret put TELEGRAM_CHAT_ID
pnpm exec wrangler secret put DEVICE_TOKEN
pnpm exec wrangler secret put TELEGRAM_WEBHOOK_SECRET
```

### Cloudflare Workers Builds (Git)

| Field | Value |
| --- | --- |
| Project name | `home-power-monitor` (must match `wrangler.jsonc`) |
| Build command | *(blank)* |
| Deploy command | `pnpm run deploy` |
| Enable Preview builds | OFF |
| Protect with Cloudflare Access | OFF (device authenticates via bearer token) |

### Register Telegram webhook and command menu

Run after deploying and setting `TELEGRAM_WEBHOOK_SECRET`:

```powershell
$tokenSecure = Read-Host "TELEGRAM_BOT_TOKEN" -AsSecureString
$secretSecure = Read-Host "TELEGRAM_WEBHOOK_SECRET" -AsSecureString
$tBstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($tokenSecure)
$sBstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secretSecure)
try {
  $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($tBstr)
  $secret = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($sBstr)
  $webhook = @{
    url = "https://<your-domain>/telegram"
    secret_token = $secret
    allowed_updates = @("message", "my_chat_member", "callback_query")
  } | ConvertTo-Json
  Invoke-RestMethod -Method Post -Uri "https://api.telegram.org/bot$token/setWebhook" -ContentType "application/json; charset=utf-8" -Body $webhook
  $commands = @{
    commands = @(
      @{ command = "status"; description = "Чи є зараз світло" },
      @{ command = "schedule"; description = "Графік відключень" },
      @{ command = "uptime"; description = "Скільки триває поточний стан" },
      @{ command = "last"; description = "Останнє відключення" },
      @{ command = "info"; description = "Налаштування бота" },
      @{ command = "help"; description = "Список команд" },
      @{ command = "start"; description = "Про бота" }
    )
  } | ConvertTo-Json -Depth 4
  Invoke-RestMethod -Method Post -Uri "https://api.telegram.org/bot$token/setMyCommands" -ContentType "application/json; charset=utf-8" -Body ([Text.Encoding]::UTF8.GetBytes($commands))
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($tBstr)
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($sBstr)
  Remove-Variable token, secret -ErrorAction SilentlyContinue
}
```

Both calls should return `ok: True`.

## HTTP contract

| Endpoint | Method | Auth | Responses |
| --- | --- | --- | --- |
| `/heartbeat` | `POST` | `Authorization: Bearer <DEVICE_TOKEN>` | `204` recorded, `401` bad token, `503` missing core secrets, `405` other method |
| `/telegram` | `POST` | `X-Telegram-Bot-Api-Secret-Token: <TELEGRAM_WEBHOOK_SECRET>` | `200` handled/ignored, `400` invalid JSON, `401` bad secret, `503` missing webhook config, `405` other method |
| Any other path | Any | — | `404` |

`204` confirms the heartbeat was persisted, not that Telegram accepted the alert.

## Alerts and commands

All messages are in Ukrainian with `Europe/Kyiv` timestamps.

- **First heartbeat**: sends one startup message (`🟢 Світло є` / `Монітор запущено · DD.MM HH:MM`). Send heartbeats every 60 s.
- **After 3 minutes of silence**: sends one outage alert (`🔴 Світла немає` / `Останній сигнал: DD.MM HH:MM`). Power, Wi-Fi, DNS, TLS, and internet failures all produce the same gap.
- **Recovery heartbeat**: sends `🟢 Світло з'явилося` with the outage duration and timestamp, and updates `lastOutage`.
- **Retries & backlog**: failed Telegram deliveries retry after at least 60 s (respecting `retry_after`). A lost acknowledgement can duplicate a message. Backlog overflow keeps the newest 64 messages and logs an error.

| Command | Output |
| --- | --- |
| `/status` | Current state, last heartbeat age, queued alert count (if non-zero) |
| `/schedule` | Daily outage schedule with `Вчора / Сьогодні / Завтра` buttons (or `/schedule вчора` / `/schedule завтра`) |
| `/uptime` | Duration of current online/offline state |
| `/last` | Last recorded outage interval and duration |
| `/info` | Monitor settings, Kyiv time, and queue size (only when non-zero) |
| `/help` | Command list |
| `/start` | Welcome message and command list |

When added to `TELEGRAM_CHAT_ID` (`my_chat_member`: `left`/`kicked` → `member`/`administrator`), the bot posts the welcome message once. Admin promotions do not re-trigger it. Updates from **any other chat** (including private DMs) are silently ignored with `200`. Optionally disable **Allow Groups** in `@BotFather` → **Bot Settings** to block adding the bot to new groups (existing membership remains).

## Operations

- Inspect delivery errors live: `pnpm exec wrangler tail`
- Verify outages by disconnecting the reporting device for over 3 minutes, then reconnecting and confirming both alerts and timestamps in the group.
- Rotating `DEVICE_TOKEN` requires updating the device as well. Rotating `TELEGRAM_WEBHOOK_SECRET` requires re-running `setWebhook`.

References: [Durable Object SQLite storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/) · [Telegram Bot API](https://core.telegram.org/bots/api)
