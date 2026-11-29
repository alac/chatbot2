#!/usr/bin/env sh
# Agent temp cleaner — thin wrapper so setup can whitelist one path.
exec node "$(dirname "$0")/clean-tmp.mjs" "$@"