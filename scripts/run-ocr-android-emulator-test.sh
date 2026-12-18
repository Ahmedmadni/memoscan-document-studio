#!/usr/bin/env bash
set -euo pipefail
trap 'adb devices -l >&2; adb logcat -d -t 120 >&2 || true' ERR
adb shell cmd connectivity airplane-mode enable
adb shell svc wifi disable
adb shell svc data disable
test "$(adb shell settings get global airplane_mode_on | tr -d '\r')" = 1
test "$(adb shell settings get global wifi_on | tr -d '\r')" = 0
adb install "$RUNNER_TEMP/ocr-android/android/app/build/outputs/apk/debug/app-debug.apk"
adb shell am start -n com.ahmedelmadni.waraqah.ocrtest/.MainActivity
pid="$(timeout 30 bash -c 'until adb shell pidof com.ahmedelmadni.waraqah.ocrtest; do sleep 1; done' | tr -d '\r')"
adb forward tcp:9222 "localabstract:webview_devtools_remote_$pid"
timeout 60 bash -c 'until curl -fsS http://127.0.0.1:9222/json | grep -q https://localhost; do sleep 2; done'
timeout 170 node scripts/test-ocr-android-webview.mjs
