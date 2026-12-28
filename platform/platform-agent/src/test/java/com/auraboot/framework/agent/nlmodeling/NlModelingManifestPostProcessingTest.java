package com.auraboot.framework.agent.nlmodeling;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.agent.dto.LlmChatRequest;
import com.auraboot.framework.agent.dto.LlmChatResponse;
import com.auraboot.framework.agent.provider.LlmProvider;
import com.auraboot.framework.agent.provider.LlmProviderFactory;
import com.auraboot.framework.agent.nlmodeling.dto.NlModelingRequest;
import com.auraboot.framework.agent.nlmodeling.dto.NlModelingResponse;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

/**
 * Pure unit tests for the deterministic conformance post-processing in
 * {@link NlModelingService#buildPluginManifestJson} — closes Prompt-to-App
 * import gaps ④ (dicts channel), ⑤/⑦ (command.type / field.dataType case) and
 * ⑧ (dynamic-menu pageKey), ⑨ (canonical model permissions), and ⑩ (complete CRUD pages)
 * without an LLM or DB.
 */
class NlModelingManifestPostProcessingTest {

    @Test
    void previewKeepsSplitArraysAndRejectsAmbiguousOrMalformedResources() {
        var result = service.parseGeneratedDsl("""
                {"pluginCode":"work","resources":{"models":[{"code":"device"}]},
                 "fields":[{"code":"name","dataType":"STRING"}],
                 "bindings":[{"modelCode":"device","fieldCode":"name"}],
                 "commands":[{"modelCode":"device","type":"create","code":"work:create_device"}]}
                """);
        assertNull(result.getValidationErrors());
        assertEquals(1, result.getResources().getFields().size());
        NlModelingService.completeBoundPages(result, NlModelingRequest.Options.builder().build());
        assertEquals(3, result.getResources().getPages().size());
        assertNotNull(service.parseGeneratedDsl("""
                {"resources":{"models":[{"code":"device"}],"fields":[]},"fields":[]}
                """).getValidationErrors());
        assertNotNull(service.parseGeneratedDsl("""
                {"models":[{"code":"device"}],"commands":["create"]}
                """).getValidationErrors());
    }

    @Test
    void refusesBlankIdentifiersBeforePreview() {
        var result = service.parseGeneratedDsl("""
                {"resources":{"models":[{"code":" "}],"fields":[{"code":"","dataType":"STRING"}]}}
                """);
        assertTrue(result.getValidationErrors().contains("models[0]: missing 'code'"));
        assertTrue(result.getValidationErrors().contains("fields[0]: missing 'code'"));
    }

    private final ObjectMapper mapper = new ObjectMapper();
    private final NlModelingService service = new NlModelingService(null, null, mapper);

    @Test
    void regenerateTruncatedPreviewOnlyOnceAndIncludeBothCallsInUsage() throws Exception {
        var factory = mock(LlmProviderFactory.class);
        var provider = mock(LlmProvider.class);
        when(factory.resolveConfig(any(), isNull())).thenReturn(LlmProviderFactory.ProviderConfig.builder()
                .providerCode("test").defaultModel("configured").build());
        when(factory.getProvider("test")).thenReturn(provider);
        var budgets = new ArrayList<Integer>();
        when(provider.chat(any(), isNull(), isNull())).thenAnswer(call -> {
            assertEquals("json_object", call.<LlmChatRequest>getArgument(0).getResponseFormat());
            budgets.add(call.<LlmChatRequest>getArgument(0).getMaxTokens());
            boolean first = budgets.size() == 1;
            String text = first ? "{" : """
                    {"pluginCode":"work","resources":{"models":[{"code":"work_item"}]}}
                    """;
            return LlmChatResponse.builder().stopReason(first ? "max_tokens" : "end_turn")
                    .inputTokens(120).outputTokens(first ? 8192 : 9000)
                    .content(List.of(LlmChatResponse.ContentBlock.builder().type("text").text(text).build())).build();
        });
        NlModelingResponse result;
        MetaContext.setContext(10L, 11L, "human", "test");
        try {
            result = new NlModelingService(factory, null, mapper)
                    .generate(NlModelingRequest.builder().description("Work items").build());
        } finally {
            MetaContext.clear();
        }
        assertEquals(List.of(8192, 16384), budgets);
        assertEquals("work", result.getPluginCode());
        assertEquals(240, result.getTokenUsage().getInputTokens());
        assertEquals(17192, result.getTokenUsage().getOutputTokens());
    }

    private static Map<String, Object> mutable(Object... kv) {
        Map<String, Object> m = new HashMap<>();
        for (int i = 0; i < kv.length; i += 2) {
            m.put((String) kv[i], kv[i + 1]);
        }
        return m;
    }

    @Test
    void generatePageDsl_blankOrNullMessage_returnsNullWithoutCallingLlm() {
        // The in-designer page-gen endpoint guards empty input before any LLM call.
        // (The real LLM path is covered by the host-first designer golden, not here.)
        NlModelingService svc = new NlModelingService(null, null, mapper);
        assertNull(svc.generatePageDsl("a page-gen system prompt", null));
        assertNull(svc.generatePageDsl("a page-gen system prompt", "   "));
    }

    @Test
    void emptyOptions_deserializeToNull_notFalse_soGenerationStaysOn() throws Exception {
        // Regression: with primitive boolean + @Builder.Default, Jackson deserialized
        // `options:{}` to all-false, silently disabling page/command/menu generation
        // for callers that send empty or partial options. Boxed Boolean leaves omitted
        // fields null (treated as "generate" downstream); only explicit false disables.
        NlModelingRequest empty = mapper.readValue(
                "{\"description\":\"x\",\"options\":{}}", NlModelingRequest.class);
        assertNull(empty.getOptions().getGeneratePages(), "omitted option must be null, not false");
        assertNull(empty.getOptions().getGenerateCommands());
        assertNull(empty.getOptions().getGenerateMenus());

        NlModelingRequest explicit = mapper.readValue(
                "{\"description\":\"x\",\"options\":{\"generatePages\":false}}", NlModelingRequest.class);
        assertEquals(Boolean.FALSE, explicit.getOptions().getGeneratePages(),
                "an explicit false must still be honored");

        // The builder path (used when options is null) still defaults everything on.
        assertEquals(Boolean.TRUE, NlModelingRequest.Options.builder().build().getGeneratePages());
    }

    @Test
    void buildManifest_lowercasesTypes_derivesMenuPageKey_carriesDicts() throws Exception {
        NlModelingResponse.Resources res = NlModelingResponse.Resources.builder()
                .fields(List.of(mutable("code", "status", "dataType", "ENUM")))
                .commands(List.of(mutable("code", "x:create_y", "type", "CREATE")))
                .menus(List.of(mutable("code", "m1", "path", "/dynamic/inspection-record")))
                .dicts(List.of(mutable("code", "status_dict", "items", List.of())))
                .build();

        JsonNode m = mapper.readTree(service.buildPluginManifestJson("x", res));

        assertEquals("create", m.get("commands").get(0).get("type").asText(),
                "command.type must be lower-cased for the import executor");
        assertEquals("enum", m.get("fields").get(0).get("dataType").asText(),
                "field.dataType must be lower-cased");
        assertEquals("inspection_record_list", m.get("menus").get(0).get("pageKey").asText(),
                "dynamic-path menu must derive pageKey = <snake_model>_list");
        assertTrue(m.has("dicts"), "dicts channel must be present in the manifest");
        assertEquals(1, m.get("dicts").size(), "dicts must be carried through");
        assertEquals("status_dict", m.get("dicts").get(0).get("code").asText());
    }

    @Test
    void buildManifest_synthesizesCanonicalModelCrudPermissions_forMenuPermissionRefs() throws Exception {
        // Legacy LLM output used dynamic.<model>.read, while DynamicController authorizes model.*.
        // The manifest builder must canonicalize the reference and synthesize the same CRUD family.
        NlModelingResponse.Resources res = NlModelingResponse.Resources.builder()
                .models(List.of(mutable("code", "equip_inspection", "displayName:zh-CN", "设备点检")))
                .menus(List.of(mutable("code", "nl_ei_list", "path", "/p/equip_inspection",
                        "permissionCode", "dynamic.equip_inspection.read")))
                .build();

        JsonNode m = mapper.readTree(service.buildPluginManifestJson("x", res));

        Set<String> permCodes = new HashSet<>();
        m.get("permissions").forEach(p -> permCodes.add(p.get("code").asText()));
        assertEquals("model.equip_inspection.read",
                m.get("menus").get(0).get("permissionCode").asText(),
                "legacy menu permission references must be canonicalized");
        assertTrue(permCodes.contains("model.equip_inspection.read"),
                "the menu-referenced model read permission must be synthesized into the manifest");
        assertTrue(permCodes.containsAll(Set.of(
                        "model.equip_inspection.read", "model.equip_inspection.create",
                        "model.equip_inspection.update", "model.equip_inspection.delete")),
                "the full model CRUD permission set must be synthesized for the model");
    }

    @Test
    @SuppressWarnings("unchecked")
    void normalizePageToV4_coercesUnknownBlockType_toKindDefault() {
        // Live-surfaced gap: the LLM confuses page kind with blockType, emitting a detail page with a
        // block typed "detail" — not a registered DslRegistry blockType — which the import gate rejects
        // ("[S-PAGE-BLOCK-TYPE] ... unknown blockType: 'detail'"). The normalizer must coerce it to a
        // field-backed section so the detail page actually renders its bound values.
        Map<String, Object> page = mutable(
                "kind", "detail",
                "blocks", List.of(mutable("id", "b1", "blockType", "detail",
                        "fields", List.of(mutable("field", "name")))));

        Map<String, Object> out = NlModelingService.normalizePageToV4(page);

        List<Map<String, Object>> blocks = (List<Map<String, Object>>) out.get("blocks");
        assertEquals("detail-section", blocks.get(0).get("blockType"));
        assertEquals(List.of(Map.of("field", "name")), blocks.get(0).get("fields"));
    }

    @Test
    @SuppressWarnings("unchecked")
    void normalizePageToV4_coercesUnknownBlockType_byPageKind() {
        // list → table, form → form-section (kind-appropriate defaults for unknown block types).
        Map<String, Object> listPage = NlModelingService.normalizePageToV4(mutable(
                "kind", "list", "blocks", List.of(mutable("id", "x", "blockType", "grid"))));
        assertEquals("table", ((List<Map<String, Object>>) listPage.get("blocks")).get(0).get("blockType"));

        Map<String, Object> formPage = NlModelingService.normalizePageToV4(mutable(
                "kind", "form", "blocks", List.of(mutable("id", "y", "blockType", "fieldset"))));
        assertEquals("form-section", ((List<Map<String, Object>>) formPage.get("blocks")).get(0).get("blockType"));
    }

    @Test
    @SuppressWarnings("unchecked")
    void normalizePageToV4_leavesValidBlockType_untouched() {
        // A registered blockType (table, description, ...) must not be rewritten.
        Map<String, Object> page = NlModelingService.normalizePageToV4(mutable(
                "kind", "detail", "blocks", List.of(
                        mutable("id", "d", "blockType", "description"),
                        mutable("id", "t", "blockType", "activity-timeline"))));
        List<Map<String, Object>> blocks = (List<Map<String, Object>>) page.get("blocks");
        assertEquals("description", blocks.get(0).get("blockType"));
        assertEquals("activity-timeline", blocks.get(1).get("blockType"),
                "a valid blockType must be left untouched");
    }

    @Test
    void buildManifest_preservesExplicitPermissions_andDoesNotDuplicate() throws Exception {
        // A custom permission is preserved; an explicit legacy dynamic permission is canonicalized
        // and not duplicated by the synthesizer.
        NlModelingResponse.Resources res = NlModelingResponse.Resources.builder()
                .models(List.of(mutable("code", "book")))
                .permissions(List.of(
                        mutable("code", "book.export", "name:zh-CN", "导出图书"),
                        mutable("code", "dynamic.book.read"),
                        mutable("code", "model.book.read")))
                .build();

        JsonNode m = mapper.readTree(service.buildPluginManifestJson("x", res));

        List<String> codes = new ArrayList<>();
        m.get("permissions").forEach(p -> codes.add(p.get("code").asText()));
        assertTrue(codes.contains("book.export"), "an explicit custom permission must be preserved");
        assertFalse(codes.contains("dynamic.book.read"), "legacy dynamic permission must not survive");
        assertEquals(1, codes.stream().filter("model.book.read"::equals).count(),
                "the canonicalized model permission must not be duplicated");
        assertTrue(codes.containsAll(Set.of(
                        "model.book.create", "model.book.update", "model.book.delete")),
                "missing model CRUD permissions are still synthesized alongside the existing one");
    }

    @Test
    void buildManifest_alreadyConformant_isLeftUntouched() throws Exception {
        NlModelingResponse.Resources res = NlModelingResponse.Resources.builder()
                .fields(List.of(mutable("code", "name", "dataType", "string")))
                .commands(List.of(mutable("code", "x:update_y", "type", "update")))
                .menus(List.of(mutable("code", "m1", "path", "/dynamic/book", "pageKey", "book_list")))
                .build();

        JsonNode m = mapper.readTree(service.buildPluginManifestJson("x", res));

        assertEquals("update", m.get("commands").get(0).get("type").asText());
        assertEquals("string", m.get("fields").get(0).get("dataType").asText());
        assertEquals("book_list", m.get("menus").get(0).get("pageKey").asText(),
                "an explicit pageKey must be preserved");
        assertTrue(m.get("dicts").isArray(), "dicts must default to an empty array, never null");
        assertEquals(0, m.get("dicts").size());
    }

    @Test
    void deriveDynamicMenuPageKeys_ignoresNonDynamicMenus() {
        Map<String, Object> nonDynamic = mutable("code", "m", "path", "/static/page");
        Map<String, Object> noPath = mutable("code", "m2");
        NlModelingService.deriveDynamicMenuPageKeys(List.of(nonDynamic, noPath));
        assertFalse(nonDynamic.containsKey("pageKey"), "non-dynamic path must not get a pageKey");
        assertFalse(noPath.containsKey("pageKey"), "menu without a path must not get a pageKey");
    }

    @Test
    void lowercaseStringKey_nullSafe() {
        assertTrue(NlModelingService.lowercaseStringKey(null, "type").isEmpty());
        assertTrue(NlModelingService.deriveDynamicMenuPageKeys(null).isEmpty());
    }

    @Test
    void buildManifest_synthesizesBindings_andDowngradesOrphanEnum() throws Exception {
        // Real-world LLM output (verified live): a single model + fields, but NO
        // modelFieldBindings and an enum field referencing an undefined dict — both
        // make the strict import reject the plugin. Conformance must fix both.
        NlModelingResponse.Resources res = NlModelingResponse.Resources.builder()
                .models(List.of(mutable("code", "equipment")))
                .fields(List.of(
                        mutable("code", "name", "dataType", "string", "constraints", mutable("required", true)),
                        mutable("code", "status", "dataType", "enum", "dictCode", "equipment_status")))
                .build();

        JsonNode m = mapper.readTree(service.buildPluginManifestJson("x", res));

        JsonNode bindings = m.get("modelFieldBindings");
        assertEquals(2, bindings.size(), "a binding must be synthesized for every field");
        assertEquals("equipment", bindings.get(0).get("modelCode").asText());
        assertEquals("name", bindings.get(0).get("fieldCode").asText());
        assertEquals(1, bindings.get(0).get("sequence").asInt());
        assertTrue(bindings.get(0).get("required").asBoolean(), "required must come from field constraints");
        assertFalse(bindings.get(1).get("required").asBoolean());

        JsonNode status = m.get("fields").get(1);
        assertEquals("string", status.get("dataType").asText(), "orphan enum must downgrade to string");
        assertFalse(status.has("dictCode"), "the dangling dict reference must be dropped");
    }

    @Test
    void synthesizeBindings_keepsExistingBindings() {
        var existing = List.of(mutable("modelCode", "book", "fieldCode", "title"));
        var out = NlModelingService.synthesizeBindings(
                List.of(mutable("code", "book")),
                List.of(mutable("code", "title", "dataType", "string")),
                existing);
        assertSame(existing, out, "existing LLM bindings must be left untouched");
    }

    @Test
    void synthesizeBindings_multiModel_doesNotGuess() {
        var out = NlModelingService.synthesizeBindings(
                List.of(mutable("code", "a"), mutable("code", "b")),
                List.of(mutable("code", "f1", "dataType", "string")),
                List.of());
        assertTrue(out.isEmpty(), "ambiguous multi-model assignment must not be guessed");
    }

    @Test
    void downgradeOrphanEnumFields_keepsEnumWithMatchingDict() {
        var fields = new java.util.ArrayList<Map<String, Object>>();
        fields.add(mutable("code", "status", "dataType", "enum", "dictCode", "status_dict"));
        NlModelingService.downgradeOrphanEnumFields(fields, List.of(mutable("code", "status_dict")));
        assertEquals("enum", fields.get(0).get("dataType"), "enum with a defined dict must be kept");
        assertEquals("status_dict", fields.get(0).get("dictCode"));
    }

    @Test
    void buildManifest_synthesizesCrudCommands_whenNoneGenerated() throws Exception {
        // Permissions are derived from commands; a model with no commands gets no
        // model.<code>.create permission, so dynamic CRUD 403s. Conformance must
        // synthesize default CRUD commands for the single-model case.
        NlModelingResponse.Resources res = NlModelingResponse.Resources.builder()
                .models(List.of(mutable("code", "equipment")))
                .fields(List.of(mutable("code", "name", "dataType", "string"),
                        mutable("code", "location", "dataType", "string")))
                .build();

        JsonNode m = mapper.readTree(service.buildPluginManifestJson("equipment_mgmt", res));

        JsonNode cmds = m.get("commands");
        assertEquals(3, cmds.size(), "create/update/delete must be synthesized");
        assertEquals("equipment_mgmt:create_equipment", cmds.get(0).get("code").asText());
        assertEquals("create", cmds.get(0).get("type").asText());
        assertEquals("equipment", cmds.get(0).get("modelCode").asText());
        assertEquals(2, cmds.get(0).get("inputFields").size(), "create binds all fields");
        assertEquals("delete", cmds.get(2).get("type").asText());
        assertEquals(0, cmds.get(2).get("inputFields").size(), "delete needs no input fields");
    }

    @Test
    void synthesizeCrudCommands_keepsExistingAndSkipsMultiModel() {
        var existing = List.of(mutable("code", "x:create_y", "type", "create"));
        assertSame(existing, NlModelingService.synthesizeCrudCommands("x", List.of(mutable("code", "y")),
                List.of(), existing), "existing LLM commands must be left untouched");
        assertTrue(NlModelingService.synthesizeCrudCommands("x",
                List.of(mutable("code", "a"), mutable("code", "b")), List.of(), List.of()).isEmpty(),
                "ambiguous multi-model must not be guessed");
    }

    @Test
    void buildManifest_synthesizesListFormDetailPages_andMenu() throws Exception {
        NlModelingResponse.Resources res = NlModelingResponse.Resources.builder()
                .models(List.of(mutable("code", "equipment")))
                .fields(List.of(mutable("code", "name", "dataType", "string"),
                        mutable("code", "location", "dataType", "string")))
                .build();

        JsonNode m = mapper.readTree(service.buildPluginManifestJson("equipment_mgmt", res));

        JsonNode pages = m.get("pages");
        assertEquals(3, pages.size(), "a list + form + detail page set must be synthesized");
        JsonNode listPage = pages.get(0);
        assertEquals("equipment_list", listPage.get("pageKey").asText());
        assertEquals("list", listPage.get("kind").asText());
        // V2 flat format: top-level kind/layout/blocks (the strict import requires these)
        assertEquals("stack", listPage.get("layout").get("type").asText(),
                "V2 flat page must carry a top-level layout");
        assertEquals(4, listPage.get("schemaVersion").asInt());
        JsonNode blocks = listPage.get("blocks");
        assertEquals("toolbar", blocks.get(0).get("blockType").asText());
        assertEquals("create", blocks.get(0).get("buttons").get(0).get("action").asText());
        JsonNode table = blocks.get(1);
        assertEquals("table", table.get("blockType").asText());
        // one column per field + a trailing action column
        assertEquals(3, table.get("columns").size());
        JsonNode actionCol = table.get("columns").get(2);
        assertTrue(actionCol.get("isActionColumn").asBoolean());
        assertEquals("equipment_mgmt:delete_equipment",
                actionCol.get("buttons").get(1).get("commandCode").asText());

        JsonNode formPage = pages.get(1);
        assertEquals("equipment_form", formPage.get("pageKey").asText());
        assertEquals("form", formPage.get("kind").asText());
        assertEquals("stack", formPage.get("layout").get("type").asText());
        JsonNode formButtons = formPage.get("blocks").get(1);
        assertEquals("form-buttons", formButtons.get("blockType").asText());
        assertEquals("equipment_mgmt:create_equipment",
                formButtons.get("buttons").get(0).get("commandCode").asText());

        JsonNode detailPage = pages.get(2);
        assertEquals("equipment_detail", detailPage.get("pageKey").asText());
        assertEquals("detail", detailPage.get("kind").asText());
        assertEquals("detail-section", detailPage.get("blocks").get(1).get("blockType").asText());
        assertTrue(detailPage.get("blocks").get(1).get("readOnly").asBoolean());
        assertEquals(2, detailPage.get("blocks").get(1).get("fields").size());

        // menu uses the canonical /p/<model> dynamic-page route (snake_case model code);
        // the frontend resolves it to <model>_list. Kebab-casing would 404.
        JsonNode menus = m.get("menus");
        assertEquals(1, menus.size());
        assertEquals("/p/equipment", menus.get(0).get("path").asText(),
                "synthesized menu must use the canonical /p/<snake_model> route");
        assertEquals("model.equipment.read", menus.get(0).get("permissionCode").asText());
    }

    @Test
    void conformFieldLabels_synthesizesBusinessLabelFromCode() {
        var noLabel = mutable("code", "unit_price", "dataType", "decimal");
        var rawLabel = mutable("code", "name", "dataType", "string", "displayName:en", "name");
        var goodLabel = mutable("code", "status", "dataType", "string", "displayName:zh-CN", "状态");
        NlModelingService.conformFieldLabels(List.of(noLabel, rawLabel, goodLabel));
        // snake_case humanized, both locales filled
        assertEquals("Unit Price", noLabel.get("displayName:en"));
        assertEquals("Unit Price", noLabel.get("displayName:zh-CN"));
        // a raw label equal to the code is overwritten with a business label
        assertEquals("Name", rawLabel.get("displayName:en"));
        // an existing business label (any locale) is left untouched
        assertEquals("状态", goodLabel.get("displayName:zh-CN"));
        assertFalse(goodLabel.containsKey("displayName:en"), "fields with a business label must not be rewritten");
    }

    @Test
    void buildManifest_rewritesPageFieldLabelsToI18nKeys() throws Exception {
        // Live LLMs may emit V4 detail blocks with Chinese field labels. The strict import
        // gate rejects hardcoded non-ASCII text in page labels, so the manifest builder must
        // deterministically rewrite those labels to model field i18n keys before apply().
        NlModelingResponse.Resources res = NlModelingResponse.Resources.builder()
                .models(List.of(mutable("code", "device_inspection", "modelType", "entity")))
                .fields(List.of(
                        mutable("code", "device_no", "dataType", "string",
                                "displayName:zh-CN", "设备编号", "displayName:en", "Device No"),
                        mutable("code", "inspector", "dataType", "reference",
                                "displayName:zh-CN", "点检人", "displayName:en", "Inspector")))
                .pages(List.of(mutable(
                        "pageKey", "device_inspection_detail",
                        "kind", "detail",
                        "schemaVersion", 4,
                        "modelCode", "device_inspection",
                        "layout", mutable("type", "stack"),
                        "blocks", List.of(mutable(
                                "id", "basic",
                                "blockType", "description",
                                "fields", List.of(
                                        mutable("field", "device_no", "label", "设备编号"),
                                        mutable("field", "inspector", "label", "点检人")))))))
                .i18n(new ArrayList<>())
                .build();

        JsonNode manifest = mapper.readTree(service.buildPluginManifestJson("inspection", res));
        JsonNode fields = manifest.get("pages").get(0).get("blocks").get(0).get("fields");
        assertEquals("$i18n:model.device_inspection.device_no.label", fields.get(0).get("label").asText());
        assertEquals("$i18n:model.device_inspection.inspector.label", fields.get(1).get("label").asText());

        Set<String> i18nKeys = new HashSet<>();
        manifest.get("i18nResources").forEach(n -> i18nKeys.add(n.get("key").asText()));
        assertTrue(i18nKeys.contains("model.device_inspection.device_no.label"));
        assertTrue(i18nKeys.contains("model.device_inspection.inspector.label"));
    }

    @Test
    void buildManifest_conformsPageFieldAliasRequiredAndDictionaryProjection() throws Exception {
        // Two live adapters exposed different halves of the same deterministic
        // gap: one emitted inspector_name for the bound field, while another
        // omitted required=true. The manifest builder must project the declared
        // model contract into both pages.
        NlModelingResponse.Resources res = NlModelingResponse.Resources.builder()
                .models(List.of(mutable("code", "equipment_inspection", "modelType", "entity")))
                .fields(List.of(
                        mutable("code", "inspector", "dataType", "reference",
                                "displayName:en", "Inspector", "constraints", mutable("required", true)),
                        mutable("code", "status", "dataType", "enum", "dictCode", "inspection_status",
                                "displayName:en", "Status")))
                .bindings(List.of(
                        mutable("modelCode", "equipment_inspection", "fieldCode", "inspector",
                                "required", true, "visible", true, "editable", true),
                        mutable("modelCode", "equipment_inspection", "fieldCode", "status",
                                "required", false, "visible", true, "editable", true)))
                .dicts(List.of(mutable("code", "inspection_status", "items", List.of())))
                .pages(List.of(
                        mutable("pageKey", "equipment_inspection_list", "kind", "list",
                                "modelCode", "equipment_inspection",
                                "layout", mutable("type", "stack"),
                                "blocks", List.of(mutable(
                                        "id", "table", "blockType", "table",
                                        "columns", List.of(
                                                mutable("field", "inspector_name"),
                                                mutable("field", "status"))))),
                        mutable("pageKey", "equipment_inspection_form", "kind", "form",
                                "modelCode", "equipment_inspection",
                                "layout", mutable("type", "stack"),
                                "blocks", List.of(mutable(
                                        "id", "form", "blockType", "form-section",
                                        "fields", List.of(
                                                mutable("field", "inspector"),
                                                mutable("field", "status")))))))
                .build();

        JsonNode manifest = mapper.readTree(service.buildPluginManifestJson("inspection", res));
        JsonNode columns = manifest.get("pages").get(0).get("blocks").get(0).get("columns");
        assertEquals("inspector", columns.get(0).get("field").asText(),
                "an unambiguous _name projection must resolve to the bound field");
        assertEquals("inspection_status", columns.get(1).get("dictCode").asText(),
                "a dictionary-backed column must inherit the field dictionary");

        JsonNode formFields = manifest.get("pages").get(1).get("blocks").get(0).get("fields");
        assertTrue(formFields.get(0).get("required").asBoolean(),
                "editable required model fields must project required=true to the page");
        assertFalse(formFields.get(1).has("required"),
                "optional fields must not be upgraded to required");
    }

    @Test
    void conformPageModelContracts_leavesUnknownReferenceForValidator() {
        Map<String, Object> column = mutable("field", "not_a_real_field");
        List<Map<String, Object>> pages = List.of(mutable(
                "pageKey", "equipment_list", "kind", "list", "modelCode", "equipment",
                "blocks", List.of(mutable(
                        "id", "table", "blockType", "table", "columns", List.of(column)))));
        List<Map<String, Object>> fields = List.of(
                mutable("code", "name", "dataType", "string", "displayName:en", "Name"));
        List<Map<String, Object>> bindings = List.of(
                mutable("modelCode", "equipment", "fieldCode", "name"));

        NlModelingService.conformPageModelContracts(pages, fields, bindings);

        assertEquals("not_a_real_field", column.get("field"),
                "unknown references must remain invalid instead of being guessed or dropped");
    }

    @Test
    void conformPageModelContracts_doesNotRequireHiddenOrReadOnlyControls() {
        Map<String, Object> hidden = mutable("field", "name", "hidden", true);
        Map<String, Object> readOnly = mutable("field", "name", "readOnly", true);
        List<Map<String, Object>> pages = List.of(mutable(
                "pageKey", "equipment_form", "kind", "form", "modelCode", "equipment",
                "blocks", List.of(mutable(
                        "id", "form", "blockType", "form-section",
                        "fields", List.of(hidden, readOnly)))));
        List<Map<String, Object>> fields = List.of(
                mutable("code", "name", "dataType", "string",
                        "constraints", mutable("required", true)));
        List<Map<String, Object>> bindings = List.of(
                mutable("modelCode", "equipment", "fieldCode", "name", "required", true));

        NlModelingService.conformPageModelContracts(pages, fields, bindings);

        assertFalse(hidden.containsKey("required"));
        assertFalse(readOnly.containsKey("required"));
    }

    @Test
    void conformPageTextToI18n_sanitizesRepeatedHyphenCodesWithoutRegexBacktracking() {
        List<Map<String, Object>> blocks = List.of(mutable(
                "code", "section-----客户-----summary",
                "title", "客户概况"));
        List<Map<String, Object>> pages = List.of(mutable(
                "pageKey", "device_inspection_detail",
                "modelCode", "device_inspection",
                "title", "点检详情",
                "blocks", blocks));
        List<Map<String, Object>> i18n = new ArrayList<>();

        NlModelingService.conformPageTextToI18n(pages, List.of(), i18n);

        assertEquals("$i18n:page.device_inspection_detail.section-----_-----summary.title",
                blocks.get(0).get("title"));
        Set<String> i18nKeys = new HashSet<>();
        i18n.forEach(entry -> i18nKeys.add((String) entry.get("key")));
        assertTrue(i18nKeys.contains(
                "page.device_inspection_detail.section-----_-----summary.title"));
    }

    @Test
    void humanize_splitsSnakeAndKebab() {
        assertEquals("Unit Price", NlModelingService.humanize("unit_price"));
        assertEquals("Order Line Item", NlModelingService.humanize("order-line-item"));
        assertEquals("Name", NlModelingService.humanize("name"));
        assertNull(NlModelingService.humanize(null));
    }

    @Test
    void conformModels_defaultsMissingModelType() {
        var withType = mutable("code", "a", "modelType", "lookup");
        var noType = mutable("code", "b");
        var blankType = mutable("code", "c", "modelType", "");
        NlModelingService.conformModels(List.of(withType, noType, blankType));
        assertEquals("lookup", withType.get("modelType"), "an explicit modelType must be preserved");
        assertEquals("entity", noType.get("modelType"), "missing modelType must default to entity");
        assertEquals("entity", blankType.get("modelType"), "blank modelType must default to entity");
    }

    @Test
    void synthesizePages_keepsExistingAndSkipsMultiModel() {
        var existing = List.of(mutable("pageKey", "x_list_v4"));
        // existing V4-shaped pages are normalized in place but kept (not synthesized away).
        existing.get(0).put("kind", "list");
        existing.get(0).put("schemaVersion", 4);
        existing.get(0).put("layout", mutable("type", "stack"));
        existing.get(0).put("blocks", List.of(mutable("id", "b", "blockType", "table")));
        var out = NlModelingService.synthesizePages("x", List.of(mutable("code", "x")),
                List.of(), existing);
        assertEquals(1, out.size(), "existing pages must be kept, not replaced");
        assertEquals("x_list_v4", out.get(0).get("pageKey"));
        // multi-model still skips synthesis but normalizes any provided pages.
        assertTrue(NlModelingService.synthesizePages("x",
                List.of(mutable("code", "a"), mutable("code", "b")), List.of(), List.of()).isEmpty());
    }

    // =====================================================================
    // Scope 1 — V2→V4 page normalizer (the LLM-output safety net)
    // =====================================================================

    /**
     * Builds a representative V2-shaped page exactly as the legacy "Page Schema"
     * reference taught the LLM: capitalized {@code kind}, no {@code schemaVersion},
     * a single wrapper block whose {@code layout} is {@code areas}/{@code areasConfig}
     * (flex), and the real blocks nested under {@code areas.<region>.blocks[]}.
     */
    private static Map<String, Object> v2ListPage() {
        Map<String, Object> toolbarBlock = mutable("id", "toolbar", "blockType", "toolbar",
                "buttons", List.of(mutable("code", "create", "label", "$i18n:common.button.create",
                        "action", mutable("type", "navigate", "to", "book_form"))));
        Map<String, Object> tableBlock = mutable("blockType", "table",
                "columns", List.of(mutable("field", "title", "width", 200)));
        Map<String, Object> wrapper = mutable(
                "kind", "List",
                "version", "1.0.0",
                "id", "list.book",
                "modelCode", "book",
                "layout", mutable(
                        "areas", List.of("toolbar", "content"),
                        "areasConfig", mutable(
                                "toolbar", mutable("type", "flex", "direction", "row"),
                                "content", mutable("type", "flex", "direction", "column"))),
                "areas", mutable(
                        "toolbar", mutable("blocks", List.of(toolbarBlock)),
                        "content", mutable("blocks", List.of(tableBlock))));
        return mutable(
                "pageKey", "book_list",
                "name:zh-CN", "图书列表",
                "name:en", "Book List",
                "kind", "List",
                "modelCode", "book",
                "blocks", List.of(wrapper));
    }

    @Test
    void normalizePageToV4_hoistsAreasBlocks_setsVersionLayoutKind() {
        Map<String, Object> page = NlModelingService.normalizePageToV4(v2ListPage());

        // ① schemaVersion forced to 4
        assertEquals(4, page.get("schemaVersion"), "schemaVersion must be 4 (S-PAGE-VERSION)");
        // ② kind lower-cased to an importable value
        assertEquals("list", page.get("kind"), "kind must be lower-cased (S-PAGE-KIND)");
        // ③ layout.type mapped from flex (the V2 wrapper) to a valid v4 value
        assertTrue(page.get("layout") instanceof Map, "layout must be an object");
        @SuppressWarnings("unchecked")
        Map<String, Object> layout = (Map<String, Object>) page.get("layout");
        assertTrue(Set.of("grid", "stack").contains(String.valueOf(layout.get("type"))),
                "layout.type must be grid|stack (S-PAGE-LAYOUT-TYPE), was " + layout.get("type"));
        // ④ nested areas blocks hoisted to a flat top-level blocks[]
        @SuppressWarnings("unchecked")
        List<Object> blocks = (List<Object>) page.get("blocks");
        assertEquals(2, blocks.size(), "nested areas.*.blocks must be hoisted to a flat blocks[]");
        @SuppressWarnings("unchecked")
        Map<String, Object> first = (Map<String, Object>) blocks.get(0);
        @SuppressWarnings("unchecked")
        Map<String, Object> second = (Map<String, Object>) blocks.get(1);
        assertEquals("toolbar", first.get("blockType"));
        assertEquals("table", second.get("blockType"));
        // ⑤ every hoisted block carries a stable id (S-PAGE-BLOCK-ID)
        assertEquals("toolbar", first.get("id"), "existing block id preserved");
        assertNotNull(second.get("id"), "block missing id must get a synthesized id");
        assertFalse(String.valueOf(second.get("id")).isBlank());
        // no nested wrapper leaks through
        assertFalse(first.containsKey("areas"), "wrapper areas must not survive");
    }

    @Test
    void normalizePageToV4_passesThroughAlreadyV4Page() {
        Map<String, Object> v4 = mutable(
                "pageKey", "book_list", "kind", "list", "schemaVersion", 4,
                "modelCode", "book", "layout", mutable("type", "stack"),
                "blocks", List.of(mutable("id", "t", "blockType", "table",
                        "columns", List.of(mutable("field", "title")))));
        Map<String, Object> out = NlModelingService.normalizePageToV4(v4);
        assertEquals(4, out.get("schemaVersion"));
        assertEquals("list", out.get("kind"));
        @SuppressWarnings("unchecked")
        Map<String, Object> layout = (Map<String, Object>) out.get("layout");
        assertEquals("stack", layout.get("type"), "an already-valid stack layout is preserved");
        @SuppressWarnings("unchecked")
        List<Object> blocks = (List<Object>) out.get("blocks");
        assertEquals(1, blocks.size(), "a V4 flat page is left structurally intact");
    }

    @Test
    void normalizePageToV4_mapsUnknownLayoutTypeToStack() {
        Map<String, Object> page = mutable("pageKey", "x_list", "kind", "list",
                "layout", mutable("type", "flex"),
                "blocks", List.of(mutable("id", "b", "blockType", "table")));
        Map<String, Object> out = NlModelingService.normalizePageToV4(page);
        @SuppressWarnings("unchecked")
        Map<String, Object> layout = (Map<String, Object>) out.get("layout");
        assertEquals("stack", layout.get("type"), "flex layout.type must map to stack");
        assertEquals(4, out.get("schemaVersion"));
    }

    @Test
    void normalizePageToV4_defaultsMissingLayoutAndKindIsNullSafe() {
        // missing layout entirely → a stack layout is provided
        Map<String, Object> noLayout = mutable("pageKey", "x_list", "kind", "form",
                "blocks", List.of(mutable("id", "b", "blockType", "form-section")));
        Map<String, Object> out = NlModelingService.normalizePageToV4(noLayout);
        @SuppressWarnings("unchecked")
        Map<String, Object> layout = (Map<String, Object>) out.get("layout");
        assertEquals("stack", layout.get("type"), "a missing layout must default to a stack layout");
        // null input is tolerated
        assertNull(NlModelingService.normalizePageToV4(null));
    }

    @Test
    void buildManifest_normalizesLlmEmittedV2Pages() throws Exception {
        // The end-to-end safety net: even when the LLM emits a V2-shaped page,
        // the built manifest must carry a V4-conformant page.
        NlModelingResponse.Resources res = NlModelingResponse.Resources.builder()
                .models(List.of(mutable("code", "book", "modelType", "entity")))
                .fields(List.of(mutable("code", "title", "dataType", "string",
                        "displayName:en", "Title")))
                .pages(new java.util.ArrayList<>(List.of(v2ListPage())))
                .build();

        JsonNode m = mapper.readTree(service.buildPluginManifestJson("book_mgmt", res));

        JsonNode page = m.get("pages").get(0);
        assertEquals(4, page.get("schemaVersion").asInt(), "manifest page must be V4");
        assertEquals("list", page.get("kind").asText());
        assertEquals("stack", page.get("layout").get("type").asText());
        JsonNode blocks = page.get("blocks");
        assertTrue(blocks.size() >= 2, "areas blocks must be hoisted into a flat blocks[]");
        assertEquals("toolbar", blocks.get(0).get("blockType").asText());
        assertEquals("table", blocks.get(1).get("blockType").asText());
    }

    @Test
    void generatedCrudCommandsAndNestedButtonsShareTheModelPermissionWithoutReplacingOverrides() {
        var edit = mutable("action", "edit");
        var create = mutable("action", "create");
        var special = mutable("action", "delete", "permissionCode", "domain.restricted");
        var command = mutable("modelCode", "ticket", "type", "CREATE", "permissions", List.of());
        var custom = mutable("modelCode", "ticket", "type", "update", "permissions", List.of("domain.manage"));
        var page = mutable("modelCode", "ticket", "blocks", List.of(
                Map.of("buttons", List.of(create)),
                Map.of("columns", List.of(Map.of("buttons", List.of(edit, special))))));
        NlModelingPermissionConformance.bindCrudPermissions(List.of(command, custom), List.of(page));
        assertEquals(List.of("model.ticket.create"), command.get("permissions"));
        assertEquals(List.of("domain.manage"), custom.get("permissions"));
        assertEquals("model.ticket.create", create.get("permissionCode"));
        assertEquals("model.ticket.update", edit.get("permissionCode"));
        assertEquals("domain.restricted", special.get("permissionCode"));
    }

    @Test
    void defaultPagesUseThePublishedBusinessName() {
        var pages = NlModelingService.synthesizePages("sample",
                List.of(mutable("code", "book", "displayName:zh-CN", "图书")), List.of(), List.of());
        assertTrue(pages.stream().anyMatch(page -> "图书详情".equals(page.get("name:zh-CN"))));
        assertTrue(pages.stream().allMatch(page -> page.get("name:zh-CN").equals(
                ((Map<?, ?>) page.get("title")).get("zh-CN"))));
    }

    @Test
    void compactSingleModelPreviewUsesBindingsWithoutInventingCommands() {
        var resources = NlModelingResponse.Resources.builder()
                .models(List.of(mutable("code", "device")))
                .bindings(List.of(mutable("modelCode", "device", "fieldCode", "serial")))
                .commands(List.of()).pages(List.of()).menus(List.of()).build();
        var result = NlModelingResponse.builder().pluginCode("test").resources(resources).build();
        NlModelingService.completeBoundPages(result, NlModelingRequest.Options.builder().build());
        assertEquals(2, resources.getPages().size());
        assertTrue(resources.getPages().toString().contains("serial"));
        assertTrue(resources.getCommands().isEmpty());
    }

    @Test
    void compactGenerationUsesOnlyBoundFieldsAndCommandsOnEachPage() {
        var resources = NlModelingResponse.Resources.builder()
                .models(List.of(mutable("code", "device", "displayName:zh-CN", "设备"),
                        mutable("code", "work", "displayName:zh-CN", "工单")))
                .bindings(List.of(mutable("modelCode","device","fieldCode","serial","required",true),
                        mutable("modelCode","work","fieldCode","device_ref"),
                        mutable("modelCode","work","fieldCode","hidden_cost","visible",false)))
                .commands(List.of(mutable("modelCode","device","code","test:create_device","type","create")))
                .pages(List.of()).menus(List.of()).build();
        var result = NlModelingResponse.builder().pluginCode("test").resources(resources).build();
        NlModelingService.completeBoundPages(result, NlModelingRequest.Options.builder().build());
        assertNull(result.getValidationErrors());
        assertEquals(2, resources.getMenus().size());
        assertEquals(5, resources.getPages().size());
        var device = resources.getPages().stream().filter(p -> "device".equals(p.get("modelCode"))).toList();
        var work = resources.getPages().stream().filter(p -> "work".equals(p.get("modelCode"))).toList();
        assertTrue(device.toString().contains("test:create_device"));
        assertTrue(device.toString().contains("required=true"));
        assertFalse(device.toString().contains("device_ref"));
        assertFalse(device.toString().contains("delete_device"));
        assertTrue(work.toString().contains("device_ref"));
        assertFalse(work.toString().contains("serial"));
        assertFalse(work.toString().contains("hidden_cost"));
        assertFalse(work.toString().contains("create"));
        assertEquals(1, resources.getCommands().size());
    }

    @Test
    void compactGenerationRejectsUnboundModelsRatherThanGuessingMembership() {
        var resources = NlModelingResponse.Resources.builder()
                .models(List.of(mutable("code","a"), mutable("code","b")))
                .bindings(List.of()).pages(List.of()).menus(List.of()).commands(List.of()).build();
        var result = NlModelingResponse.builder().pluginCode("test").resources(resources).build();
        NlModelingService.completeBoundPages(result, NlModelingRequest.Options.builder().generatePages(false).build());
        assertNull(result.getValidationErrors());
        NlModelingService.completeBoundPages(result, NlModelingRequest.Options.builder().build());
        assertFalse(result.getValidationErrors().isEmpty());
        assertTrue(resources.getPages().isEmpty());
    }
}
