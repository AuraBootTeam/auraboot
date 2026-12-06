ALTER TABLE mt_org_position ALTER COLUMN org_pos_level DROP NOT NULL;

-- Older personnel records omit the type and already display as human in the directory.
UPDATE mt_org_employee SET org_emp_type = 'human' WHERE org_emp_type IS NULL;
ALTER TABLE mt_org_employee ALTER COLUMN org_emp_type SET DEFAULT 'human';
