#!/usr/bin/env sh
# Agent screenshot helper — thin wrapper so setup can whitelist one path.
exec node "$(dirname "$0")/screenshot.mjs" "$@"