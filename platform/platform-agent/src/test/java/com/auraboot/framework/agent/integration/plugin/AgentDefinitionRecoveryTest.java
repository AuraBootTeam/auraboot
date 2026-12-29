package com.auraboot.framework.agent.integration.plugin;

import com.auraboot.framework.plugin.exception.PluginException;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class AgentDefinitionRecoveryTest {
    private final JdbcTemplate jdbc = mock(JdbcTemplate.class);
    private final ObjectMapper json = new ObjectMapper();
    private final AgentDefinitionRecovery recovery = new AgentDefinitionRecovery(jdbc, json, null);

    @Test
    void readsExistingTrackingRowsAndRestoresNullWithoutSynthesizingHistory() throws Exception {
        var row = Map.<String, Object>of("pid", "row", "previous_state", Map.of("schemaVersion", 1));
        assertEquals(json.valueToTree(row), json.readTree(recovery.restoreTrackingJson(Map.of(), row)));
        var empty = recovery.restoreTrackingJson(Map.of("trackingHistory", List.of()), Map.of("pid", "row"));
        assertTrue(json.readTree(empty).path("previous_state").isNull());
        verifyNoInteractions(jdbc);
    }

    @Test
    void moreThanOneThousandImportsStayFlatAndPopExactlyOneFrame() throws Exception {
        var history = new ArrayList<Object>();
        for (int i = 0; i < 1100; i++) {
            history.add(Map.of("schemaVersion", 1, "agent", Map.of("id", i), "evalCases", List.of(),
                    "tracking", Map.of("pid", "owner-" + i)));
        }
        history.add("{\"legacy\":true}");
        var restored = recovery.restoreTrackingJson(Map.of("trackingHistory", history), Map.of("pid", "head"));
        var previous = json.readTree(restored).path("previous_state");
        assertEquals("owner-0", previous.path("tracking").path("pid").asText());
        assertEquals(1100, previous.path("trackingHistory").size());
        assertEquals(json.valueToTree(history.subList(1, history.size())), previous.path("trackingHistory"));
        assertEquals(1101, history.size());
        verifyNoInteractions(jdbc);
    }

    @Test
    void legacyTailIsBoundOnceWithoutParsingOrRaisingDepthLimits() {
        String raw = "{\"prior\":".repeat(1001) + "null" + "}".repeat(1001);
        when(jdbc.queryForObject(anyString(), eq(String.class), eq("{\"pid\":\"row\"}"), eq(raw))).thenReturn("restored");
        assertEquals("restored", recovery.restoreTrackingJson(
                Map.of("trackingHistory", List.of(raw)), Map.of("pid", "row")));
    }

    @Test
    void refusesMalformedOrAmbiguousHistory() {
        assertThrows(PluginException.class, () -> recovery.restoreTrackingJson(Map.of(), Map.of("pid", "row")));
        for (Object history : List.of("bad", List.of("raw", "another"), List.of(Map.of("trackingHistory", List.of())))) {
            assertThrows(PluginException.class, () ->
                    recovery.restoreTrackingJson(Map.of("trackingHistory", history), Map.of("pid", "row")));
        }
        assertThrows(PluginException.class, () -> recovery.restoreTrackingJson(
                Map.of("trackingHistory", List.of()), Map.of("previous_state", Map.of())));
        verifyNoInteractions(jdbc);
    }
}
