# The services' settings for the test stack, which start-node-ci and
# tests/books/start-stack.sh share: a service recreated by one with other
# settings than the other gave it would lose them. Both set
# ARCHON_GATEKEEPER_FLAVOR and ARCHON_KEYMASTER_FLAVOR before sourcing it.

case "$ARCHON_GATEKEEPER_FLAVOR" in
  rust)            export ARCHON_GATEKEEPER_FLAVOR="rust" ;;
  ts|typescript)   export ARCHON_GATEKEEPER_FLAVOR="ts" ;;
  *)
    echo "Unknown gatekeeper flavor: $ARCHON_GATEKEEPER_FLAVOR (expected: ts | rust)"
    exit 1
    ;;
esac

case "$ARCHON_KEYMASTER_FLAVOR" in
  py|python)       export ARCHON_KEYMASTER_FLAVOR="py" ;;
  ts|typescript)   export ARCHON_KEYMASTER_FLAVOR="ts" ;;
  *)
    echo "Unknown keymaster flavor: $ARCHON_KEYMASTER_FLAVOR (expected: ts | py)"
    exit 1
    ;;
esac

export GIT_COMMIT=$(git rev-parse --short HEAD 2>/dev/null || echo "unknown")

# The Cashu integration tests use the node mint through Drawbridge. Its fakewallet
# backend settles quotes without Lightning, and the advertised URL only has to
# be https: Keymaster reaches this mint through its node URL, not that host.
export ARCHON_CASHU_MINT_BACKEND=fakewallet
export ARCHON_CASHU_MINT_URL=http://cashu-mint:8085
export ARCHON_DRAWBRIDGE_PUBLIC_HOST=https://mint.invalid
export ARCHON_KEYMASTER_GATEKEEPER_URL=http://drawbridge:4222

# Locked sends travel through the DIDComm relay. Both identities' mailboxes are on
# this node, so nothing leaves it and no Tor proxy is needed.
export ARCHON_DIDCOMM_URL=http://didcomm:4236
export ARCHON_DIDCOMM_TOR_PROXY=

# The book's stack examples (tests/books/stack.test.ts) use the node mint from
# in-process wallets, without the admin key, as a user's wallet does, and
# several of them in one minute.
export ARCHON_DRAWBRIDGE_CASHU_PER_SOURCE=1200
