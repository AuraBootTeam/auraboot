#!/bin/sh
# Run from the release build context with the trial packaging overlay.
set -eu
: "${CORE:?provide a verified Core base}" "${WEB:?provide a verified frontend base}"
for pair in database:db backend:core frontend:web; do
  docker build --build-arg CORE="$CORE" --build-arg WEB="$WEB" \
    --target "${pair%:*}" -f distribution/trial/Dockerfile \
    -t "${AURA_REGISTRY:-auraboot-local}/trial-${pair#*:}:1.0.0-3" .
done
