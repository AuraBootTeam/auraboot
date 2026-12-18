-- Subtree grants require an explicit choice. Direct grants retain their scope.
ALTER TABLE ab_report_folder DROP CONSTRAINT ab_report_folder_kind_check,
    ADD CONSTRAINT ab_report_folder_kind_check
    CHECK (kind IN ('all', 'role', 'user', 'department', 'department_tree'));
