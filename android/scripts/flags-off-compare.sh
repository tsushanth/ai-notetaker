#!/bin/bash
# Proves, on the attached phone, that with every retention flag off the debug build from this branch looks like the build from main:
# installs each APK over the existing app (adb install -r; never uninstalls, never clears data), opens the app, takes a screenshot of
# the first screen and of the open overflow menu (the app's Settings entries), and compares the two pairs.
#
#   android/scripts/flags-off-compare.sh <adb-serial> <main-debug.apk> <branch-debug.apk> [out-dir]
#
# Follows the shared phone protocol: reads /tmp/pixel-device.lock, refuses to run if someone holds it, appends IN USE / RELEASED,
# refuses during a call, and brings the app that was in front back. Exit 0 = both pairs identical (outside the status bar).
set -u
serial=${1:?serial}; main_apk=${2:?main apk}; branch_apk=${3:?branch apk}; out=${4:-/tmp/flags-off-compare}
lock=/tmp/pixel-device.lock; pkg=com.kreativekoala.scribeai; me=retention-foundation-flags-off
adb_() { adb -s "$serial" "$@"; }
now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
mkdir -p "$out"

last=$(tail -n 1 "$lock" 2>/dev/null)
case $last in *"IN USE"*|*PAUSED*) echo "phone is held: $last"; exit 3 ;; esac
adb_ get-state >/dev/null 2>&1 || { echo "phone $serial not attached"; exit 4; }
call=$(adb_ shell dumpsys telephony.registry | grep -m1 -o 'mCallState=[0-9]')
[ "${call:-mCallState=0}" = "mCallState=0" ] || { echo "a call is in progress ($call), not touching the phone"; exit 5; }

echo "$(now) IN USE session=$me purpose=$serial ScribeAI flags-off screenshot comparison (adb install -r of two debug builds over the existing app; no uninstall, no data clear) eta=15min" >> "$lock"
front=$(adb_ shell dumpsys activity activities | grep -m1 -o 'topResumedActivity=.*' | grep -o '[a-zA-Z0-9_.]*/[a-zA-Z0-9_.$]*' | head -1)
release() { echo "$(now) RELEASED session=$me $serial flags-off comparison done; ScribeAI left at the branch debug build; foreground app restored: ${front:-none}" >> "$lock"; }
trap release EXIT

shoot() { # $1 label, $2 apk
  adb_ install -r "$2" 2>&1 | tail -1 | grep -q Success || { echo "install of $2 failed; not going further (no uninstall)"; return 1; }
  adb_ shell am force-stop $pkg; sleep 1
  adb_ shell monkey -p $pkg -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1; sleep 9
  adb_ exec-out screencap -p > "$out/$1-home.png"
  # open the overflow menu: find the node whose content-desc is "Menu"
  adb_ shell uiautomator dump /sdcard/rt-ui.xml >/dev/null 2>&1; adb_ pull /sdcard/rt-ui.xml "$out/$1-ui.xml" >/dev/null 2>&1; adb_ shell rm -f /sdcard/rt-ui.xml
  b=$(grep -o 'content-desc="Menu"[^>]*bounds="\[[0-9]*,[0-9]*\]\[[0-9]*,[0-9]*\]"' "$out/$1-ui.xml" | grep -o '\[[0-9]*,[0-9]*\]\[[0-9]*,[0-9]*\]' | head -1)
  if [ -n "$b" ]; then
    read -r x y < <(echo "$b" | tr '[],' '   ' | awk '{print int(($1+$3)/2), int(($2+$4)/2)}')
    adb_ shell input tap "$x" "$y"; sleep 2
    adb_ exec-out screencap -p > "$out/$1-menu.png"
    adb_ shell input keyevent KEYCODE_BACK; sleep 1
  else
    echo "no Menu button on screen for $1 (not on the home screen?); menu shot skipped"
  fi
}

shoot main "$main_apk" || exit 6
shoot branch "$branch_apk" || exit 6
[ -n "$front" ] && adb_ shell am start -n "$front" >/dev/null 2>&1

status=0
for shot in home menu; do
  [ -f "$out/main-$shot.png" ] && [ -f "$out/branch-$shot.png" ] || { echo "$shot: missing a screenshot"; status=1; continue; }
  # the top 110 px (status bar clock, battery) differ between runs: blank them in both
  for v in main branch; do magick "$out/$v-$shot.png" -fill black -draw "rectangle 0,0 4000,110" "$out/$v-$shot-masked.png"; done
  diff_px=$(magick compare -metric AE -fuzz 3% "$out/main-$shot-masked.png" "$out/branch-$shot-masked.png" "$out/diff-$shot.png" 2>&1)
  echo "$shot: $diff_px differing pixels (fuzz 3%)"
  [ "${diff_px%% *}" = "0" ] || status=1
done
exit $status
