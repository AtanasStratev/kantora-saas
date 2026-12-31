SELECT json_build_object(
  'walMb', (SELECT round(sum(size) / 1048576) FROM pg_ls_waldir()),
  'archived', (SELECT last_archived_time FROM pg_stat_archiver),
  'archiveFailed', (SELECT last_failed_time FROM pg_stat_archiver),
  'auditBroken', (SELECT count(*) FROM (SELECT DISTINCT ON (office_id) result FROM app.audit_check
                                        ORDER BY office_id, id DESC) c WHERE result <> 'ok'),
  'auditAt', (SELECT max(checked_at) FROM app.audit_check),
  'jobsFailed', (SELECT count(*) FROM pgboss.job
                 WHERE state = 'failed' AND completed_on > now() - interval '24 hours'),
  'legal', (SELECT json_agg(json_build_object('key', key, 'validFrom', valid_from::text,
                                              'validTo', valid_to::text,
                                              'verifiedAt', verified_at::date::text))
            FROM app.legal_parameter))
