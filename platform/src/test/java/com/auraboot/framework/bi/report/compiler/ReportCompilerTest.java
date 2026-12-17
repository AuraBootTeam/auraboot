package com.auraboot.framework.bi.report.compiler;

import static com.auraboot.framework.bi.report.compiler.ReportCompiler.*;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.bi.dao.entity.ReportEntity;
import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.databind.node.ObjectNode;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.io.IOException;
import java.util.List;

class ReportCompilerTest {
    private ObjectNode read(String name) throws IOException {
        try (var in = getClass().getResourceAsStream("/report/v2.1/" + name + ".json")) {
            return (ObjectNode) JSON.readTree(in);
        }
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "operations.block",
                "orderList.block",
                "budget.cellgrid",
                "reconciliation.cellgrid"
            })
    void deterministicAndTopological(String file) throws Exception {
        var doc = read(file);
        var p = compile(doc);
        assertEquals(p, compile(canonical(doc)));
        assertEquals(Op.LAYOUT, p.steps().getLast().op());
        assertEquals(p.steps().size(), schedule(p).stream().mapToInt(s -> s.tasks().size()).sum());
        if (file.startsWith("reconciliation")) {
            assertEquals(46, p.steps().size());
            assertEquals(179, p.steps().stream().mapToInt(s -> s.inputs().size()).sum());
            assertEquals(
                    "27051b09fb341fe6640d0361565f22dc3e63d1559b3a57f6a2eb00e8403b6526", p.digest());
        }
        var template =
                JSON.createObjectNode().put("format", "auraboot.report-template").put("version", 2);
        template.set("dsl", doc);
        assertEquals(doc, ReportContract.unpack(template));
        template.put("version", 1);
        assertThrows(Failure.class, () -> ReportContract.unpack(template));
    }

    @Test
    void rejectInvalidChanges() throws Exception {
        var doc = read("budget.cellgrid");
        for (var c : doc.at("/layout/cells"))
            if (str(c, "id").equals("person"))
                ((ObjectNode) c.at("/scope/left")).put("cell", "person");
        var r = ReportCompilation.preview("budget", doc, k -> null);
        assertEquals("person", r.sourceId());
        assertEquals("LEFT_PARENT", r.diagnostic().code());
        var old = new ReportEntity();
        old.setDsl(doc.toString());
        var patch = new ReportEntity();
        patch.setDsl("{}");
        assertThrows(
                BusinessException.class,
                () -> ReportCompilation.validateWrite(patch, old, k -> null));
        for (String key : List.of("$schema", "version", "unknown")) {
            var invalid = read("operations.block").put(key, "invalid");
            assertThrows(Failure.class, () -> compile(invalid));
        }
    }

    @Test
    void childRevisionAndCycles() throws Exception {
        var doc = read("reconciliation.cellgrid");
        var child = new ReportEntity();
        child.setVersion(2);
        child.setDsl(read("orderList.block").toString());
        assertEquals(
                "CHILD_REVISION",
                ReportCompilation.preview("root", doc, k -> child).diagnostic().code());
        child.setVersion(1);
        assertNull(ReportCompilation.preview("root", doc, k -> child).diagnostic());
        child.setDsl(doc.toString());
        assertEquals(
                "CHILD_CYCLE",
                ReportCompilation.preview("root", doc, k -> child).diagnostic().code());
    }
}
