#!/bin/sh
# Starts the node's Cashu mint (cdk-mintd, the `cashu` profile).
#
# cdk-mintd keeps its configuration in its database. On the first start this
# script generates the mint's seed, writes a TOML document from the
# environment and imports it with `config init`; later starts run the mint as
# configured, and changing the environment has no effect (see
# docs/deployment.md for changing a running mint), except that a mint
# initialized with another backend refuses to start when BACKEND is cln.
set -eu

DATA=${CDK_MINTD_WORK_DIR:-/data}
BACKEND=${BACKEND:-fakewallet}
MINT_URL=${MINT_URL:-}
MINT_NAME=${MINT_NAME:-Archon mint}
MINT_DESCRIPTION=${MINT_DESCRIPTION:-}
MIN_MINT=${MIN_MINT:-1}
MAX_MINT=${MAX_MINT:-10000}
MIN_MELT=${MIN_MELT:-1}
MAX_MELT=${MAX_MELT:-10000}
INPUT_FEE_PPK=${INPUT_FEE_PPK:-0}
LN_FEE_PERCENT=${LN_FEE_PERCENT:-0.02}
LN_RESERVE_FEE_MIN=${LN_RESERVE_FEE_MIN:-2}
CLN_RPC=${CLN_RPC:-/cln/lightning-rpc}

die() {
    echo "[cashu-mint] ERROR: $*" >&2
    exit 1
}

positive_int() {
    case "$2" in
        ''|*[!0-9]*) die "$1 must be a non-negative integer, not '$2'" ;;
    esac
}

# A TOML basic string. Backslashes and quotes are escaped; control characters,
# newlines included, are refused rather than encoded.
toml_string() {
    case "$2" in
        *[[:cntrl:]]*) die "$1 must not contain control characters" ;;
    esac
    printf '"%s"' "$(printf '%s' "$2" | sed 's/\\/\\\\/g; s/"/\\"/g')"
}

# The cln backend reaches the node through the RPC relay that the CLN
# container opens when ARCHON_CLN_RPC_SHARE=true. The CLN container removes
# the relay's socket when it starts and creates it again once lightningd's own
# RPC socket exists. cdk-mintd starts without the socket and then retries every
# few hundred milliseconds, logging each failure, so the mint waits for it
# first. It does not wait for CLN to be healthy: CLN's health includes reaching
# its onion through Tor, which can take minutes or fail without affecting the
# RPC.
wait_for_socket() {
    [ -S "$1" ] && return 0
    echo "[cashu-mint] Waiting for the CLN RPC socket at $1; the cln backend needs the lightning profile and ARCHON_CLN_RPC_SHARE=true"
    waited=0
    until [ -S "$1" ]; do
        sleep 2
        waited=$((waited + 2))
        if [ $((waited % 600)) -eq 0 ]; then
            echo "[cashu-mint] Still waiting for the CLN RPC socket at $1 after ${waited}s"
        fi
    done
    echo "[cashu-mint] Found the CLN RPC socket at $1 after ${waited}s"
}

# The value of KEY in [SECTION] of a configuration document, for a quoted
# string value. `config show` prints the document as it was applied, so the
# reader allows indentation, either quote and a comment after the section
# header or the value.
config_value() {
    printf '%s\n' "$3" | sed -nE "/^[[:space:]]*\\[$1\\][[:space:]]*(#.*)?\$/,/^[[:space:]]*\\[/{
        s/^[[:space:]]*$2[[:space:]]*=[[:space:]]*\"([^\"]*)\".*\$/\\1/p
        s/^[[:space:]]*$2[[:space:]]*=[[:space:]]*'([^']*)'.*\$/\\1/p
    }" | head -n 1
}

# Secrets and the database are the mint's funds.
umask 077

state=$(cdk-mintd --work-dir "$DATA" config show 2>&1) && initialized=true || initialized=false

if [ "$initialized" = false ]; then
    # Only a database that was never configured is initialized here. Any other
    # failure to read the configuration must not be met with `config init`.
    case "$state" in
        *"not initialized"*) ;;
        *) die "cannot read the mint configuration: $state" ;;
    esac

    # The environment matters only now; a configured mint runs from its
    # database, so these are not checked on later starts.
    case "$BACKEND" in
        fakewallet|cln) ;;
        *) die "ARCHON_CASHU_MINT_BACKEND must be fakewallet or cln, not '$BACKEND'" ;;
    esac
    [ -n "$MINT_URL" ] || die "MINT_URL is required"
    for name in MIN_MINT MAX_MINT MIN_MELT MAX_MELT INPUT_FEE_PPK LN_RESERVE_FEE_MIN; do
        eval "positive_int \"ARCHON_CASHU_MINT_$name\" \"\$$name\""
    done
    url=$(toml_string MINT_URL "$MINT_URL")
    mint_name=$(toml_string ARCHON_CASHU_MINT_NAME "$MINT_NAME")
    description=$(toml_string ARCHON_CASHU_MINT_DESCRIPTION "$MINT_DESCRIPTION")

    # The signing seed: 32 random bytes, hex-encoded. cdk-mintd uses the file's
    # bytes as the BIP32 master seed. With the database, it is what restores
    # the mint.
    if [ ! -s "$DATA/seed" ]; then
        head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$DATA/seed"
        echo "[cashu-mint] Generated a new mint seed in $DATA/seed; back it up"
    fi

    {
        echo '[info]'
        echo "url = $url"
        echo 'listen_host = "0.0.0.0"'
        echo 'listen_port = 8085'
        echo "seed = \"file:$DATA/seed\""
        echo "input_fee_ppk = $INPUT_FEE_PPK"
        echo
        echo '[info.logging]'
        echo 'output = "stderr"'
        echo
        echo '[mint_info]'
        echo "name = $mint_name"
        [ -n "$MINT_DESCRIPTION" ] && echo "description = $description"
        echo
        echo '[database]'
        echo 'engine = "sqlite"'
        echo
        echo '[payment_backend]'
        echo "backend = \"$BACKEND\""
        echo 'unit = "sat"'
        echo "min_mint = $MIN_MINT"
        echo "max_mint = $MAX_MINT"
        echo "min_melt = $MIN_MELT"
        echo "max_melt = $MAX_MELT"
        echo
        if [ "$BACKEND" = cln ]; then
            echo '[cln]'
            echo "rpc_path = \"$CLN_RPC\""
            echo 'bolt12 = false'
            echo "fee_percent = $LN_FEE_PERCENT"
            echo "reserve_fee_min = $LN_RESERVE_FEE_MIN"
        else
            echo '[fake_wallet]'
            echo "fee_percent = $LN_FEE_PERCENT"
            echo "reserve_fee_min = $LN_RESERVE_FEE_MIN"
            echo 'custom_payment_methods = []'
        fi
    } > "$DATA/mint.toml"

    cdk-mintd --work-dir "$DATA" config validate --file "$DATA/mint.toml"
    cdk-mintd --work-dir "$DATA" config init --new-mint --file "$DATA/mint.toml"
    echo "[cashu-mint] Initialized a $BACKEND mint at $MINT_URL"
    if [ "$BACKEND" = cln ]; then
        wait_for_socket "$CLN_RPC"
    fi
else
    # A configured mint runs from its database, so the backend and socket
    # path come from the stored configuration, not the environment. Drawbridge
    # accepts this mint's tokens as payment only when ARCHON_CASHU_MINT_BACKEND
    # is cln, so a mint with another stored backend must not run under it.
    stored=$(config_value payment_backend backend "$state")
    if [ "$BACKEND" = cln ] && [ "$stored" != cln ]; then
        die "ARCHON_CASHU_MINT_BACKEND is cln, but this mint was initialized with the '${stored:-unknown}' backend; set it to the mint's backend (see docs/deployment.md)"
    fi
    if [ "$stored" = cln ]; then
        rpc=$(config_value cln rpc_path "$state")
        wait_for_socket "${rpc:-$CLN_RPC}"
    fi
fi

exec cdk-mintd --work-dir "$DATA"
