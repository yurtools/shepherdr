#!/usr/bin/env bash
# Hide the Assistant view; preserve its agent, workers, and space.
exec python3 "$(dirname "$0")/hide-assistant.py" "$@"
