#!/usr/bin/env bash
set -euo pipefail

if [[ ${GITHUB_REF_NAME:-} != play/android-store-screens ]]; then
    gradle -p android-native-test --no-daemon :app:connectedDebugAndroidTest
    exit
fi

adb shell wm size 1080x1920
adb shell wm density 440
gradle -p android-native-test --no-daemon :app:connectedDebugAndroidTest \
    -Pandroid.testInstrumentationRunnerArguments.eiStoreScreens=true
mkdir -p store-screens
for screen in accueil engagements; do
    adb exec-out run-as com.ecurieinitial.app cat "files/store-$screen.png" > "store-screens/$screen.png"
    test -s "store-screens/$screen.png"
done
