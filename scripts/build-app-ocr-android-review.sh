#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
app="${1:?Pass a new absolute Android scratch directory}"
[[ "$app" == /* && ! -e "$app" ]] || { echo "Expected a new absolute directory" >&2; exit 1; }
bash scripts/build-app-ocr-review.sh
mkdir "$app"
cp -R .output/public "$app/www"
cp package.json "$app/"
ln -s "$PWD/node_modules" "$app/node_modules"
cat > "$app/capacitor.config.json" <<'JSON'
{"appId":"com.ahmedelmadni.waraqah.ocrreview","appName":"Waraqah OCR Review Test","webDir":"www","android":{"allowMixedContent":false,"webContentsDebuggingEnabled":true}}
JSON
cd "$app"
bunx --no-install cap add android
cd android
diff -qr ../www/ocr app/src/main/assets/public/ocr
printf '\nnetworkTimeout=120000\n' >> gradle/wrapper/gradle-wrapper.properties
./gradlew assembleDebug --no-daemon
apk=app/build/outputs/apk/debug/app-debug.apk
test -s "$apk"
apkanalyzer manifest application-id "$apk" | grep -Fx 'com.ahmedelmadni.waraqah.ocrreview'
python3 - "$apk" <<'PY'
import hashlib, pathlib, sys, zipfile
root = pathlib.Path("../www")
with zipfile.ZipFile(sys.argv[1]) as apk:
    for asset in sorted((root / "ocr").rglob("*")):
        if asset.is_file():
            entry = "assets/public/" + asset.relative_to(root).as_posix()
            assert hashlib.sha256(apk.read(entry)).digest() == hashlib.sha256(asset.read_bytes()).digest(), entry
PY
