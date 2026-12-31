package com.auraboot.framework.plugin.dto.imports;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

class PageSchemaDTOTitleTest {
    @Test
    void preservesImportedNamesForLocaleChangesWithoutChangingTheManifest() throws Exception {
        var page = new ObjectMapper().readValue("""
                {"name:zh-CN":"待处理通知","name:en":"Open alerts","name:fr":"Alertes"}
                """, PageSchemaDTO.class);
        assertThat(page.getEffectiveTitle()).containsExactlyInAnyOrderEntriesOf(
                Map.of("zh-CN", "待处理通知", "en-US", "Open alerts", "fr", "Alertes"));
        assertThat(page.getTitle()).isNull();
    }

    @Test
    void respectsExplicitTitlesAndExistingSingleLanguageFallback() {
        var page = PageSchemaDTO.builder().nameEn("Orders").build();
        assertThat(page.getEffectiveTitle()).isNull();
        page.setNameZhCN("订单");
        page.setTitle(Map.of("en", "My orders"));
        assertThat(page.getEffectiveTitle()).isEqualTo(page.getTitle());
    }
}
