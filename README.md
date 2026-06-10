# telegram-droid-bot

A Telegram bot that bridges Telegram chats to the Factory Droid CLI, with a small scheduled-reminder subsystem.

## What it does

- Receives Telegram messages (DMs and group chats) and forwards them to a Factory Droid CLI invocation.
- Supports multiple models (custom: `minimax`, `glm-4.7`, `glm-5.1`, `xfyun` and built-ins: `claude-opus-4-6`, `claude-sonnet-4-6`, `gpt-5.4`, `gpt-5.3-codex`, `gemini-3.1-pro-preview`, `kimi-k2.5`, etc.).
- Per-chat session persistence (model, autonomy level, spec/mission flags, reasoning effort) in `sessions.json`.
- Scheduled reminders (one-off, daily, weekly, monthly) via `remind-cli.js`, persisted in `reminders.json`.
- Group chat routing: each group chat ID maps to a different working directory (CWD) for Droid, e.g. a "family" group runs in the family workspace while DMs use a personal workspace.

## Files

- `index.js` — main bot entry, Telegraf handlers and Droid subprocess runner.
- `remind-cli.js` — CLI used by Droid to add/list/delete reminders. Supports `--json` output for machine-readable responses.
- `sessions.json` — runtime per-chat session state. (Sanitized placeholders in this public copy.)
- `reminders.json` — runtime reminder list. (Sanitized placeholders in this public copy.)
- `index.js.bak`, `index.js.bak2` — older snapshots of `index.js` kept for reference.

## Environment variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `TELEGRAM_BOT_TOKEN` | yes | — | Bot token from BotFather. |
| `ALLOWED_USERS` | no | (all) | Comma-separated Telegram user IDs allowed to interact with the bot. |
| `DEFAULT_REMINDER_USER` | no | — | Telegram user ID used as default for `/remind` when invoked outside a private chat. |
| `DROID_MODEL` | no | `custom:minimax-m2.7` | Default Droid model for new sessions. |
| `DROID_PATH` | no | `/root/.local/bin/droid` | Path to the Droid CLI binary. |
| `DROID_CWD` | no | `/root/Peter工作空间` | Working directory Droid runs in for DMs. |
| `DROID_TIMEOUT` | no | `300000` | Subprocess timeout in milliseconds. |

The subprocess also gets a sanitized `PATH` and `HOME` injected via `DROID_ENV`.

## Group chat routing

Edit `GROUP_CONFIGS` near the top of `index.js`:

```js
const GROUP_CONFIGS = {
  '<GROUP_CHAT_ID_SHORT>': { cwd: '<GROUP_CWD>', label: '家庭' },
  '<GROUP_CHAT_ID>':       { cwd: '<GROUP_CWD>', label: '家庭' },
};
```

Each entry maps a Telegram group chat ID (string) to the CWD Droid should use for that group, plus a short label shown in logs.

## Running

```bash
npm install
TELEGRAM_BOT_TOKEN=... npm start
```

The reminder CLI is invoked by Droid itself via the `Execute` tool, but you can also call it directly:

```bash
node remind-cli.js add --chat <CHAT_ID> --time "2026-06-15 08:00" --text "..." --type once
node remind-cli.js list --chat <CHAT_ID>
node remind-cli.js delete --id <REMINDER_ID>
```

Add `--json` to any subcommand for machine-readable output.

## Privacy

The committed `sessions.json` and `reminders.json` are sanitized — real Telegram chat IDs, session UUIDs, and personal reminder text are replaced with placeholders such as `<CHAT_ID>`, `<GROUP_CHAT_ID>`, `<SESSION_ID>`, `<REMINDER_TEXT>`, `<DATE>`. Replace them with your own values before running. The bot reads its token from `TELEGRAM_BOT_TOKEN` and never commits a real one.
