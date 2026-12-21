-- Migration 003 added notes.content but never filled it in: its UPDATE was
-- guarded by `WHERE content IS NOT NULL`, and on a freshly added column every
-- row is NULL, so nothing was copied across. 003 has already run in production
-- and must not be edited, so the backfill is a new migration.
UPDATE notes SET content = body WHERE content IS NULL;
