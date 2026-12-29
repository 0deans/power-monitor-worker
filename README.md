# Power monitor Worker

Cloudflare Worker (strict TypeScript 7, SQLite-backed Durable Object) that tracks home power/connectivity heartbeats and sends Ukrainian alerts and command replies to one Telegram group. All timestamps use `Europe/Kyiv` with DST.

## Architecture

- `src/index.ts` — HTTP routing (`/heartbeat`, `/telegram`), cron handler (`scheduled`), and Durable Object export
- `src/config/` — Valibot schemas for env/secrets (`env.ts`) and Kyiv quiet-hours helpers (`quiet-hours.ts`)
- `src/shared/time.ts` — `Europe/Kyiv` formatting and date-key math via `date-fns` and `@date-fns/tz`
- `src/monitor/` — pure heartbeat state machine (`state.ts`) and Ukrainian transition alert text (`messages.ts`)
- `src/outages/` — Valibot schemas (`schemas.ts`), shared HTTP client (`http.ts`), address→queue lookup (`address.ts`), YASNO/mirror parsers (`parsers.ts`), TTL cache (`cache.ts`), schedule matcher (`matcher.ts`), diffing (`diff.ts`), and Ukrainian messages (`messages.ts`)
- `src/bot/` — shared `BOT_COMMANDS` (`commands.ts`), argument parsers (`args.ts`), `@grammyjs/parse-mode` formatting helpers (`format.ts`), grammY bot (`bot.ts`), inline keyboards (`keyboards.ts`), command replies (`messages.ts`), and API sender with `GrammyError` backoff (`sender.ts`)
- `src/storage/` — validated SQLite record readers and `getMe` cache (`records.ts`), Durable Object `Home` coordinator (`home-do.ts`)
- `scripts/sync-telegram.ts` — deploy-time `setMyCommands` sync using grammY `Api` and `BOT_COMMANDS`

## Development

Requires Node.js `26.8.1` and pnpm `12.30.0` (configured via `packageManager` and `pnpm-workspace.yaml`, which denies `esbuild`/`workerd` build scripts). `.gitattributes` enforces LF line endings so `oxfmt --check` passes on Windows CI.

```powershell
pnpm install --frozen-lockfile
pnpm run check
```

| Script | Effect |
| --- | --- |
| `pnpm run typecheck` | TypeScript 7 check for `src/`, `test/`, and `scripts/` |
| `pnpm run lint` | Type-aware Oxlint with warnings denied |
| `pnpm run format` | Format `src/`, `test/`, and `scripts/` with Oxfmt |
| `pnpm test` | Vitest unit tests + Miniflare integration test (no live secrets or device) |
| `pnpm run bundle` | `wrangler deploy --dry-run` |
| `pnpm run sync:telegram` | Register `BOT_COMMANDS` via Telegram `setMyCommands` (requires `TELEGRAM_BOT_TOKEN` in env) |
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
| `SCHEDULE_ALERTS_ENABLED` | Optional kill switch (`false`, `0`, `off` disables) | Overrides `/alerts` toggle to disable automatic schedule-change alerts |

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
| Deploy command | `pnpm run deploy && pnpm run sync:telegram` |
| Build variables and secrets | Add `TELEGRAM_BOT_TOKEN` as an encrypted build secret (build commands cannot read runtime secrets) |
| Enable Preview builds | OFF |
| Protect with Cloudflare Access | OFF (device authenticates via bearer token) |

When `pnpm run sync:telegram` runs after `wrangler deploy`, it pushes `BOT_COMMANDS` from `src/bot/commands.ts` to Telegram's `setMyCommands`. If Telegram rejects the call (or `TELEGRAM_BOT_TOKEN` is missing), the script exits non-zero so the deploy fails visibly.

### Register Telegram webhook (one-time)

Run once after deploying and setting `TELEGRAM_WEBHOOK_SECRET` (command menu syncing is handled automatically on every deploy by `pnpm run sync:telegram`):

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
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($tBstr)
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($sBstr)
  Remove-Variable token, secret -ErrorAction SilentlyContinue
}
```

The call should return `ok: True`. To sync commands manually from a shell, pass `TELEGRAM_BOT_TOKEN` and run `pnpm run sync:telegram`.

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
- **Schedule changes (`*/15 * * * *`)**: checks YASNO every 15 minutes and sends one combined Ukrainian alert when today/tomorrow schedules appear, change, enter/leave emergency mode, are cancelled, or change queue. Initial today baseline (except emergency), `WaitingForSchedule`, empty `ScheduleApplies` placeholders, `updatedOn`-only bumps, and mirror fallback fetches do not alert. During **schedule quiet hours** (default `22:00 → 06:00` Kyiv time, independent of power alerts), changes are deferred and sent once when quiet hours end while `/schedule` stays live. Disable anytime via `/alerts off` (or the inline button) or `SCHEDULE_ALERTS_ENABLED=false`.
- **Power alert quiet hours**: independent from schedule quiet hours and **disabled by default** (no restrictions). When enabled via `/quiet power`, power outage/recovery/startup alerts still deliver immediately with `disable_notification: true` (silent).
- **Retries & backlog**: failed Telegram deliveries retry after at least 60 s (respecting `retry_after`). A lost acknowledgement can duplicate a message. Backlog overflow keeps the newest 64 messages and logs an error.

| Command | Output |
| --- | --- |
| `/status` | Current state, last heartbeat age, queued alert count (if non-zero) |
| `/schedule` | Daily outage schedule with `Вчора / Сьогодні / Завтра` buttons (or `/schedule вчора` / `/schedule завтра`) |
| `/alerts` | Toggle automatic schedule-change alerts (`on`/`off`, `увімк`/`вимк`, or inline button) |
| `/quiet` | Configure independent quiet hours for `schedule` (default `22:00 → 06:00`, deferred) and `power` (default off, silent). Examples: `/quiet schedule 23:00-07:00`, `/quiet schedule off`, `/quiet power 22:00-06:00`, `/quiet power off` |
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
