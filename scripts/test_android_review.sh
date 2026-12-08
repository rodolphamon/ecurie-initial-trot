#!/usr/bin/env bash
set -euo pipefail
adb install -r android-native-test/app/build/outputs/apk/debug/app-debug.apk >/dev/null
adb install -r android-native-test/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk >/dev/null
password=$(cat "$RUNNER_TEMP/review-password")
result=$(adb shell am instrument -w -e class com.ecurieinitial.app.ReviewLoginTest -e reviewPassword "$password" com.ecurieinitial.app.test/androidx.test.runner.AndroidJUnitRunner)
printf '%s\n' "$result"
[[ "$result" == *"OK (1 test)"* ]]
