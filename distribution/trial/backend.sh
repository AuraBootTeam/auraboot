#!/bin/sh
set -eu
export DATABASE_PASSWORD="$(cat /db-key/password)"
export JWT_SECRET="$(cat /api-keys/jwt)"
export FIELD_ENCRYPTION_KEY="$(cat /api-keys/field)"
export OPEN_PLATFORM_PROTOCOL_SIGNING_KEY="$(cat /api-keys/protocol)"
: "${DATABASE_PASSWORD:?}" "${JWT_SECRET:?}" "${FIELD_ENCRYPTION_KEY:?}" "${OPEN_PLATFORM_PROTOCOL_SIGNING_KEY:?}"
exec java $JAVA_OPTS -jar app.jar
