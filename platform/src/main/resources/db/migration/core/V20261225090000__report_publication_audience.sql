-- Keep stable role IDs. Typed publication scopes use tenant principal PIDs.
ALTER TABLE ab_report_publication ALTER COLUMN audience TYPE text USING audience::text;
ALTER TABLE ab_report_review ALTER COLUMN audience TYPE text;
