#!/usr/bin/env bash
set -euo pipefail
word=${2:-}
[[ $word =~ ^[a-z][a-z\'-]{0,79}$ ]] || exit 2
if [[ $1 == ipa ]]; then
    root="$PWD/.readtrail-voice"
    if [[ -x "$root/bin/espeak-ng" ]]; then
        export LD_LIBRARY_PATH="$root/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
        exec "$root/bin/espeak-ng" "--path=$root/share" -v en-gb -q --ipa "$word"
    fi
    exec espeak-ng -v en-gb -q --ipa "$word"
fi
[[ $1 == play ]] || exit 2

# Google Translate's web speech endpoint can also return HTML on rate limits.
umask 077
cache="${XDG_CACHE_HOME:-$HOME/.cache}/readtrail/google-en"
mkdir -p "$cache"
audio="$cache/$word.mp3"
if [[ ! -s "$audio" ]]; then
    tmp=$(mktemp "$cache/.audio.XXXXXXXX")
    trap 'rm -f -- "$tmp"' EXIT
    mime=$(curl -fsS --connect-timeout 4 --max-time 10 --max-filesize 1048576 \
        --get https://translate.google.com/translate_tts \
        --data-urlencode "q=$word" -d 'tl=en&client=gtx&ie=UTF-8' \
        -w '%{content_type}' -o "$tmp")
    [[ $mime == audio/mpeg* && -s $tmp ]] || exit 1
    ffmpeg -nostdin -v error -xerror -f mp3 -i "$tmp" -f null -
    mv -f -- "$tmp" "$audio"
fi
if command -v pw-play >/dev/null; then
    ffmpeg -nostdin -v error -f mp3 -i "$audio" -f wav - | pw-play -
else
    exec ffplay -f mp3 -nodisp -autoexit -loglevel error "$audio"
fi
