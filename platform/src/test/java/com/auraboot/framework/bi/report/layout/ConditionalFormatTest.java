package com.auraboot.framework.bi.report.layout;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.bi.report.dataset.ReportFormula;
import com.auraboot.framework.bi.report.dataset.ReportInstances.Cell;
import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.*;

import org.junit.jupiter.api.Test;

import java.util.*;

class ConditionalFormatTest {
    final ObjectMapper mapper = new ObjectMapper();
    final ObjectNode doc = mapper.createObjectNode();
    final ObjectNode template =
            doc.putObject("layout").putArray("cells").addObject().put("id", "a");
    final ArrayNode rules = template.putArray("rules");

    Cell value(String raw) {
        return new Cell("a", List.of(), List.of(), raw);
    }

    ConditionalFormat engine() {
        return new ConditionalFormat(doc, List.of(value("-50"), value("0"), value("150")));
    }

    @Test
    void signedBarsAndEqualDomains() {
        var r = rules.addObject().put("op", "always").put("visual", "bar");
        var format = engine();
        var negative = format.apply(template, value("-50")).marks();
        assertEquals(0, negative.start());
        assertEquals(.25, negative.end());
        var positive = format.apply(template, value("150")).marks();
        assertEquals(.25, positive.start());
        assertEquals(1, positive.end());
        assertNull(format.apply(template, value(null)).marks());
        r.put("minimum", "0").put("maximum", "100");
        assertEquals(1, engine().apply(template, value("150")).marks().end());
        r.put("visual", "scale");
        r.remove(List.of("minimum", "maximum"));
        assertEquals(
                "#FFE8A3",
                new ConditionalFormat(doc, List.of(value("7")))
                        .apply(template, value("7"))
                        .properties()
                        .path("fill")
                        .asText());
    }

    @Test
    void firstPropertyWinsAndStopAndDisableWork() {
        var styles = doc.putArray("styles");
        styles.addObject().put("id", "one").put("fill", "#AABBCC");
        styles.addObject().put("id", "two").put("fill", "#010203").put("bold", true);
        var r = rules.addObject().put("op", "gt").put("value", "0").put("style", "one");
        rules.addObject().put("op", "always").put("style", "two").put("visual", "icons");
        var format = engine();
        var effect = format.apply(template, value("150"));
        assertTrue(effect.properties().path("bold").asBoolean());
        assertEquals("#AABBCC", effect.properties().path("fill").asText());
        assertEquals("up", effect.marks().icon());
        r.put("stop", true);
        assertNull(format.apply(template, value("150")).marks());
        r.put("disabled", true);
        assertEquals(
                "#010203", format.apply(template, value("150")).properties().path("fill").asText());
    }

    @Test
    void conditionsMustBePredicates() {
        var num = mapper.createObjectNode().put("kind", "number").put("value", "1");
        assertThrows(BusinessException.class, () -> ReportFormula.validateCondition(num));
        var predicate = mapper.createObjectNode().put("kind", "binary").put("op", "eq");
        predicate.set("left", num);
        predicate.set("right", num);
        ReportFormula.validateCondition(predicate);
    }

    @Test
    void stopSuppressesLaterVisibility() {
        var r = rules.addObject().put("op", "formula").put("stop", true).put("style", "one");
        rules.addObject().put("op", "always").put("hide", "row");
        var point =
                new GridTracks.Positioned(
                        template, new Cell("a", List.of(), List.of(), "1", null, 1), 0, 1, 1);
        assertEquals("", ConditionalFormat.hidden(point));
        r.put("disabled", true);
        assertEquals("row", ConditionalFormat.hidden(point));
    }
}
