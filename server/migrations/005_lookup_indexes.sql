CREATE INDEX leads_created_at ON leads(created_at);
CREATE INDEX notes_by_lead ON notes(lead_id, created_at);
