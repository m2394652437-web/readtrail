#!/usr/bin/env bash
# Builds build/readtrail.apk without Gradle. Needs a JDK (java, javac, keytool) and
# Node.js 24 or newer, and the Android SDK packages "platforms;android-35" and "build-tools;35.0.0".
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
[[ -n ${JAVA_HOME:-} ]] && PATH=$JAVA_HOME/bin:$PATH
sdk=${ANDROID_HOME:-$HOME/Android/Sdk}
tools=$sdk/build-tools/35.0.0
jar=$sdk/platforms/android-35/android.jar
out=build

rm -rf "$out"
mkdir -p "$out/classes"

node --disable-warning=ExperimentalWarning package-reader.mjs "$out/assets/reader"

"$tools/aapt2" link -A "$out/assets" -o "$out/unsigned.apk" -I "$jar" --manifest AndroidManifest.xml
javac --release 11 -classpath "$jar" -d "$out/classes" src/app/readtrail/*.java
"$tools/d8" --lib "$jar" --min-api 29 --output "$out" $(find "$out/classes" -name '*.class')
zip -qj "$out/unsigned.apk" "$out/classes.dex"
"$tools/zipalign" -f 4 "$out/unsigned.apk" "$out/aligned.apk"

# The same key every build, so a new APK installs over the old one and keeps the books on the phone.
keystore=$HOME/.android/debug.keystore
if [[ ! -f $keystore ]]; then
  mkdir -p "$(dirname -- "$keystore")"
  keytool -genkeypair -keystore "$keystore" -storepass android -alias androiddebugkey -keypass android \
    -keyalg RSA -validity 10000 -dname 'CN=Android Debug,O=Android,C=US'
fi
"$tools/apksigner" sign --ks "$keystore" --ks-pass pass:android --out "$out/readtrail.apk" "$out/aligned.apk"
printf '已生成 %s\n' "$PWD/$out/readtrail.apk"
