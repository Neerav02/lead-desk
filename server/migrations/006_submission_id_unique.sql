-- One lead per form submission (incident 6).
--
-- Duplicates already exist in production, so before the unique index can go on:
--   1. archive the extra copies (nothing is deleted outright),
--   2. move their notes onto the copy that is kept,
--   3. delete the archived copies,
--   4. enforce one lead per submission_id from now on.
-- Leads with no submission_id (everything created before the field existed) are
-- left alone: they cannot be matched to a submission.

CREATE TABLE IF NOT EXISTS leads_duplicate_archive (
  id INTEGER PRIMARY KEY,
  archived_at TEXT NOT NULL,
  row_json TEXT NOT NULL
);

INSERT INTO leads_duplicate_archive (id, archived_at, row_json)
SELECT
  later.id,
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
  json_object(
    'id', later.id,
    'name', later.name,
    'email', later.email,
    'phone', later.phone,
    'message', later.message,
    'source', later.source,
    'team', later.team,
    'owner_id', later.owner_id,
    'submission_id', later.submission_id,
    'created_at', later.created_at
  )
FROM leads AS later
WHERE later.submission_id IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM leads AS first
    WHERE first.submission_id = later.submission_id
      AND first.id < later.id
  );

UPDATE notes
SET lead_id = (
  SELECT MIN(first.id)
  FROM leads AS first
  WHERE first.submission_id = (
    SELECT duplicate.submission_id FROM leads AS duplicate WHERE duplicate.id = notes.lead_id
  )
)
WHERE lead_id IN (SELECT id FROM leads_duplicate_archive);

DELETE FROM leads WHERE id IN (SELECT id FROM leads_duplicate_archive);

CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_submission_id
  ON leads (submission_id)
  WHERE submission_id IS NOT NULL;
