#!/usr/bin/env bash
# Runs the record merge check on the computer's JVM, with the json.org library standing in for Android's.
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
[[ -n ${JAVA_HOME:-} ]] && PATH=$JAVA_HOME/bin:$PATH
out=build/test
jar=$out/json-20240303.jar
mkdir -p "$out"
[[ -f $jar ]] || curl -sSfL -o "$jar" https://maven.aliyun.com/repository/public/org/json/json/20240303/json-20240303.jar
javac -classpath "$jar" -d "$out" src/app/readtrail/{Records,ShelfLayout,Vocab}.java test/{RecordsTest,ShelfLayoutTest,VocabTest}.java
java -classpath "$out:$jar" app.readtrail.RecordsTest
java -classpath "$out:$jar" app.readtrail.ShelfLayoutTest
java -classpath "$out:$jar" app.readtrail.VocabTest
