package com.auraboot.framework.agent.service;

import com.auraboot.framework.agent.dto.AgentToolDefinition;
import com.auraboot.framework.agent.provider.ToolDefinition;
import com.auraboot.framework.agent.provider.ToolDiscoveryContext;
import com.auraboot.framework.agent.provider.ToolProviderRegistry;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Unit test for {@link AgentChatToolDiscoveryAdapter} always-on injection (ARCH-004).
 *
 * <p>The named-agent tool-discovery path used to call only {@code discoverAll} — it
 * never merged the channel-gated always-on tools that {@code ToolDiscoveryPortImpl}
 * injects on the aurabot path. A CS site bound to a NAMED agent therefore silently
 * lost {@code escalate_to_human}. This pins that the adapter now discovers always-on
 * tools with the turn channel and merges them ahead of the discovered set.
 */
class AgentChatToolDiscoveryAdapterTest {

    @Test
    void analysisSuggestionDiscoveryPreservesConfirmationAndAgentScope() {
        ToolProviderRegistry registry = mock(ToolProviderRegistry.class);
        GroundingService grounding = mock(GroundingService.class);
        when(grounding.ground(anyLong(), anyString(), any())).thenReturn(
                com.auraboot.framework.agent.dto.BusinessIntentFrame.builder()
                        .intent("analyze").object("e2et_order").build());
        ToolDefinition proposal = ToolDefinition.builder()
                .toolCode("cmd:core_dashboard:propose_suggestion").toolType("dsl_command")
                .modelCode("core_dashboard_suggestion").operationKind("create")
                .riskLevel("L2").requiresConfirmation(true).build();
        when(registry.discoverAlwaysOn(any())).thenReturn(List.of());
        when(registry.discoverAll(any())).thenAnswer(invocation -> {
            ToolDiscoveryContext context = invocation.getArgument(0);
            assertThat(context.getTenantId()).isEqualTo(1L);
            assertThat(context.getUserId()).isEqualTo(2L);
            return "core_dashboard_suggestion".equals(context.getModelHint())
                    ? List.of(proposal, tool("cmd:core_dashboard:adopt_suggestion"))
                    : List.of();
        });

        assertThat(adapter(registry, grounding).discover(
                1L, 2L, "analyst", "web", "analyze orders", Map.of()))
                .containsExactly(proposal);
        assertThat(proposal.isRequiresConfirmation()).isTrue();
        assertThat(adapter(registry, grounding).discover(
                1L, 2L, "analyst", "web", "analyze orders",
                Map.of("allowed_models", List.of("e2et_order")))).isEmpty();
    }

    @Test
    void declaredCatalogExcludesInferredToolsAndRetainsChannelTools() {
        var registry = mock(ToolProviderRegistry.class);
        var grounding = mock(GroundingService.class);
        var required = tool("handoff");
        var selected = tool("get:customer");
        when(registry.discoverAlwaysOn(any())).thenReturn(List.of(required));
        when(registry.discoverAll(any())).thenReturn(List.of(selected, tool("get:unrelated")));
        var result = adapter(registry, grounding).discover(1L, 2L, "agent", "web", "read",
                Map.of("guardrails", Map.of("toolCatalog", "declared"), "tools", List.of("get:customer")));
        assertThat(result).containsExactly(required, selected);
    }

    private ToolDefinition tool(String code) {
        return ToolDefinition.builder().toolCode(code).toolName(code).description("d").build();
    }

    private AgentChatToolDiscoveryAdapter adapter(ToolProviderRegistry registry, GroundingService grounding) {
        return new AgentChatToolDiscoveryAdapter(
                mock(DynamicDataMapper.class), registry, grounding, new ObjectMapper(),
                mock(AgentSkillService.class));
    }

    @Test
    void discover_boundSkillContributesItsGovernedToolWithNoExplicitTools() {
        // #1440 named-agent parity: a colleague bound to a skill (skills column) but
        // given NO explicit `tools` must still receive the skill's governed tool.
        // Before this, only the tools column was read, so a skills-only colleague got
        // no read tool and fabricated its answer.
        ToolProviderRegistry registry = mock(ToolProviderRegistry.class);
        GroundingService grounding = mock(GroundingService.class);
        AgentSkillService skills = mock(AgentSkillService.class);
        when(grounding.ground(anyLong(), anyString(), any())).thenReturn(null);
        when(registry.discoverAlwaysOn(any())).thenReturn(List.of());
        // the bound skill declares one governed list tool...
        when(skills.resolveSkillTools(eq(1L), eq("crm_quarterly_review")))
                .thenReturn(List.of(AgentToolDefinition.builder().name("list:crm_account_common").build()));
        // ...which resolves through the same registry path as an explicit tool.
        when(registry.discoverAll(any())).thenReturn(List.of(
                ToolDefinition.builder().toolCode("list:crm_account_common").toolType("dsl_query")
                        .sourceCode("crm_account_common").modelCode("crm_account_common").operationKind("query").build()));

        List<ToolDefinition> result = new AgentChatToolDiscoveryAdapter(
                mock(DynamicDataMapper.class), registry, grounding, new ObjectMapper(), skills)
                .discover(1L, 2L, "ops-colleague", "web", "quarterly review",
                        Map.of("skills", "[\"crm_quarterly_review\"]")); // NO "tools" key

        assertThat(result).extracting(ToolDefinition::getToolCode).contains("list:crm_account_common");
    }

    @Test
    void discover_appliesAllowedModelScopeButNeverDropsAlwaysOnTools() {
        // B4: allowed_models must bind on the chat engine. The always-on safety
        // tool is not model-scoped and must survive the filter.
        ToolProviderRegistry registry = mock(ToolProviderRegistry.class);
        GroundingService grounding = mock(GroundingService.class);
        when(grounding.ground(anyLong(), anyString(), any())).thenReturn(null);
        when(registry.discoverAlwaysOn(any())).thenReturn(List.of(
                ToolDefinition.builder().toolCode("escalate_to_human").toolType("custom").build()));
        when(registry.discoverAll(any())).thenReturn(List.of(
                ToolDefinition.builder().toolCode("list:crm_account_common").toolType("dsl_query")
                        .sourceCode("crm_account_common").modelCode("crm_account_common").operationKind("query").build(),
                ToolDefinition.builder().toolCode("list:crm_lead_common").toolType("dsl_query")
                        .sourceCode("crm_lead_common").modelCode("crm_lead_common").operationKind("query").build()));

        List<ToolDefinition> result = adapter(registry, grounding)
                .discover(1L, 2L, "cs-agent", "cs_widget", "show accounts",
                        Map.of("allowed_models", List.of("crm_account_common")));

        assertThat(result).extracting(ToolDefinition::getToolCode)
                .containsExactly("escalate_to_human", "list:crm_account_common");
    }

    @Test
    void discover_injectsChannelGatedAlwaysOnToolsAheadOfDiscovered() {
        ToolProviderRegistry registry = mock(ToolProviderRegistry.class);
        GroundingService grounding = mock(GroundingService.class);
        when(grounding.ground(anyLong(), anyString(), any())).thenReturn(null);

        when(registry.discoverAlwaysOn(any())).thenReturn(List.of(tool("escalate_to_human")));
        when(registry.discoverAll(any())).thenReturn(List.of(tool("cmd:crm:list_leads")));

        List<ToolDefinition> result = adapter(registry, grounding)
                .discover(1L, 2L, "cs-agent", "cs_widget", "I need a refund", Map.of());

        // always-on leads the merged list
        assertThat(result).extracting(ToolDefinition::getToolCode)
                .containsExactly("escalate_to_human", "cmd:crm:list_leads");

        // always-on discovery must carry the turn channel so the provider can gate on it
        ArgumentCaptor<ToolDiscoveryContext> captor = ArgumentCaptor.forClass(ToolDiscoveryContext.class);
        verify(registry).discoverAlwaysOn(captor.capture());
        assertThat(captor.getValue().getChannel()).isEqualTo("cs_widget");
    }

    @Test
    void discover_alsoPassesChannelToMainDiscovery() {
        ToolProviderRegistry registry = mock(ToolProviderRegistry.class);
        GroundingService grounding = mock(GroundingService.class);
        when(grounding.ground(anyLong(), anyString(), any())).thenReturn(null);
        when(registry.discoverAlwaysOn(any())).thenReturn(List.of());
        when(registry.discoverAll(any())).thenReturn(List.of(tool("cmd:crm:list_leads")));

        adapter(registry, grounding).discover(1L, 2L, "cs-agent", "cs_widget", "hi", Map.of());

        ArgumentCaptor<ToolDiscoveryContext> captor = ArgumentCaptor.forClass(ToolDiscoveryContext.class);
        verify(registry).discoverAll(captor.capture());
        assertThat(captor.getValue().getChannel()).isEqualTo("cs_widget");
    }

    @Test
    void discover_noAlwaysOnTools_returnsOnlyDiscovered() {
        ToolProviderRegistry registry = mock(ToolProviderRegistry.class);
        GroundingService grounding = mock(GroundingService.class);
        when(grounding.ground(anyLong(), anyString(), any())).thenReturn(null);
        when(registry.discoverAlwaysOn(any())).thenReturn(List.of());
        when(registry.discoverAll(any())).thenReturn(List.of(tool("cmd:crm:list_leads")));

        List<ToolDefinition> result = adapter(registry, grounding)
                .discover(1L, 2L, "cs-agent", "web", "hi", Map.of());

        assertThat(result).extracting(ToolDefinition::getToolCode)
                .containsExactly("cmd:crm:list_leads");
    }
}
