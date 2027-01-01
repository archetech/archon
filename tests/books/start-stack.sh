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
