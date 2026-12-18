-- Preserve single principals as-is. Additional principals belong to the same audience kind.
ALTER TABLE ab_report_folder
    ADD COLUMN allow_print boolean NOT NULL DEFAULT false,
    ADD COLUMN allow_share boolean NOT NULL DEFAULT false,
    ADD COLUMN additional_subjects varchar(100)[] NOT NULL DEFAULT '{}',
    ADD CONSTRAINT ab_report_folder_subject_count CHECK (
        cardinality(additional_subjects) <= 19 AND (kind <> 'all' OR cardinality(additional_subjects) = 0)
    );
