package com.auraboot.framework.bi.report.compiler;

import static com.auraboot.framework.bi.report.compiler.ReportCompiler.require;

import java.time.LocalDate;
import java.time.temporal.TemporalAdjusters;
import java.util.regex.Pattern;

/** Pure date expressions over a revision's anchor. No clock, scripts or dataset access. */
final class PeriodFormula {
    private static final Pattern CALL =
            Pattern.compile("(EDATE|EOMONTH|ADDDAYS|FYSTART|FYEND) *\\(");
    private static final Pattern ARG = Pattern.compile(", *(-?[0-9]{1,4}) *\\)");
    private final String expression;
    private int pos;
    private final int firstMonth;
    private final LocalDate anchor;

    private PeriodFormula(String expression, LocalDate anchor, int firstMonth) {
        this.expression = expression;
        this.anchor = anchor;
        this.firstMonth = firstMonth;
    }

    static LocalDate evaluate(String expression, LocalDate anchor, int firstMonth) {
        valid(expression.length() <= 256);
        var parser = new PeriodFormula(expression, anchor, firstMonth);
        var result = parser.date(0);
        valid(parser.skip() == expression.length());
        return result;
    }

    private static void valid(boolean ok) {
        require(ok, "PERIOD_FORMULA", "/parameters/period/formula");
    }

    private int skip() {
        while (pos < expression.length() && expression.charAt(pos) == ' ') pos++;
        return pos;
    }

    private LocalDate date(int depth) {
        valid(depth <= 8);
        if (expression.startsWith("ANCHOR", skip())) {
            pos += 6;
            return anchor;
        }
        var call = CALL.matcher(expression).region(pos, expression.length());
        valid(call.lookingAt());
        String name = call.group(1);
        pos = call.end();
        LocalDate value = date(depth + 1);
        skip();
        if (name.equals("FYSTART") || name.equals("FYEND")) {
            valid(expression.startsWith(")", pos));
            pos++;
            var start =
                    value.withDayOfMonth(1)
                            .minusMonths(Math.floorMod(value.getMonthValue() - firstMonth, 12));
            value = name.equals("FYSTART") ? start : start.plusYears(1).minusDays(1);
        } else {
            var arg = ARG.matcher(expression).region(pos, expression.length());
            valid(arg.lookingAt());
            pos = arg.end();
            int n = Integer.parseInt(arg.group(1));
            value =
                    switch (name) {
                        case "EDATE" -> value.plusMonths(n);
                        case "EOMONTH" ->
                                value.plusMonths(n).with(TemporalAdjusters.lastDayOfMonth());
                        case "ADDDAYS" -> value.plusDays(n);
                        default -> throw new IllegalStateException();
                    };
        }
        valid(value.getYear() >= 1 && value.getYear() <= 9999);
        return value;
    }
}
