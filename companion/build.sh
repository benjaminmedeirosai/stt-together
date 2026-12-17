#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
python3 scripts/version_assets.py
app="Together.app/Contents"
res="$app/Resources"
mkdir -p "$app/MacOS" "$res/docs" "$res/backend" "$res/.build" "$res/companion" .build
mkdir -p .build/Together.iconset
swiftc -module-cache-path .build/cache companion/Icon.swift -o .build/draw-icon
.build/draw-icon .build/Together.iconset
iconutil -c icns .build/Together.iconset -o "$res/Together.icns"
cp docs/*.js docs/*.html docs/*.css docs/*.LICENSE "$res/docs/"
cp backend/server.py backend/streaming.py "$res/backend/"
cp companion/host.js "$res/companion/"
cp companion/Info.plist "$app/"
swiftc -module-cache-path .build/cache -parse-as-library backend/speech.swift -o "$res/.build/speech"
swiftc -module-cache-path .build/cache -parse-as-library companion/Together.swift -o "$app/MacOS/Together"
codesign --force --sign - Together.app
