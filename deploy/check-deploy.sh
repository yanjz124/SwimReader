#!/bin/bash
# Polls origin/master and triggers deploy if there is anything to do.
# Called by swimreader-deploy.timer every 60 seconds (and once shortly after boot).
#
# "Anything to do" is not just "origin moved": a deploy interrupted by a reboot
# leaves HEAD already at the new commit with the build never finished, so this
# also resumes when the last deploy is still pending or the deployed SHA lags HEAD.
set -e
source "$(dirname "$(readlink -f "$0")")/deploy-state.sh"
cd "$REPO_DIR"

# A fetch failure (network not up yet after boot) must not stop a resume.
git fetch origin master --quiet || echo "[Deploy] git fetch failed; checking local state only"

LOCAL=$(git rev-parse HEAD)
REMOTE=$(git rev-parse origin/master)
DEPLOYED=$(state_read "$DEPLOYED_FILE")

if [ "$LOCAL" = "$REMOTE" ] && [ "$(state_read "$FAILED_FILE")" = "$LOCAL" ] \
   && [ -n "$(find "$FAILED_FILE" -mmin -"$DEPLOY_RETRY_FAILED_MIN" 2>/dev/null)" ]; then
    exit 0   # this commit failed to build recently; deploy.sh logged why. Wait quietly.
elif [ -f "$PENDING_FILE" ]; then
    echo "[Deploy] Previous deploy of $(state_read "$PENDING_FILE") did not finish; resuming"
elif [ -n "$DEPLOYED" ] && [ "$DEPLOYED" != "$LOCAL" ]; then
    echo "[Deploy] Checked out $LOCAL but last completed deploy is $DEPLOYED; resuming"
elif [ "$LOCAL" != "$REMOTE" ]; then
    echo "[Deploy] Changes detected: $LOCAL -> $REMOTE"
else
    exit 0
fi

exec "$REPO_DIR/deploy/deploy.sh"
