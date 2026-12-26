package com.auraboot.framework.agent.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.networknt.schema.JsonSchemaFactory;
import com.networknt.schema.SpecVersion;
import java.util.Map;

/** Local-only schema resolution. Do not echo potentially sensitive input values. */
final class ToolInputContract {
    private ToolInputContract() {}

    private static final JsonSchemaFactory FACTORY = JsonSchemaFactory.getInstance(SpecVersion.VersionFlag.V202012,
            builder -> builder.schemaLoaders(loaders -> loaders.values(values -> {
                values.clear();
                values.add(uri -> { throw new IllegalArgumentException("External schemas disabled"); });
            })));

    static String validate(Map<String, Object> schema, Map<String, Object> input, ObjectMapper mapper) {
        if (schema == null || schema.isEmpty()) return null;
        try {
            JsonNode definition = mapper.valueToTree(schema);
            JsonNode value = mapper.valueToTree(input == null ? Map.of() : input);
            var errors = FACTORY.getSchema(definition).validate(value);
            return errors.stream().map(error -> error.getInstanceLocation() + " violates " + error.getType())
                    .sorted().findFirst().orElse(null);
        } catch (RuntimeException invalid) {
            return "Invalid or external tool schema";
        }
    }
}
