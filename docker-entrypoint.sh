#!/usr/bin/env sh
set -e

# Reduce glibc malloc arena overhead for the Node runtime.
export MALLOC_ARENA_MAX="${MALLOC_ARENA_MAX:-1}"

# Append heap caps instead of replacing: a platform-provided NODE_OPTIONS
# must not silently drop the caps. Old-space is hard-capped at 512MB: both
# deployment targets (Railway, Beamup) run 1GB instances.
export NODE_OPTIONS="${NODE_OPTIONS:-} --max-old-space-size=512 --max-semi-space-size=${SEMI_SPACE_MB:-8}"

# Ensure data directories exist
mkdir -p "${DATA_DIR:-/data}/tmp" \
         "${DATA_DIR:-/data}/sa7" \
         "${DATA_DIR:-/data}/nuvio" \
         "${DATA_DIR:-/data}/vega"

exec "$@"
