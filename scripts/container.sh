#!/bin/sh
set -eu
if [ "$(id -u)" = 0 ]; then
    if ! [ "$USER_ID" -gt 0 ] || ! [ "$GROUP_ID" -gt 0 ]; then
        echo 'Set USER_ID and GROUP_ID to non-root numeric IDs.' >&2
        exit 1
    fi
    mkdir -p /config
    chown "$USER_ID:$GROUP_ID" /config
    exec gosu "$USER_ID:$GROUP_ID" "$0" "$@"
fi
# gosu sets HOME=/ for a UID without a passwd entry; omp and Arkride keep their state under HOME.
export HOME=/config
if [ "${0##*/}" = arkride-login ]; then
    exec omp login
fi
umask 077
mkdir -p "$ARKRIDE_DATA"
cd "$ARKRIDE_DATA"
if [ ! -e server.key ] && [ ! -e server.crt ]; then
    openssl req -x509 -newkey rsa:3072 -nodes -days 365 -subj '/CN=arkride' \
        -addext 'subjectAltName=DNS:arkride,DNS:localhost,IP:127.0.0.1' \
        -keyout server.key -out server.crt
fi
cd /opt/arkride
umask 022
exec node dist/main/main.cjs
