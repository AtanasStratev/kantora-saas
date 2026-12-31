-- migrate:up

-- Which chains to check and when each was last checked (ADR-0067). The old form looked every
-- office up with IS NOT DISTINCT FROM, which no index serves: with 6 000 offices and 90 000
-- stored checks it read the whole table 6 000 times (44 s). One pass gives the same rows.
CREATE OR REPLACE FUNCTION app.audit_chains()
RETURNS TABLE (office_id uuid, checked_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT x.office_id, max(x.checked_at)
  FROM (SELECT o.id AS office_id, NULL::timestamptz AS checked_at FROM app.office o
        UNION ALL SELECT c.office_id, c.checked_at FROM app.audit_check c
        UNION ALL SELECT NULL, NULL) x
  GROUP BY x.office_id
$$;

-- migrate:down

CREATE OR REPLACE FUNCTION app.audit_chains()
RETURNS TABLE (office_id uuid, checked_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT x.office_id, (SELECT max(c.checked_at) FROM app.audit_check c
                       WHERE c.office_id IS NOT DISTINCT FROM x.office_id)
  FROM (SELECT o.id AS office_id FROM app.office o
        UNION SELECT c.office_id FROM app.audit_check c
        UNION SELECT NULL) x
$$;
