#!/usr/bin/env bash
set -euo pipefail

gradle -p android-native-test --no-daemon :app:connectedDebugAndroidTest

if [[ ${GITHUB_REF_NAME:-} != play/android-store-screens ]]; then
    exit
fi

adb shell wm size 1080x1920
adb shell wm density 440
adb install -r android-native-test/app/build/outputs/apk/debug/app-debug.apk
mkdir -p store-screens

capture() {
    local page=$1 expected=$2 name=$3
    adb shell am force-stop com.ecurieinitial.app
    adb shell am start -W -n com.ecurieinitial.app/.MainActivity --es ei_url "$page"
    for attempt in {1..15}; do
        if adb shell uiautomator dump /data/local/tmp/store-window.xml >/dev/null &&
            adb shell cat /data/local/tmp/store-window.xml | grep -qi -- "$expected"; then
            adb exec-out screencap -p > "store-screens/$name.png"
            python3 -c 'import struct,sys; f=open(sys.argv[1],"rb"); assert f.read(8)==b"\x89PNG\r\n\x1a\n"; f.read(8); assert struct.unpack(">II",f.read(8))==(1080,1920)' "store-screens/$name.png"
            return
        fi
        sleep 2
    done
    echo "Expected public screen did not load: $name" >&2
    return 1
}

capture https://fiches.ecurie-initial.com/application/ "En ce moment" accueil
capture https://fiches.ecurie-initial.com/engagements/ "Engagements" engagements
