-- Transactional high-water marks for opted-in, tenant-local document codes.
CREATE TABLE ab_command_code_counter (
    tenant_id bigint NOT NULL,
    table_name text NOT NULL,
    field_code text NOT NULL,
    code_prefix text NOT NULL,
    last_value bigint NOT NULL CHECK (last_value > 0),
    PRIMARY KEY (tenant_id, table_name, field_code, code_prefix)
);
