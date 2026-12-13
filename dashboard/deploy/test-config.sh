#!/bin/sh
# Exercise the entrypoint with synthetic keys and capture its output in memory.
set -eu
cd "$(dirname "$0")"
generate() {
  script=$(sed -e '/^mkdir -p/,$d' config.sh)
  key=$(printf '%064d' 1)
  env -i PATH="$PATH" DEADHOP_SERVER_PUBKEY="$key" DEADHOP_ADMIN_PUBKEY="$key" "$@" \
    sh -c "$script
    printf '%s%s' \"\$json\" \"\$extra\""
}
reject() {
  if generate "$@" >/dev/null 2>&1; then echo "unexpected publication" >&2; exit 1; fi
}
page=DEADHOP_DASHBOARD_RELAYS=wss://public.example
for private in wss://admin.internal wss://10.0.0.1 wss://host.local wss://host.onion wss://host.i2p wss://host.fips 'wss://[fd00::1]'; do
  reject "DEADHOP_RELAYS=$private"
  reject "$page" "DEADHOP_DASHBOARD_ADMIN_RELAYS=$private"
  public=$(generate "$page" "DEADHOP_RELAYS=$private")
  case "$public" in *"$private"*) exit 1 ;; esac
  case "$public" in *public.example*) ;; *) exit 1 ;; esac
  operator=$(generate "$page" DEADHOP_DASHBOARD_OPERATOR_ONLY=true "DEADHOP_DASHBOARD_ADMIN_RELAYS=$private")
  case "$operator" in *"$private"*) ;; *) exit 1 ;; esac
done
reject 'DEADHOP_DASHBOARD_RELAYS=wss://user@relay.example'
reject 'DEADHOP_DASHBOARD_RELAYS=wss://relay.example?token=example'
reject "$page" DEADHOP_DASHBOARD_OPERATOR_ONLY=invalid
grep -Fq 'location = /relays.json { return 404; }' nginx.conf
