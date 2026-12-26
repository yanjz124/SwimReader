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

# SwimServer writes its large saves compressed (Services/SaveFile.cs). Before a build that cannot
# read them is started (a rollback, or a deployed revert), put the current data back in the plain
# files it reads. The marker makes the running build write plain too, so that the save it makes
# while stopping is also readable; the unpacked copies cover a stop that is cut short.
SAVES_DIR=tools/SwimServer
plain_saves() {
    local f
    touch "$SAVES_DIR/plain-saves"
    for f in flight-cache/flights.json aircraft-db/aircraft.jsonl; do
        f="$SAVES_DIR/$f"
        [ "$f.gz" -nt "$f" ] || continue
        if gzip -dc "$f.gz" > "$f.unpack" && touch -r "$f.gz" "$f.unpack" && [ "$f.gz" -nt "$f" ]; then
            mv "$f.unpack" "$f"
            echo "[Deploy] Unpacked $f for a build that reads plain saves"
        else
            rm -f "$f.unpack"
        fi
    done
}
compressed_saves() { rm -f "$SAVES_DIR/plain-saves"; }
