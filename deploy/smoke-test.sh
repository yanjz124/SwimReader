#!/bin/bash
# Does CI's published build run on THIS machine? Usage: deploy/smoke-test.sh [sha]   (default: HEAD)
#
# The "pi-builds" tarballs are not ARM builds: the dlls are architecture-neutral and the
# Solace native library ships for linux-arm64 and linux-x64 side by side. This proves it on
# the machine it runs on: downloads the pair, checks the checksums, starts both services
# and asks each for a page. Run it on a new server before installing anything there, or
# from the "x64 check" workflow.
#
# It never touches a live deployment: it runs in a temp directory with no .env above it, on
# its own ports, with the live feeds turned off, and needs only the ASP.NET Core runtime.
set -euo pipefail
repo="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
sha="$(git -C "$repo" rev-parse "${1:-HEAD}")"
base="${DEPLOY_ARTIFACT_BASE:-https://github.com/yanjz124/SwimReader/releases/download/pi-builds}"
dotnet="${SWIM_DOTNET:-dotnet}"
swim_port="${SMOKE_SWIM_PORT:-5901}" stdds_port="${SMOKE_STDDS_PORT:-5900}"

tmp=$(mktemp -d); pids=()
cleanup() {
    [ ${#pids[@]} -eq 0 ] || kill "${pids[@]}" 2>/dev/null || true
    wait 2>/dev/null || true
    rm -rf "$tmp"
}
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; tail -n 40 "$tmp"/*.log >&2 2>/dev/null || true; exit 1; }

echo "Checking $sha on $(uname -m)"
for name in swimserver stdds; do
    file="$name-$sha.tar.gz"
    for f in "$file" "$file.sha256"; do
        curl -fsSL --retry 3 --max-time 300 -o "$tmp/$f" "$base/$f" \
            || fail "no published build of $sha ($f). CI keeps the newest 15 master commits."
    done
    (cd "$tmp" && sha256sum -c --quiet "$file.sha256") || fail "checksum mismatch on $file"
    mkdir -p "$tmp/$name/bin"
    tar -C "$tmp/$name/bin" -xzf "$tmp/$file"
done
# SwimServer serves pages from its working directory, as it does in tools/SwimServer.
cp -r "$repo/tools/SwimServer/wwwroot" "$tmp/swimserver/"

# A feed host that is no machine's name keeps FeedGuard closed. Credentials that happen to be
# in the caller's environment are dropped too, so nothing here can bind a queue or run the bot.
clean=(env -i "PATH=$PATH" "HOME=$tmp" "SWIM_FEED_HOST=smoke-test-has-no-feed" DOTNET_NOLOGO=1)
(cd "$tmp/swimserver" && exec "${clean[@]}" SWIM_LOCAL=1 SWIM_NO_OPEN=1 SWIM_NO_STARS=1 "SWIM_PORT=$swim_port" \
    "$dotnet" bin/SwimServer.dll) > "$tmp/swimserver.log" 2>&1 & swim=$!; pids+=($swim)
(cd "$tmp/stdds" && exec "${clean[@]}" "Kestrel__Endpoints__Http__Url=http://127.0.0.1:$stdds_port" \
    "$dotnet" bin/SwimReader.Server.dll) > "$tmp/stdds.log" 2>&1 & stdds=$!; pids+=($stdds)

answers() {   # answers PID URL
    for _ in $(seq 60); do
        kill -0 "$1" 2>/dev/null || fail "process for $2 exited"
        if curl --noproxy '*' -fsS --max-time 5 -o /dev/null "$2" 2>/dev/null; then echo "ok  $2"; return; fi
        sleep 1
    done
    fail "$2 never answered"
}
answers $swim  "http://127.0.0.1:$swim_port/api/stats"
answers $swim  "http://127.0.0.1:$swim_port/eram"
answers $stdds "http://127.0.0.1:$stdds_port/health"

# The one architecture-specific piece. SwimServer loads it at startup, feeds on or off.
lib=$(grep -m1 -o '/[^ ]*runtimes/[^ ]*libsolclient[^ ]*' "/proc/$swim/maps") || fail "the Solace native library is not loaded"
echo "ok  Solace library ${lib#"$tmp"/swimserver/bin/}"
echo "PASS: $sha runs on $(uname -m)"
