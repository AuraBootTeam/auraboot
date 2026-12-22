package com.auraboot.framework.dashboard.service.impl;

import com.auraboot.framework.exception.ValidationException;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import static com.auraboot.framework.dashboard.service.impl.DashboardServiceImpl.checkedLayout;
import static org.junit.jupiter.api.Assertions.*;

class ScreenRevisionTest {
    private final ObjectMapper json = new ObjectMapper();

    @Test
    void concurrentUpdatesCannotEraseOrOverwriteTheFirstSave() {
        var draft = json.createObjectNode();
        draft.putObject("screen").put("version", 1);
        var saved = checkedLayout(null, draft);
        assertFalse(draft.get("screen").has("revision"));
        assertThrows(ValidationException.class, () -> checkedLayout(saved, draft));
        assertThrows(ValidationException.class, () -> checkedLayout(saved, json.createObjectNode()));
        var next = saved.deepCopy();
        ((com.fasterxml.jackson.databind.node.ObjectNode) next.get("screen")).put("theme", "ink");
        var committed = checkedLayout(saved, next);
        assertNotEquals(saved.at("/screen/revision"), committed.at("/screen/revision"));
        assertThrows(ValidationException.class, () -> checkedLayout(committed, next));
        assertEquals(committed, checkedLayout(committed, committed));
    }

    @Test
    void publishedVersionsCanBeRetiredButNotRewritten() throws Exception {
        var initial = json.readTree("""
                {"screen":{"assets":[{"id":"x","widget":{"id":"x","config":{}},"version":1,"retired":false}]}}
                """);
        var stored = checkedLayout(null, initial);
        var retired = stored.deepCopy();
        ((com.fasterxml.jackson.databind.node.ObjectNode) retired.at("/screen/assets/0")).put("retired", true);
        var updated = checkedLayout(stored, retired);
        var forged = updated.deepCopy();
        ((com.fasterxml.jackson.databind.node.ObjectNode) forged.at("/screen/assets/0/widget")).put("title", "New");
        assertThrows(ValidationException.class, () -> checkedLayout(updated, forged));
    }
}
