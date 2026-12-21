-- The leads list joins notes and users and orders by created_at. Without these
-- the join scans the notes table once per lead.
CREATE INDEX IF NOT EXISTS idx_notes_lead_id ON notes (lead_id);
CREATE INDEX IF NOT EXISTS idx_leads_created_at ON leads (created_at);
CREATE INDEX IF NOT EXISTS idx_leads_team_created_at ON leads (team, created_at);
CREATE INDEX IF NOT EXISTS idx_leads_owner_id ON leads (owner_id);
