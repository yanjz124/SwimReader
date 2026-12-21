#!/bin/bash
# Where each service's Release build lives. Sourced by deploy.sh and package-pi.sh, so the
# CI tarball and the Pi's install agree on the path. Paths are relative to the repo root.
SWIMSERVER_CSPROJ=tools/SwimServer/SwimServer.csproj
STDDS_CSPROJ=src/SwimReader.Server/SwimReader.Server.csproj

bin_dir() {   # bin_dir CSPROJ -> <project dir>/bin/Release/<TargetFramework>
    local tfm
    tfm=$(sed -n 's:.*<TargetFramework>\(.*\)</TargetFramework>.*:\1:p' "$1" | head -n1)
    echo "$(dirname "$1")/bin/Release/$tfm"
}
