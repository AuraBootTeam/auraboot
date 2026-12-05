-- A personnel record survives removal from its department and can have no position.
ALTER TABLE mt_org_employee
    ALTER COLUMN org_emp_dept_id DROP NOT NULL,
    ALTER COLUMN org_emp_position_id DROP NOT NULL;
