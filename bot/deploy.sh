#!/usr/bin/env bash
# Builds the bot and installs it on the VPS (ssh alias vps-atrt, override with BOT_HOST). The token is not part of this:
# it lives only in /home/ubuntu/.config/oasa-bus-bot/env on the VPS (TELEGRAM_TOKEN=..., mode 600).
# APNs for the iPhone app (web#82) is off until that file also has APNS_KEY_ID, APNS_TEAM_ID and
# APNS_KEY_PATH=/home/ubuntu/.config/oasa-bus-bot/AuthKey_<key id>.p8 (the .p8 copied there by hand, mode 600).
set -euo pipefail
BOT_HOST="${BOT_HOST:-vps-atrt}"
cd "$(dirname "$0")/.."
bun run bot:build
ssh "$BOT_HOST" 'mkdir -p ~/oasa-bus-bot ~/.local/state/oasa-bus-bot ~/.config/oasa-bus-bot && chmod 700 ~/.config/oasa-bus-bot'
scp -q dist-bot/oasa-bus-bot.mjs "$BOT_HOST:oasa-bus-bot/oasa-bus-bot.mjs"
scp -q bot/oasa-bus-bot.service "$BOT_HOST:oasa-bus-bot/oasa-bus-bot.service"
ssh "$BOT_HOST" 'sudo install -m 644 ~/oasa-bus-bot/oasa-bus-bot.service /etc/systemd/system/ && sudo systemctl daemon-reload &&
  sudo systemctl enable oasa-bus-bot >/dev/null 2>&1; if [ -f ~/.config/oasa-bus-bot/env ]; then sudo systemctl restart oasa-bus-bot; else echo "no token yet: ~/.config/oasa-bus-bot/env"; fi'
