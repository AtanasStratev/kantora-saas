-- migrate:up

-- The columns a user has hidden in the lists (ADR-0080): {"vat": ["entry"]}. Hidden and not shown
-- ones are kept, so a column added later appears by itself.
ALTER TABLE app.user_preference
  ADD COLUMN hidden_columns jsonb NOT NULL DEFAULT '{}'
  CONSTRAINT user_preference_hidden_columns_check
    CHECK (jsonb_typeof(hidden_columns) = 'object' AND length(hidden_columns::text) <= 4000);

-- migrate:down

ALTER TABLE app.user_preference DROP COLUMN hidden_columns;
