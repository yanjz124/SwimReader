#!/bin/bash
# Installing the Release build CI published, instead of compiling on the Pi. Sourced by deploy.sh.
#
# Why: `dotnet build` was the heaviest thing this box did. It ran on 4 cores already
# CPU-bound by the live feeds, under a watchdog that reboots on load and low memory, and a
# reboot mid-build is what left the Pi on old binaries on 2026-12-17. CI (ci.yml,
# publish-pi) now uploads each master commit's build output to the "pi-builds" prerelease;
# installing it is a download, a checksum and a directory swap.
#
# The tarball is the contents of bin/Release/<tfm>/, the same output the local build wrote,
# so the services' units need no change. That only works for a unit that runs the built
# dll; one that runs `dotnet run` compiles at start anyway, so that service builds here.
#
#   DEPLOY_ARTIFACTS=0            always build here (the old behavior)
#   DEPLOY_ARTIFACT_WAIT_MIN=20   how long after a commit to wait for CI before building here
#   DEPLOY_ARTIFACT_BASE          download URL prefix (default: this repo's pi-builds release)

DEPLOY_ARTIFACTS="${DEPLOY_ARTIFACTS:-1}"
DEPLOY_ARTIFACT_WAIT_MIN="${DEPLOY_ARTIFACT_WAIT_MIN:-20}"
DEPLOY_ARTIFACT_BASE="${DEPLOY_ARTIFACT_BASE:-https://github.com/yanjz124/SwimReader/releases/download/pi-builds}"
ARTIFACT_DIR="$STATE_DIR/artifacts"

# Does this unit run the built dll? (`systemctl show` prints argv[]=... for ExecStart.)
unit_runs_dll() {   # unit_runs_dll UNIT DLLNAME
    systemctl show -p ExecStart --value "$1" 2>/dev/null | grep -q "$2"
}

# Does it run it from the directory the build goes to? The directory is named after the
# TargetFramework (bin/Release/net10.0), so a framework upgrade moves it. A unit still
# pointing at the old directory would be restarted on the old binary forever, with every
# deploy reading as a success, so that is refused rather than installed.
unit_runs_built_path() {   # unit_runs_built_path UNIT CSPROJ
    local dll; dll="$(basename "${2%.csproj}").dll"
    systemctl show -p ExecStart --value "$1" 2>/dev/null | grep -q "$(basename "$(bin_dir "$2")")/$dll"
}

artifact_exists() {   # artifact_exists NAME SHA
    curl -fsSIL --max-time 20 "$DEPLOY_ARTIFACT_BASE/$1-$2.tar.gz.sha256" >/dev/null 2>&1
}

# Prints ready, wait, build or stale for the services that need deploying.
artifacts_ready() {   # artifacts_ready SHA SFDPS(true|false) STDDS(true|false)
    local sha="$1" missing=false
    if [ "$DEPLOY_ARTIFACTS" = 0 ]; then echo build; return; fi
    if [ "$2" = true ]; then
        unit_runs_dll sfdps-eram SwimServer.dll || { echo "[Deploy] sfdps-eram does not run SwimServer.dll; CI builds unused" >&2; echo build; return; }
        unit_runs_built_path sfdps-eram "$SWIMSERVER_CSPROJ" || { echo "[Deploy] sfdps-eram runs SwimServer.dll from outside $(bin_dir "$SWIMSERVER_CSPROJ"); update its ExecStart" >&2; echo stale; return; }
        artifact_exists swimserver "$sha" || missing=true
    fi
    if [ "$3" = true ]; then
        unit_runs_dll swimreader-stdds SwimReader.Server.dll || { echo "[Deploy] swimreader-stdds does not run SwimReader.Server.dll; CI builds unused" >&2; echo build; return; }
        unit_runs_built_path swimreader-stdds "$STDDS_CSPROJ" || { echo "[Deploy] swimreader-stdds runs SwimReader.Server.dll from outside $(bin_dir "$STDDS_CSPROJ"); update its ExecStart" >&2; echo stale; return; }
        artifact_exists stdds "$sha" || missing=true
    fi
    if [ "$missing" = false ]; then echo ready; return; fi
    local age_min=$(( ( $(date +%s) - $(git log -1 --format=%ct "$sha") ) / 60 ))
    if [ "$age_min" -lt "$DEPLOY_ARTIFACT_WAIT_MIN" ]; then echo wait; else echo build; fi
}

# Downloads, verifies and swaps one service's build into place. The previous build is kept
# as <dir>.prev, so `deploy/rollback.sh` (or two mv's by hand) puts it back.
install_artifact() {   # install_artifact NAME CSPROJ SHA
    local name="$1" sha="$3" dir file
    dir="$REPO_DIR/$(bin_dir "$2")"
    file="$name-$sha.tar.gz"
    mkdir -p "$ARTIFACT_DIR"
    rm -f "$ARTIFACT_DIR"/*
    echo "[Deploy] Downloading $file"
    curl -fsSL --retry 3 --max-time 300 -o "$ARTIFACT_DIR/$file" "$DEPLOY_ARTIFACT_BASE/$file" || return 1
    curl -fsSL --retry 3 --max-time 30 -o "$ARTIFACT_DIR/$file.sha256" "$DEPLOY_ARTIFACT_BASE/$file.sha256" || return 1
    (cd "$ARTIFACT_DIR" && sha256sum -c --quiet "$file.sha256") || { echo "[Deploy] Checksum mismatch on $file"; return 1; }

    rm -rf "$dir.incoming"
    mkdir -p "$dir.incoming"
    tar -C "$dir.incoming" -xzf "$ARTIFACT_DIR/$file" || return 1
    [ -f "$dir.incoming/$(basename "${2%.csproj}").dll" ] || { echo "[Deploy] $file has no dll"; return 1; }
    # The running process keeps its open files across a rename, so the swap is safe before
    # the restart. sync so a reboot right after cannot leave a half-written directory: fsync the
    # new files and the directories that change, not the whole card. A bare `sync` waits for every
    # dirty page on the system, and behind the replay recorder's writes it blocked for over 120 s
    # (2026-12-21, kernel hung-task report), stalling the deploy and everything else on the card.
    { find "$dir.incoming" -type f -exec sync {} + && sync "$dir.incoming"; } 2>/dev/null || sync
    rm -rf "$dir.prev"
    if [ -d "$dir" ]; then mv "$dir" "$dir.prev"; fi
    mv "$dir.incoming" "$dir"
    sync "$(dirname "$dir")" 2>/dev/null || sync
    rm -f "$ARTIFACT_DIR"/*
    echo "[Deploy] Installed CI build of $name ($sha)"
}
