# PostgreSQL 17 with pgBackRest: a copy every night and every change as it happens, so the database
# can go back to any minute (ADR-0073).
FROM postgres:17
RUN apt-get update && apt-get install -y --no-install-recommends pgbackrest \
  && rm -rf /var/lib/apt/lists/* && mkdir -p /var/lib/pgbackrest /var/spool/pgbackrest \
  && chown postgres:postgres /var/lib/pgbackrest /var/spool/pgbackrest
COPY pg_hba.conf postgresql.conf /etc/kantora/
COPY pgbackrest.conf /etc/pgbackrest/pgbackrest.conf
COPY 10-owner.sh /docker-entrypoint-initdb.d/
CMD ["postgres", "-c", "config_file=/etc/kantora/postgresql.conf"]
