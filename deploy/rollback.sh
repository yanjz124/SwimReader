#!/bin/bash
# Puts back the build that was running before the last CI-build install, and restarts.
# Usage: deploy/rollback.sh swimserver|stdds
# Then stop the timer from re-deploying the bad commit: push a revert, or
# `sudo systemctl stop swimreader-deploy.timer` until one is pushed.
set -euo pipefail
source "$(dirname "$(readlink -f "$0")")/deploy-state.sh"
source "$(dirname "$(readlink -f "$0")")/deploy-paths.sh"
cd "$REPO_DIR"
case "${1:-}" in
    swimserver) csproj=$SWIMSERVER_CSPROJ; unit=sfdps-eram ;;
    stdds)      csproj=$STDDS_CSPROJ;      unit=swimreader-stdds ;;
    *) echo "usage: $0 swimserver|stdds" >&2; exit 2 ;;
esac
dir="$REPO_DIR/$(bin_dir "$csproj")"
[ -d "$dir.prev" ] || { echo "no previous build at $dir.prev" >&2; exit 1; }
rm -rf "$dir.bad"
mv "$dir" "$dir.bad"
mv "$dir.prev" "$dir"
if [ "$unit" = sfdps-eram ]; then plain_saves || echo "Could not unpack the saves" >&2; fi
sudo systemctl restart "$unit"
echo "Rolled $unit back; the replaced build is at $dir.bad"
