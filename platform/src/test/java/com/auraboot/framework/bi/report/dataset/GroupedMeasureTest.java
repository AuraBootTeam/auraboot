package com.auraboot.framework.bi.report.dataset;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;

class GroupedMeasureTest {
    @Test
    void allKeysMustMatchAndPlainMeasuresStillSeeAllRows() throws Exception {
        var json = new ObjectMapper();
        var grouped = json.readTree("""
                {"id":"north","op":"sum","field":"amount","groupMatch":[
                {"field":"region","value":"North"},{"field":"category","value":"Books"}]}
                """);
        var total = json.readTree("""
                {"id":"total","op":"sum","field":"amount"}
                """);
        var bucket = new DatasetReducer.Bucket(List.of(grouped, total));
        bucket.add(Map.of("region","North","category","Books","amount",BigDecimal.TEN));
        bucket.add(Map.of("region","South","category","Books","amount",BigDecimal.ONE));
        bucket.add(Map.of("region","North","category","Food","amount",BigDecimal.ONE));
        bucket.add(Map.of("region","North","amount",BigDecimal.ONE));
        assertEquals(Map.of("north",BigDecimal.TEN,"total",BigDecimal.valueOf(13)),bucket.finish());
    }
}
