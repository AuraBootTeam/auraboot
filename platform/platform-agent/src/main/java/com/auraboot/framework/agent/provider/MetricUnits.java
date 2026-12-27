package com.auraboot.framework.agent.provider;

import static com.auraboot.framework.agent.provider.RelatedRecordQuery.unavailable;

import java.math.BigDecimal;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Only explicit units in a published field label. Never infer the unit from a technical identifier.
 */
record MetricUnits(String family, int scale) {
    static final Map<String, MetricUnits> UNITS =
            Map.of(
                    "秒",
                    new MetricUnits("duration", 1),
                    "分钟",
                    new MetricUnits("duration", 60),
                    "小时",
                    new MetricUnits("duration", 3600),
                    "克",
                    new MetricUnits("mass", 1),
                    "千克",
                    new MetricUnits("mass", 1000),
                    "吨",
                    new MetricUnits("mass", 1000000),
                    "毫米",
                    new MetricUnits("length", 1),
                    "厘米",
                    new MetricUnits("length", 10),
                    "米",
                    new MetricUnits("length", 1000),
                    "千米",
                    new MetricUnits("length", 1000000));
    private static final Pattern LABEL = Pattern.compile("[（(]([^()（）]+)[)）]$");

    static MetricUnits from(String text) {
        var match = LABEL.matcher(text);
        if (!match.find() || !UNITS.containsKey(match.group(1))) throw unavailable();
        return UNITS.get(match.group(1));
    }

    RelatedAggregation.Cell convert(RelatedAggregation.Cell value, String unit) {
        var target = UNITS.get(unit);
        if (target == null || !family.equals(target.family)) throw unavailable();
        if (value == null) return null;
        return new RelatedAggregation.Cell(
                value.value().multiply(BigDecimal.valueOf(scale)),
                value.denominator().multiply(BigDecimal.valueOf(target.scale)));
    }
}
