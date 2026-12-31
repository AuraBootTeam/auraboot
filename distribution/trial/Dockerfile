ARG CORE=auraboot-local/core:1.0.0
ARG WEB=auraboot-local/web:1.0.0
FROM pgvector/pgvector:pg16 AS database
COPY platform/src/main/resources/db/snapshots/schema-current.sql /auraboot-bootstrap/schema-current.sql
COPY scripts/docker/postgres-init.sh /docker-entrypoint-initdb.d/01-schema.sh
COPY scripts/docker/postgres-health.sh /usr/local/bin/auraboot-postgres-health.sh
RUN chmod 644 /docker-entrypoint-initdb.d/01-schema.sh

FROM ${CORE} AS backend
USER root
RUN chown appuser:appuser /app/data
USER appuser
COPY distribution/trial/backend.sh /trial/backend.sh
ENTRYPOINT ["sh", "/trial/backend.sh"]

FROM ${WEB} AS frontend
USER root
RUN apk add --no-cache bash python3 curl
COPY scripts/quickstart.sh scripts/project-delivery-demo.sh /trial/scripts/
COPY scripts/application/core-admin-session.py scripts/application/case-role-navigation.py /trial/scripts/application/
COPY plugins/project-management/scripts /trial/plugins/project-management/scripts
COPY plugins/project-management/config /trial/plugins/project-management/config
COPY plugins/project-management/examples /trial/plugins/project-management/examples
COPY plugins/component-atlas /trial/plugins/component-atlas
COPY distribution/trial/*.py distribution/trial/setup.html /trial/
RUN mkdir /trial/state && chown 1001:1001 /trial/state
USER appuser
ENTRYPOINT ["python3", "/trial/start.py"]
CMD ["./node_modules/.bin/tsx", "--import", "./instrumentation.server.mjs", "app/server/bff.server.ts"]
