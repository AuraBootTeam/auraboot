CREATE TABLE ab_business_number_counter (
    series_key varchar(96) NOT NULL,
    reset_period varchar(7) NOT NULL CHECK (reset_period IN ('DAILY', 'MONTHLY', 'YEARLY', 'NEVER')),
    period_start date NOT NULL,
    last_number bigint NOT NULL CHECK (last_number > 0),
    PRIMARY KEY (series_key, reset_period, period_start)
);
