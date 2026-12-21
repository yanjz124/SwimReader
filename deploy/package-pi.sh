#!/bin/bash
# Packs the Release build output of both services for the Pi's auto-deploy.
# Usage: package-pi.sh <sha> <outdir>   (run from the repo root after `dotnet build -c Release`)
# Writes <outdir>/swimserver-<sha>.tar.gz, stdds-<sha>.tar.gz and a .sha256 beside each.
# Each tarball holds the CONTENTS of bin/Release/<tfm>/ for that project.
set -euo pipefail
sha="$1"; out="$2"
mkdir -p "$out"
source "$(dirname "$(readlink -f "$0")")/deploy-paths.sh"

pack() {   # pack NAME CSPROJ
    local dir; dir=$(bin_dir "$2")
    [ -f "$dir/$(basename "${2%.csproj}").dll" ] || { echo "no build output in $dir" >&2; exit 1; }
    tar -C "$dir" -czf "$out/$1-$sha.tar.gz" .
    (cd "$out" && sha256sum "$1-$sha.tar.gz" > "$1-$sha.tar.gz.sha256")
    echo "packed $1 from $dir ($(du -h "$out/$1-$sha.tar.gz" | cut -f1))"
}
pack swimserver "$SWIMSERVER_CSPROJ"
pack stdds "$STDDS_CSPROJ"
