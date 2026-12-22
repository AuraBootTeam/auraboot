package com.auraboot.framework.bi.report.dataset;

import io.swagger.v3.oas.annotations.media.Schema;
import java.util.List;
import java.util.Set;

/** Optional versioned policy repository. OSS evaluates built-in checks without a provider. */
public interface QualityPolicy {
    enum Metric { ROWS, MISSING, REPEATED, SCANNED, MILLIS, COST }
    enum Comparison { ABOVE, BELOW }
    @Schema(name = "ReportQualityRule")
    record Rule(String name, String scope, Metric metric, Comparison comparison,
                double threshold, int penalty, boolean blocking) {
        public void validate() {
            if (name == null || name.isBlank() || name.length() > 60
                    || scope == null || !Set.of("all", "block", "cellGrid").contains(scope)
                    || metric == null || comparison == null || !Double.isFinite(threshold)
                    || threshold < 0 || threshold > 1e12 || penalty < 1 || penalty > 100
                    || (blocking && (metric == Metric.MILLIS || metric == Metric.COST)))
                throw new IllegalArgumentException("INVALID_RULE");
        }
        boolean applies(String mode) {
            return "all".equals(scope) || scope.equals(mode);
        }
    }
    @Schema(name = "ReportQualityPolicy")
    record Policy(int revision, List<Rule> rules) {
        public Policy {
            if (revision < 0 || rules == null || rules.size() > 20)
                throw new IllegalArgumentException("INVALID_POLICY");
            rules = List.copyOf(rules);
            rules.forEach(Rule::validate);
        }
    }
    Policy load(long tenant, long environment);
    boolean replace(long tenant, long environment, long author, Policy next);
}
