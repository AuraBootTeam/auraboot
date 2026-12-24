package com.auraboot.framework.decision.service;

import com.auraboot.framework.decision.dto.DecisionModelFieldDTO;
import com.auraboot.framework.decision.dto.DecisionFactCatalogDTO;

import java.util.List;

/**
 * Builds the DecisionOps data-model field catalogue from persisted decision metadata.
 */
public interface DecisionModelFieldService {

    List<DecisionModelFieldDTO> listFields();

    DecisionFactCatalogDTO getFactCatalog(String modelCode);

    DecisionFactCatalogDTO getAuditCatalog(String modelCode, java.util.Set<String> names,
            java.util.function.Predicate<com.auraboot.framework.decision.dto.DecisionFactDTO> matches);
}
