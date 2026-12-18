#!/usr/bin/env bash
set -euo pipefail
trap 'adb devices -l >&2; adb logcat -d -t 120 >&2 || true' ERR

check_offline() {
  local phase="$1" airplane wifi connectivity default_network telephony service_states service radio_off
  airplane="$(adb shell settings get global airplane_mode_on | tr -d '\r')"
  wifi="$(adb shell cmd wifi status | tr -d '\r')"
  telephony="$(adb shell dumpsys telephony.registry | tr -d '\r')"
  service_states="$(grep 'mServiceState=.*mVoiceRegState=' <<< "$telephony" || true)"
  radio_off=1
  [[ -n "$service_states" ]] || radio_off=0
  while IFS= read -r service; do
    [[ "$service" == *"mVoiceRegState=3(POWER_OFF)"* && "$service" == *"mDataRegState=3(POWER_OFF)"* ]] || radio_off=0
  done <<< "$service_states"
  connectivity="$(adb shell dumpsys connectivity | tr -d '\r')"
  default_network="$(grep -m1 'Active default network:' <<< "$connectivity" || true)"
  printf '%s: airplane=%s, telephony_power_off=%s, wifi=%s, %s\n' "$phase" "$airplane" "$radio_off" "${wifi%%$'\n'*}" "$default_network"
  if (( radio_off == 0 )); then printf '%s\n' "$service_states" >&2; fi
  [[ "$airplane" == 1 && "$radio_off" == 1 && "$wifi" == *"Wifi is disabled"* && "$default_network" == *"network: none" ]]
}

echo 'Waiting for a stable offline emulator after first boot'
stable=0
for attempt in {1..30}; do
  if (( stable == 0 )); then
    adb shell cmd connectivity airplane-mode enable
    adb shell svc wifi disable
    adb shell svc data disable
  fi
  if check_offline "offline wait $attempt"; then stable=$((stable + 1)); else stable=0; fi
  if (( stable >= 3 )); then break; fi
  sleep 2
done
if (( stable < 3 )); then
  echo '::error::Android radios and default network did not settle offline'
  exit 1
fi

check_offline 'before APK install'
adb install "$RUNNER_TEMP/ocr-android/android/app/build/outputs/apk/debug/app-debug.apk"
adb shell am start -n com.ahmedelmadni.waraqah.ocrtest/.MainActivity
pid="$(timeout 30 bash -c 'until adb shell pidof com.ahmedelmadni.waraqah.ocrtest; do sleep 1; done' | tr -d '\r')"
adb forward tcp:9222 "localabstract:webview_devtools_remote_$pid"
timeout 60 bash -c 'until curl -fsS http://127.0.0.1:9222/json | grep -q https://localhost; do sleep 2; done'

check_offline 'before OCR'

timeout 170 node scripts/test-ocr-android-webview.mjs &
ocr_pid=$!
trap 'kill "$ocr_pid" 2>/dev/null || true' EXIT
while kill -0 "$ocr_pid" 2>/dev/null; do
  if ! check_offline 'during OCR'; then
    echo '::error::Android lost its verified offline state during OCR'
    exit 1
  fi
  sleep 1
done
wait "$ocr_pid"
check_offline 'after OCR'
