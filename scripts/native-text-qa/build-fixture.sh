#!/usr/bin/env bash
set -euo pipefail
: "${ANDROID_HOME:?installed Android SDK}"
dir="$(cd "$(dirname "$0")" && pwd)"
output="${1:?absolute output APK location}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
sdk="${ANDROID_HOME}/platforms/android-35/android.jar"
bt="${ANDROID_HOME}/build-tools/35.0.0"
mkdir -p "$work/classes" "$work/dex"
if command -v javac >/dev/null; then compiler=(javac); else compiler=(java -m jdk.compiler/com.sun.tools.javac.Main); fi
"${compiler[@]}" -encoding UTF-8 -source 8 -target 8 -classpath "$sdk" -d "$work/classes" "$dir/TextReceiver.java"
mapfile -t classes < <(find "$work/classes" -name '*.class')
"$bt/d8" --lib "$sdk" --min-api 28 --output "$work/dex" "${classes[@]}"
"$bt/aapt2" link -I "$sdk" --manifest "$dir/AndroidManifest.xml" --min-sdk-version 28 --target-sdk-version 35 -o "$work/unsigned.apk"
(cd "$work/dex" && zip -q "$work/unsigned.apk" classes.dex)
"$bt/zipalign" -f 4 "$work/unsigned.apk" "$work/aligned.apk"
keytool -genkeypair -noprompt -keystore "$work/debug.p12" -keyalg RSA -keysize 2048 -validity 30 -storepass android -alias debug -dname CN=WaraqahSyntheticFixture
"$bt/apksigner" sign --ks "$work/debug.p12" --ks-pass pass:android --out "$output" "$work/aligned.apk"
"$bt/apksigner" verify "$output"
