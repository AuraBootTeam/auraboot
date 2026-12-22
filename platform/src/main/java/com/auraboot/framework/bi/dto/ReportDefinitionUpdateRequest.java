package com.auraboot.framework.bi.dto;

import com.fasterxml.jackson.databind.JsonNode;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Positive;
import lombok.Data;

/** Draft writes never create identities or change the publication state. */
@Data
public class ReportDefinitionUpdateRequest {
    @NotNull @Positive private Integer revision;
    private String title;
    @NotNull private JsonNode dsl;
}
