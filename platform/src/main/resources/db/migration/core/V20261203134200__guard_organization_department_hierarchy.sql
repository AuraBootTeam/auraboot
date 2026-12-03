CREATE FUNCTION check_organization_department_parent() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    ancestor_pid varchar(26) := NEW.org_dept_parent_id;
    visited varchar(26)[] := ARRAY[NEW.pid];
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF NEW.org_dept_parent_id IS NOT DISTINCT FROM OLD.org_dept_parent_id THEN
            RETURN NEW;
        END IF;
    END IF;

    WHILE ancestor_pid IS NOT NULL LOOP
        IF ancestor_pid = ANY(visited) THEN
            RAISE EXCEPTION 'A department cannot be placed under itself or a descendant'
                USING ERRCODE = '23514', CONSTRAINT = 'org_department_acyclic_parent';
        END IF;

        visited := array_append(visited, ancestor_pid);

        -- Lock every checked ancestor so concurrent moves cannot form a cycle.
        SELECT department.org_dept_parent_id INTO ancestor_pid
        FROM mt_org_department AS department
        WHERE department.pid = ancestor_pid
          AND department.tenant_id = NEW.tenant_id
          AND NOT department.deleted_flag
        FOR SHARE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'The parent department must be active in the same tenant'
                USING ERRCODE = '23503', CONSTRAINT = 'org_department_parent_tenant';
        END IF;
    END LOOP;

    RETURN NEW;
END;
$$;

CREATE TRIGGER org_department_parent_guard
BEFORE INSERT OR UPDATE OF org_dept_parent_id ON mt_org_department
FOR EACH ROW EXECUTE FUNCTION check_organization_department_parent();
