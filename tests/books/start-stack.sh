#!/usr/bin/env bash
# Adds Herald to the test stack that start-node-ci started, for the book's
# examples that run against it (tests/books/stack.test.ts), and points the
# node's Drawbridge at it. Run after the CLI tests.
#
# Herald keeps its identity in the Keymaster's wallet and creates its sign-in
# challenges as the wallet's current identity. The CLI tests leave that wallet
# in a different state for each Keymaster: the TypeScript one with no wallet,
# the Python one with a current identity the reset node no longer has. So the
# Keymaster is given a new, empty wallet first, and Herald's identity becomes
# its current one.
#
#   tests/books/start-stack.sh <gatekeeper flavor> <keymaster flavor>
#
# The flavors are those given to start-node-ci, so that no service it started
# is recreated with other settings.
set -e
cd "$(git rev-parse --show-toplevel)"
source .env

export ARCHON_GATEKEEPER_FLAVOR="${1:-${ARCHON_GATEKEEPER_FLAVOR:-ts}}"
export ARCHON_KEYMASTER_FLAVOR="${2:-${ARCHON_KEYMASTER_FLAVOR:-ts}}"
source tests/cli-tests/node-ci-env.sh

export ARCHON_HERALD_URL=http://herald:4230
export ARCHON_HERALD_SESSION_SECRET=book-examples-session-secret
export ARCHON_HERALD_TOR_PROXY=

# The wallet is replaced, so the script refuses a wallet it did not create:
# one holding an identity the node still resolves, other than Herald's. The
# CLI tests leave either no wallet or identities the reset node no longer has.
ARCHON_ADMIN_API_KEY="${ARCHON_ADMIN_API_KEY}" ARCHON_HERALD_NAME="${ARCHON_HERALD_NAME:-}" KEYMASTER="http://localhost:${ARCHON_KEYMASTER_PORT:-4226}/api/v1" node --input-type=module -e '
const base = process.env.KEYMASTER;
const headers = { "x-archon-admin-key": process.env.ARCHON_ADMIN_API_KEY };
// A wallet that cannot be inspected is not replaced. An identity the node no
// longer has is answered 404 by the TypeScript Keymaster and 400 by the
// Python one; any other failure stops the script.
const refuse = (why) => { console.error(`${why}. Refusing to replace the Keymaster wallet.`); process.exit(1); };
const listed = await fetch(`${base}/ids`, { headers });
if (!listed.ok) refuse(`Listing the identities in the wallet failed with ${listed.status}`);
const { ids = [] } = await listed.json();
for (const id of ids) {
    if (id === (process.env.ARCHON_HERALD_NAME || "herald")) continue;
    const resolved = await fetch(`${base}/did/${encodeURIComponent(id)}`, { headers });
    if (resolved.status === 404 || resolved.status === 400) continue;
    if (!resolved.ok) refuse(`Resolving ${id} failed with ${resolved.status}`);
    if ((await resolved.json()).docs?.didDocument) {
        console.error(`The Keymaster wallet holds ${id}, which the node resolves: not a wallet this script created. Refusing to replace it.`);
        process.exit(1);
    }
}
'

curl -fsS -X POST "http://localhost:${ARCHON_KEYMASTER_PORT:-4226}/api/v1/wallet/new" \
  -H "x-archon-admin-key: ${ARCHON_ADMIN_API_KEY}" \
  -H 'content-type: application/json' \
  -d '{"overwrite": true}' > /dev/null

mkdir -p data/herald
chmod a+rwx data/herald

compose=(docker compose -f docker-compose.yml -f tests/books/herald.compose.yml)
"${compose[@]}" build herald
"${compose[@]}" up -d --wait --wait-timeout 180 herald drawbridge
"${compose[@]}" ps
