#!/usr/bin/env sh
set -e

# Reduce glibc malloc arena overhead for the Node runtime.
export MALLOC_ARENA_MAX="${MALLOC_ARENA_MAX:-1}"

# Append heap caps instead of replacing: a platform-provided NODE_OPTIONS
# must not silently drop the caps. Old-space is hard-capped at 512MB: both
# deployment targets (Railway, Beamup) run 1GB instances.
export NODE_OPTIONS="${NODE_OPTIONS:-} --max-old-space-size=512 --max-semi-space-size=${SEMI_SPACE_MB:-8}"

# Persistent volume (DATA_DIR) holds only the small JSON stores; regenerable
# provider snapshots and temp files live on ephemeral container disk.
# Platform volumes mount root-owned at /data, so when started as root (the
# production image) prepare the directories, hand them to node, and drop
# privileges. Local runs (root without a node user, or already non-root)
# fall through to a plain exec.
SNAPSHOT_DIR="${SNAPSHOT_DIR:-/tmp/unified-streams}"
DATA_DIR="${DATA_DIR:-/data}"

prepare_dirs() {
  mkdir -p "${DATA_DIR}" \
           "${DATA_DIR}/vega" \
           "${SNAPSHOT_DIR}/sa7" \
           "${SNAPSHOT_DIR}/nuvio" \
           "${SNAPSHOT_DIR}/vega" \
           "${SNAPSHOT_DIR}/tmp"
}

if [ "$(id -u)" = "0" ] && id node >/dev/null 2>&1 && command -v gosu >/dev/null 2>&1; then
  prepare_dirs
  chown -R node:node "${DATA_DIR}" "${SNAPSHOT_DIR}"
  exec gosu node "$@"
fi

prepare_dirs
exec "$@"
