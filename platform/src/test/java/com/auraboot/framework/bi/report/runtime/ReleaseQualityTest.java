package com.auraboot.framework.bi.report.runtime;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.Test;

class ReleaseQualityTest {
    private final ObjectMapper mapper = new ObjectMapper();

    @Test
    void rejectsUnlabelledBlocksAndTableHeaders() throws Exception {
        for (String block : new String[] {"{\"title\":\" \"}",
                "{\"kind\":\"table\",\"columns\":[{\"label\":\" \"}]}"}) {
            var doc = mapper.readTree("{\"title\":\"Sales\",\"layout\":{\"blocks\":[" + block + "]}}");
            assertEquals(422, assertThrows(RunProtocol.Problem.class, () -> ReleaseQuality.check(doc)).status);
        }
    }

    @Test
    void checksEverySheetButPreservesNullableDivisionAndLazyBranches() throws Exception {
        var doc = mapper.readTree("""
                {"title":"Sales","policy":{"divisionByZero":"error"},
                 "layout":{"tabs":[{"layout":{"cells":[{"content":{"kind":"formula",
                   "expr":{"kind":"binary","op":"div","left":{"kind":"number","value":"3"},
                     "right":{"kind":"number","value":"-0.00"}}}}]}}]}}
                """);
        assertEquals("FORMULA_ZERO_DIVISOR",
                assertThrows(RunProtocol.Problem.class, () -> ReleaseQuality.check(doc)).getMessage());
        ReleaseQuality.check(mapper.readTree(doc.toString().replace("error", "null")));
        var content = (com.fasterxml.jackson.databind.node.ObjectNode)
                doc.at("/layout/tabs/0/layout/cells/0/content");
        var branch = mapper.createObjectNode().put("kind", "if");
        branch.set("else", content.get("expr"));
        content.set("expr", branch);
        ReleaseQuality.check(doc);
    }
}
