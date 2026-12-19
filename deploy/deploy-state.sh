#!/bin/bash
# Shared state for check-deploy.sh and deploy.sh. Sourced, not run.
#
# Why this exists: deploy.sh used to `git pull` FIRST and build SECOND, and
# check-deploy.sh decided whether to deploy by comparing HEAD with origin/master.
# A reboot between the pull and the end of the build (2026-12-17, ~20:05Z) left
# HEAD == origin/master with the new commit never built, so every later poll said
# "up to date" and the Pi ran the old binaries until someone rebuilt by hand.
#
# So "what is deployed" is now recorded separately from "what is checked out":
#   deployed  SHA whose build AND service restart both finished
#   pending   present while a deploy is in progress; survives a reboot, so the
#             next run knows the last one was interrupted
#   failed    SHA whose build failed (a real compile error, not an interruption);
#             retried only after DEPLOY_RETRY_FAILED_MIN, so a broken commit does
#             not rebuild every 60 s on a CPU-bound box
#
# The state lives outside the repo so git pull / git clean can never touch it.

REPO_DIR="${SWIM_REPO_DIR:-/home/JY/SwimReader}"
DOTNET="${SWIM_DOTNET:-/home/JY/.dotnet/dotnet}"
STATE_DIR="${SWIM_DEPLOY_STATE:-$HOME/.local/state/swimreader-deploy}"
DEPLOYED_FILE="$STATE_DIR/deployed"
PENDING_FILE="$STATE_DIR/pending"
FAILED_FILE="$STATE_DIR/failed"
LOCK_FILE="$STATE_DIR/lock"
DEPLOY_RETRY_FAILED_MIN="${DEPLOY_RETRY_FAILED_MIN:-30}"

mkdir -p "$STATE_DIR"

state_read() {   # state_read FILE -> first line, or empty
    [ -f "$1" ] && head -n1 "$1" | tr -d '[:space:]' || true
}

state_write() {  # state_write FILE VALUE  (atomic, and flushed to the SD card)
    local tmp="$1.tmp.$$"
    printf '%s\n' "$2" > "$tmp"
    sync "$tmp" 2>/dev/null || sync
    mv -f "$tmp" "$1"
    sync "$STATE_DIR" 2>/dev/null || sync
}

state_clear() {  # state_clear FILE
    rm -f "$1"
    sync "$STATE_DIR" 2>/dev/null || sync
}
