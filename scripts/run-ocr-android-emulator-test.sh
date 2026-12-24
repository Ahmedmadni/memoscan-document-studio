#!/usr/bin/env bash
set -euo pipefail
trap 'adb devices -l >&2; adb logcat -d -t 120 >&2 || true' ERR

app_id=${WARAQAH_OCR_TEST_APP_ID:-com.ahmedelmadni.waraqah.ocrtest}
apk=${WARAQAH_OCR_TEST_APK:-"$RUNNER_TEMP/ocr-android/android/app/build/outputs/apk/debug/app-debug.apk"}
webview_test=${WARAQAH_OCR_WEBVIEW_TEST:-scripts/test-ocr-android-webview.mjs}
export app_id

check_offline() {
  local phase="$1" airplane wifi connectivity default_network connected_networks telephony service_states service radio_off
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
  # A non-default network (e.g. the emulator's VirtWifi/netsim link) still
  # makes navigator.onLine true, so require zero CONNECTED networks at all,
  # not just the absence of a default network.
  connected_networks="$(grep -cE 'ni\{[A-Z_]+ CONNECTED' <<< "$connectivity" || true)"
  printf '%s: airplane=%s, telephony_power_off=%s, connected_networks=%s, wifi=%s, %s\n' "$phase" "$airplane" "$radio_off" "$connected_networks" "${wifi%%$'\n'*}" "$default_network"
  if (( radio_off == 0 )); then printf '%s\n' "$service_states" >&2; fi
  [[ "$airplane" == 1 && "$radio_off" == 1 && "$connected_networks" == 0 \
    && "$wifi" == *"Wifi is disabled"* && "$wifi" != *"Wifi is connected"* \
    && "$wifi" != *"COMPLETED"* && "$default_network" == *"network: none" ]]
}

echo 'Waiting for a stable offline emulator after first boot'
# The emulator's netsim process serves the VirtWifi access point; airplane
# mode alone left that link CONNECTED (10.0.2.15, supplicant COMPLETED).
# Stop netsim on the runner so the virtual Wi-Fi actually drops. The
# workflow also disables the VirtioWifi/Wifi/WiFiPacketStream emulator
# features; this is the in-script belt-and-braces if netsim still runs.
pkill -f netsim || true
sleep 2
stable=0
for attempt in {1..45}; do
  # Re-apply on every attempt: the emulator's virtual Wi-Fi (netsim/VirtWifi)
  # can reconnect after the first toggle, so a single pass is not enough.
  adb shell cmd connectivity airplane-mode enable
  adb shell svc wifi disable
  adb shell svc data disable
  adb emu gsm data unregistered >/dev/null 2>&1 || true
  if check_offline "offline wait $attempt"; then stable=$((stable + 1)); else stable=0; fi
  if (( stable >= 3 )); then break; fi
  sleep 2
done
if (( stable < 3 )); then
  echo '::error::Android radios and default network did not settle offline'
  exit 1
fi

check_offline 'before APK install'
adb install "$apk"
if [[ "${WARAQAH_OCR_SIDECAR_TEST:-0}" == 1 ]]; then
  adb install "$RUNNER_TEMP/waraqah-text-qa.apk"
fi
adb shell am start -n "$app_id/.MainActivity"
pid="$(timeout 30 bash -c 'until adb shell pidof "$app_id"; do sleep 1; done' | tr -d '\r')"
adb forward tcp:9222 "localabstract:webview_devtools_remote_$pid"
timeout 60 bash -c 'until curl -fsS http://127.0.0.1:9222/json | grep -q https://localhost; do sleep 2; done'

check_offline 'before OCR'

timeout "$([[ "${WARAQAH_OCR_SEARCHABLE_TEST:-0}" == 1 ]] && echo 360 || echo 240)" node "$webview_test" &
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
