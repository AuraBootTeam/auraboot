-- Preserve the existing single-relation witness while adding all shared-original witnesses.
ALTER TABLE ab_installed_original_compensation
    ADD COLUMN relation_witnesses JSONB NOT NULL DEFAULT '[]'::jsonb;
UPDATE ab_installed_original_compensation
SET relation_witnesses = jsonb_build_array(jsonb_build_object(
    'model', relation_model, 'recordPid', relation_record, 'field', relation_field))
WHERE relation_model IS NOT NULL;
ALTER TABLE ab_installed_original_compensation ADD CONSTRAINT installed_original_relation_witnesses_bounded
    CHECK (jsonb_typeof(relation_witnesses) = 'array' AND jsonb_array_length(relation_witnesses) <= 16);
