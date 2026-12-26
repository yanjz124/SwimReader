#!/bin/bash
# Smart deploy: only restart services when backend code changes.
# Frontend (wwwroot) changes take effect immediately via static file serving.
#
# Reboot-safe: what gets built is decided by the diff from the last COMPLETED
# deploy (deploy-state.sh), not from whatever HEAD was before this run's pull.
# A run killed mid-build (reboot, watchdog, power) leaves the pending marker
# behind, and the next timer tick rebuilds from scratch and restarts.
#
# The whole body is a function called on the last line, so bash has parsed all of
# it before the `git pull` below can replace this file. (git writes a new inode, so
# this is belt and braces, but a script that updates itself should not depend on it.)
set -e

main() {
    source "$(dirname "$(readlink -f "$0")")/deploy-state.sh"
    source "$(dirname "$(readlink -f "$0")")/deploy-paths.sh"
    source "$(dirname "$(readlink -f "$0")")/deploy-artifacts.sh"
    cd "$REPO_DIR"

    # One deploy at a time. The timer's oneshot service already serializes runs;
    # this also covers a manual run overlapping a timer run.
    exec 9>"$LOCK_FILE"
    if ! flock -n 9; then
        echo "[Deploy] Another deploy is running; skipping"
        return 0
    fi

    # Restart what changed and record the deploy as complete. Shared by both install paths.
    restart_and_finish() {
        if [ "$sfdps" = true ]; then
            # A revert is deployed by this script as it was before the pull, so this still runs.
            if [ -f "$SAVES_DIR/Services/SaveFile.cs" ]; then compressed_saves
            else plain_saves || echo "[Deploy] Could not unpack the saves"; fi
            echo "[Deploy] Restarting sfdps-eram..."
            sudo systemctl restart sfdps-eram
        fi
        if [ "$stdds" = true ]; then
            echo "[Deploy] Restarting swimreader-stdds..."
            sudo systemctl restart swimreader-stdds
        fi

        state_write "$DEPLOYED_FILE" "$new"
        state_clear "$FAILED_FILE"
        state_clear "$PENDING_FILE"

        if [ "$sfdps" = false ] && [ "$stdds" = false ]; then
            echo "[Deploy] Frontend-only changes — no restart needed, changes are live"
        else
            echo "[Deploy] Deployment complete ($new)"
        fi
    }

    local base resuming=false
    base=$(state_read "$DEPLOYED_FILE")
    if [ -z "$base" ]; then
        # First run of the state-tracking deploy: assume what is checked out now
        # was deployed by the previous script (or by hand), which is how it ran.
        base=$(git rev-parse HEAD)
        echo "[Deploy] No deploy state yet; recording $base as deployed"
        state_write "$DEPLOYED_FILE" "$base"
    fi
    if [ -f "$PENDING_FILE" ]; then
        resuming=true
        echo "[Deploy] Resuming interrupted deploy (was building $(state_read "$PENDING_FILE"))"
    fi

    # The network may not be up yet right after boot; a resume does not need it.
    git pull origin master --ff-only || echo "[Deploy] git pull failed; deploying what is checked out"

    local new
    new=$(git rev-parse HEAD)
    if [ "$base" = "$new" ] && [ "$resuming" = false ]; then
        echo "[Deploy] Already up to date"
        return 0
    fi

    # A commit that failed to build is retried only after a while, not every minute.
    if [ "$(state_read "$FAILED_FILE")" = "$new" ] && [ "$resuming" = false ] \
       && [ -n "$(find "$FAILED_FILE" -mmin -"$DEPLOY_RETRY_FAILED_MIN" 2>/dev/null)" ]; then
        echo "[Deploy] $new failed to build less than ${DEPLOY_RETRY_FAILED_MIN} min ago; waiting for a new commit"
        return 0
    fi

    local changed sfdps=false stdds=false
    if git cat-file -e "$base^{commit}" 2>/dev/null; then
        changed=$(git diff --name-only "$base" "$new")
    else
        # Deployed SHA is gone (history rewritten): rebuild everything.
        echo "[Deploy] Deployed commit $base not found; rebuilding both services"
        sfdps=true; stdds=true
    fi

    # SwimServer backend: any .cs/.csproj/appsettings under tools/SwimServer/
    # (appsettings counts — a config-only change still needs a restart to take effect,
    #  which is how a production Debug log level once survived a deploy unnoticed)
    if echo "$changed" | grep -qE '^tools/SwimServer/.*(\.(cs|csproj)|appsettings.*\.json)$'; then
        sfdps=true
    fi
    # SwimReader.Server backend: any .cs/.csproj/appsettings under src/
    if echo "$changed" | grep -qE '^src/.*(\.(cs|csproj)|appsettings.*\.json)$'; then
        stdds=true
    fi
    # Solution-level changes affect both
    if echo "$changed" | grep -qE '^(SwimReader\.sln|Directory\..*)$'; then
        sfdps=true; stdds=true
    fi

    # Prefer the build CI published for this commit (deploy-artifacts.sh): no compile on
    # this box at all. While CI is still running for a fresh commit, wait for it rather
    # than compile; past DEPLOY_ARTIFACT_WAIT_MIN, or with DEPLOY_ARTIFACTS=0, build here.
    local use_artifacts=false
    if [ "$sfdps" = true ] || [ "$stdds" = true ]; then
        case "$(artifacts_ready "$new" "$sfdps" "$stdds")" in
            ready) use_artifacts=true ;;
            wait)  echo "[Deploy] Waiting for CI to publish the build of $new"; return 0 ;;
            stale) echo "[Deploy] Not deploying $new: a service unit runs its dll from another build directory (see above)"; return 1 ;;
            *)     echo "[Deploy] Building $new here (no usable CI build)" ;;
        esac
    fi

    state_write "$PENDING_FILE" "$new"
    echo "[Deploy] Deploying $base -> $new"

    if [ "$use_artifacts" = true ]; then
        if { [ "$sfdps" = false ] || install_artifact swimserver "$SWIMSERVER_CSPROJ" "$new"; } \
           && { [ "$stdds" = false ] || install_artifact stdds "$STDDS_CSPROJ" "$new"; }; then
            restart_and_finish
            return 0
        fi
        echo "[Deploy] Installing the CI build failed; building here instead"
    fi

    # After an interruption the compiler may have left a truncated assembly in
    # obj/ that is NEWER than every source file, which an incremental build would
    # take as up to date and copy straight into bin/. Rebuild from scratch then.
    # One MSBuild node: slower, but a parallel build's peak memory on top of a 4-6 GB
    # SwimServer is what pushed the box into swap and a hardware watchdog reset on
    # 2026-12-17 15:08 ET (thread-pool starvation logged, no clean shutdown).
    local build_flags=(-c Release --nologo -v quiet -maxcpucount:1)
    if [ "$resuming" = true ]; then
        build_flags+=(--no-incremental)
    fi

    # The box is CPU-bound and its watchdog reboots on load and low memory, so the
    # build runs at the lowest CPU and I/O priority the live services can yield to.
    build() {
        echo "[Deploy] Building $1..."
        if ! nice -n 15 ionice -c 3 "$DOTNET" build "$1" "${build_flags[@]}"; then
            echo "[Deploy] Build of $1 FAILED; services keep running the previous build"
            state_write "$FAILED_FILE" "$new"
            state_clear "$PENDING_FILE"
            "$DOTNET" build-server shutdown >/dev/null 2>&1 || true
            exit 1
        fi
    }

    [ "$sfdps" = true ] && build tools/SwimServer/SwimServer.csproj
    [ "$stdds" = true ] && build src/SwimReader.Server/SwimReader.Server.csproj

    # The compiler server and MSBuild nodes stay resident for minutes after a
    # build, holding several hundred MB on a box where SwimServer runs 4-6 GB of 8.
    if [ "$sfdps" = true ] || [ "$stdds" = true ]; then
        "$DOTNET" build-server shutdown >/dev/null 2>&1 || true
    fi

    restart_and_finish
}

main "$@"
