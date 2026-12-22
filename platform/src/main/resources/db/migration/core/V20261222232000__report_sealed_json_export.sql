-- Interactive exports only. Scheduled subscriptions keep their PDF/XLSX contract.
ALTER TABLE ab_report_job DROP CONSTRAINT ab_report_job_format_check,
    ADD CONSTRAINT ab_report_job_format_check CHECK (format IN ('pdf','xlsx','view','json'));
