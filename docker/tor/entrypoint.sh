#!/bin/sh
# Runs Tor as the SOCKS proxy for the other services and publishes the onion
# services listed in TOR_SERVICES (see services.sh). The container lives
# exactly as long as Tor does.
set -eu

. "${TOR_SERVICES_LIB:-/usr/local/lib/archon/tor-services.sh}"

TORRC=${TORRC:-/etc/tor/torrc}
HOSTNAME_DIR=${HOSTNAME_DIR:-/tor-hostname}

services=$(tor_services)

mkdir -p "$HS_ROOT" "$DATA_DIR"
for name in $(echo "$services" | cut -d' ' -f1); do
    mkdir -p "$HS_ROOT/$name"
done
chown -R tor:tor "$(dirname "$HS_ROOT")"
chmod 700 "$HS_ROOT" "$DATA_DIR"
for name in $(echo "$services" | cut -d' ' -f1); do
    chmod 700 "$HS_ROOT/$name"
done

# Each target is resolved here and again below: a restarted service can come
# back on a different address.
resolved=$(echo "$services" | resolve_services | keep_served "")
echo "$resolved" | write_torrc > "$TORRC"

start_tor() {
    su-exec tor tor -f "$TORRC" &
    pid=$!
}

# Tor installs its SIGHUP handler a moment after starting, even after its SOCKS
# port opens, and until then SIGHUP kills it. The kernel lists the signals a
# process catches in SigCgt, where SIGHUP is the lowest bit.
catches_hup() {
    last=$(awk '/^SigCgt/ { print substr($2, length($2)) }' "/proc/$pid/status" 2>/dev/null)
    [ -n "$last" ] && [ $((0x$last & 1)) -eq 1 ]
}

stopping=
# Forward the stop signal, then let Tor finish shutting down before exiting.
trap 'stopping=1; kill -TERM "$pid" 2>/dev/null || true' TERM INT

start_tor
published=
while :; do
    # The container lives exactly as long as Tor does.
    if ! kill -0 "$pid" 2>/dev/null || [ -n "$stopping" ]; then
        status=0
        wait "$pid" || status=$?
        exit "$status"
    fi
    now=$(echo "$services" | resolve_services)
    current=$(echo "$now" | keep_served "$resolved")
    if [ "$current" != "$resolved" ]; then
        if adds_service "$resolved" "$current"; then
            # An onion service added by a reload has stayed unreachable for
            # many minutes, while one in Tor's first torrc is reachable at
            # once, so Tor starts again with it there.
            resolved=$current
            echo "$resolved" | write_torrc > "$TORRC"
            echo '[tor] restarting to add an onion service'
            kill -TERM "$pid" 2>/dev/null || true
            wait "$pid" || true
            [ -n "$stopping" ] && exit 0
            start_tor
            echo "$resolved" | sed -n 's/^\([^ ]*\) [^ ]* \(.*\)$/[tor] serving \1 at \2/p'
        # A changed address waits for Tor to take the reload.
        elif catches_hup; then
            resolved=$current
            echo "$resolved" | write_torrc > "$TORRC"
            kill -HUP "$pid" 2>/dev/null || true
            echo "$resolved" | sed -n 's/^\([^ ]*\) [^ ]* \(.*\)$/[tor] serving \1 at \2/p'
        fi
    fi
    # Drawbridge reads its onion hostname from this volume. The directory
    # keeps its hostname file between runs, so it is only current once this
    # Tor is serving the onion.
    hostname=$HS_ROOT/drawbridge/hostname
    if echo "$resolved" | grep -q '^drawbridge ' && [ -f "$hostname" ] && [ "$(cat "$hostname")" != "$published" ]; then
        published=$(cat "$hostname")
        cp "$hostname" "$HOSTNAME_DIR/hostname"
        chmod 644 "$HOSTNAME_DIR/hostname"
        echo '[tor] Published onion hostname'
    fi
    # Poll quickly while a listed service has not resolved, a change waits
    # for Tor, or Drawbridge's onion is unpublished; then settle.
    if [ "$(echo "$now" | grep -c .)" -lt "$(echo "$services" | grep -c .)" ] ||
        [ "$current" != "$resolved" ] ||
        { [ -z "$published" ] && echo "$services" | grep -q '^drawbridge '; }; then
        pause=2
    else
        pause=30
    fi
    # A second at a time, so that Tor exiting ends the container at once.
    # Waiting on each sleep lets the stop signal through at once too.
    while [ "$pause" -gt 0 ] && [ -z "$stopping" ] && kill -0 "$pid" 2>/dev/null; do
        sleep 1 &
        wait $! || true
        pause=$((pause - 1))
    done
done
