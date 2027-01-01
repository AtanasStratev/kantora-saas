-- migrate:up
-- Garnishments by what decides their limit (ГПК, чл. 446; ADR-0082): without children to support
-- (the existing kind), with children, and current maintenance.
ALTER TABLE app.payroll_item DROP CONSTRAINT payroll_item_kind_check;
ALTER TABLE app.payroll_item ADD CONSTRAINT payroll_item_kind_check CHECK (kind IN (
  'bonus', 'permanent', 'overtime', 'night', 'holiday', 'on_call', 'substitution', 'other_pay',
  'social_cash', 'indemnity_notice', 'indemnity_leave', 'indemnity_retirement', 'aid_treatment',
  'advance', 'garnishment', 'garnishment_children', 'maintenance',
  'overpaid', 'liability', 'loan', 'third_party'));

-- migrate:down
-- The new kinds go back to the one garnishment: the amounts stay. The trigger forbids a change of
-- the kind, so it rests for this statement; the change is audited.
SELECT set_config('app.system_actor', 'migration:garnishment_kinds', true);
ALTER TABLE app.payroll_item DISABLE TRIGGER check_payroll_item;
UPDATE app.payroll_item SET kind = 'garnishment' WHERE kind IN ('garnishment_children', 'maintenance');
ALTER TABLE app.payroll_item ENABLE TRIGGER check_payroll_item;
ALTER TABLE app.payroll_item DROP CONSTRAINT payroll_item_kind_check;
ALTER TABLE app.payroll_item ADD CONSTRAINT payroll_item_kind_check CHECK (kind IN (
  'bonus', 'permanent', 'overtime', 'night', 'holiday', 'on_call', 'substitution', 'other_pay',
  'social_cash', 'indemnity_notice', 'indemnity_leave', 'indemnity_retirement', 'aid_treatment',
  'advance', 'garnishment', 'overpaid', 'liability', 'loan', 'third_party'));
