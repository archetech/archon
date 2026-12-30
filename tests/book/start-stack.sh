#!/usr/bin/env bash
# Adds Herald to the test stack that start-node-ci started, for the book's
# examples that run against it (tests/book/stack.test.ts), and points the
# node's Drawbridge at it. Run after the CLI tests, which reset the node and
# the Keymaster's wallet, where Herald keeps its identity.
#
#   tests/book/start-stack.sh <gatekeeper flavor> <keymaster flavor>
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

mkdir -p data/herald
chmod a+rwx data/herald

compose=(docker compose -f docker-compose.yml -f tests/book/herald.compose.yml)
"${compose[@]}" build herald
"${compose[@]}" up -d --wait --wait-timeout 180 herald drawbridge
"${compose[@]}" ps
