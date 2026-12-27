# Power monitor Worker

A standalone Cloudflare Worker written in strict TypeScript 7. One SQLite-backed Durable Object tracks one home and queues messages for one Telegram group. It accepts reports from any client implementing the heartbeat contract. All times use Europe/Kyiv with daylight saving changes.

## Development

Use Node.js 26.8.1 and pnpm 12.30.0. Run commands from this repository.

~~~powershell
pnpm install --frozen-lockfile
pnpm run check
~~~

The check command runs TypeScript, type-aware Oxlint, Oxfmt, Node tests, a Miniflare integration test with simulated Telegram delivery, and a Wrangler deployment dry run. Zed tasks and GitHub Actions use the same scripts. Run pnpm test, pnpm run format or pnpm run typecheck individually. Tests require no device or live secrets.

## Set up the group

1. Create a dedicated bot with [BotFather](https://t.me/BotFather) and keep its token private.
2. Add it to the group with permission to send messages. Send /start@YourBotUsername in that group.
3. In PowerShell, fetch the negative numeric group ID using a hidden prompt so the token stays out of shell history. An existing webhook or competing polling client can prevent lookup.

~~~powershell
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
~~~

4. Generate a random 32-byte device token in a password manager and store it as 64 lowercase hexadecimal characters. Use this same token for both `DEVICE_TOKEN` on the Worker and `cargo configure` on the device. Do not use the Telegram token as the device token.

## Deploy

Review the Worker name and custom domain in wrangler.jsonc first. Choose a unique name to avoid replacing an existing service, and make sure the domain zone is active on Cloudflare DNS in the same account. `workers_dev` and `preview_urls` are disabled so the Worker is only served on the configured custom domain.

~~~powershell
pnpm exec wrangler login
pnpm run deploy
pnpm exec wrangler secret put TELEGRAM_BOT_TOKEN
pnpm exec wrangler secret put TELEGRAM_CHAT_ID
pnpm exec wrangler secret put DEVICE_TOKEN
~~~

Each `wrangler secret put` command prompts interactively without writing values to source files or shell history. Keep credentials out of source files, chat and shell history. Give the device just the deployed hostname and device token. A token change requires updating the device too.

## Bot commands (Ukrainian)

All bot alerts and replies are sent in Ukrainian with `Europe/Kyiv` timestamps. When the bot is added to the configured group, it sends a welcome message with the available commands:

- `/status` — current power/connectivity status, last heartbeat time, and alarm threshold
- `/uptime` — how long the current online or offline state has lasted
- `/last` — last heartbeat time and the previous recorded outage gap
- `/info` — monitor configuration and notification queue count
- `/help` — command list and connectivity-loss caveat
- `/start` — welcome message and command overview

To enable interactive commands and welcome messages, add a `TELEGRAM_WEBHOOK_SECRET` secret (32–256 characters using `A-Z`, `a-z`, `0-9`, `_`, or `-`) to the Worker:

~~~powershell
pnpm exec wrangler secret put TELEGRAM_WEBHOOK_SECRET
~~~

Then register the Telegram webhook and command menu in PowerShell (hidden prompts keep secrets out of shell history):

~~~powershell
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
    allowed_updates = @("message", "my_chat_member")
  } | ConvertTo-Json
  Invoke-RestMethod -Method Post -Uri "https://api.telegram.org/bot$token/setWebhook" -ContentType "application/json; charset=utf-8" -Body $webhook
  $commands = @{
    commands = @(
      @{ command = "status"; description = "Поточний стан світла і зв'язку" },
      @{ command = "uptime"; description = "Скільки часу триває поточний стан" },
      @{ command = "last"; description = "Останній сигнал і попереднє відключення" },
      @{ command = "info"; description = "Налаштування та інформація про монітор" },
      @{ command = "help"; description = "Довідка та список команд" },
      @{ command = "start"; description = "Привітання та опис бота" }
    )
  } | ConvertTo-Json -Depth 4
  Invoke-RestMethod -Method Post -Uri "https://api.telegram.org/bot$token/setMyCommands" -ContentType "application/json; charset=utf-8" -Body ([Text.Encoding]::UTF8.GetBytes($commands))
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($tBstr)
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($sBstr)
  Remove-Variable token, secret -ErrorAction SilentlyContinue
}
~~~

`POST /telegram` returns `503` if `TELEGRAM_WEBHOOK_SECRET` is not configured, `401` on invalid secret header, and `400` on invalid JSON. Updates from other chats are ignored with `200` so home status is never leaked. `POST /heartbeat` does not depend on `TELEGRAM_WEBHOOK_SECRET`.

## Contract and alerts

Send an empty HTTPS POST to /heartbeat with an Authorization header containing Bearer, a space and the device token. The Worker returns 204 after recording a valid heartbeat, 401 for invalid authentication, 503 for missing configuration, 405 for other methods and 404 for other paths. A 204 does not guarantee Telegram delivery.

- The first accepted report starts monitoring and sends one online message. Send reports every 60 seconds.
- After three minutes of silence, the alarm sends a possible-outage message with the last report and detection threshold.
- The next heartbeat reports recovery and the gap between reports. Power loss, Wi-Fi, DNS, TLS or internet problems can produce the same gap. This is an estimate of connectivity loss.
- Delivery failures retry after at least a minute, respecting Telegram rate limits. A lost acknowledgement can duplicate a message. Overflow keeps the newest 64 messages and logs an error.

Verify live operation by disconnecting the reporting device for over three minutes and then restoring it. Check both timestamps and ensure routine reports stay quiet. Use pnpm exec wrangler tail for delivery errors.

State transitions and timestamps live in src/status.ts, command parsing and Ukrainian replies in src/commands.ts, Telegram transport in src/telegram.ts, and HTTP authentication, persistence and alarm handling in src/worker.ts. See the [Durable Object storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/) and [Telegram Bot API](https://core.telegram.org/bots/api).
