#!/usr/bin/env bash
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true ]]
[[ "$(adb shell getprop ro.kernel.qemu | tr -d '\r')" == 1 ]]
trap 'adb logcat -d -s WARAQAH_QA_PDF:I "*:S" >&2 || true' ERR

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
adb install "$RUNNER_TEMP/waraqah-pdf-android/android/app/build/outputs/apk/debug/app-debug.apk"
adb install "$RUNNER_TEMP/waraqah-pdf-qa-receiver.apk"
check_offline 'before native PDF journey'
timeout 280 node scripts/native-pdf-qa/run-native.mjs "$RUNNER_TEMP/waraqah-pdf-fixtures" &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
while kill -0 "$pid" 2>/dev/null; do
  check_offline 'during PDF journey'
  sleep 1
done
wait "$pid"
check_offline 'after PDF journey'
