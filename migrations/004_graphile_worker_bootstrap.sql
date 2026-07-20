BEGIN;

-- Graphile Worker normally discovers a missing migrations table by issuing a
-- query that PostgreSQL logs as an error before recovering. Bootstrap only its
-- migration ledger here; the application migrator immediately delegates the
-- versioned worker schema migrations to Graphile Worker's own runMigrations().
CREATE SCHEMA IF NOT EXISTS graphile_worker;

CREATE TABLE IF NOT EXISTS graphile_worker.migrations (
  id integer PRIMARY KEY,
  ts timestamptz NOT NULL DEFAULT now(),
  breaking boolean NOT NULL DEFAULT false
);

COMMIT;
