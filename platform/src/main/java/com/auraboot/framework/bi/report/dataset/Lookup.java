package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.check;

import java.math.*;
import java.util.*;
import java.util.function.IntFunction;

/** Row-major arrays retain holes and shape, including after dynamic expansion. */
final class Lookup {
    record Table(int rows, int columns, List<Object> values, java.util.function.IntConsumer hit) {
        Table(int rows, int columns, List<Object> values) {
            this(rows, columns, values, null);
        }

        Object selected(int index) {
            if (hit != null) hit.accept(index);
            return values.get(index);
        }

        Object result(int row, int column) {
            check(row >= 1 && row <= rows && column >= 1 && column <= columns, "INDEX_BOUNDS");
            return selected((row - 1) * columns + column - 1);
        }

        Table {
            check(
                    rows >= 0 && columns > 0 && (long) rows * columns == values.size(),
                    "ARRAY_SHAPE");
        }

        List<BigDecimal> numbers() {
            return values.stream().map(v -> v instanceof BigDecimal n ? n : null).toList();
        }

        boolean same(Table b) {
            return rows == b.rows && columns == b.columns;
        }

        Object get(int row, int column) {
            check(row >= 1 && row <= rows && column >= 1 && column <= columns, "INDEX_BOUNDS");
            return values.get((row - 1) * columns + column - 1);
        }

        List<Object> vector() {
            check(columns == 1 || rows == 1, "LOOKUP_VECTOR");
            return values;
        }
    }

    static boolean array(String op, int i) {
        return switch (op) {
            case "vlookup", "match" -> i == 1;
            case "index" -> i == 0;
            case "xlookup" -> i == 1 || i == 2;
            case "sumifs" -> i == 0 || i % 2 == 1;
            default -> false;
        };
    }

    static void validate(String op, int n) {
        check(
                switch (op) {
                    case "vlookup" -> n == 3 || n == 4;
                    case "xlookup" -> n >= 3 && n <= 6;
                    case "index", "match" -> n == 2 || n == 3;
                    case "sumifs" -> n >= 3 && n <= 33 && n % 2 == 1;
                    default -> false;
                },
                "FUNCTION_ARGUMENTS");
    }

    private static int integer(Object value) {
        check(value instanceof BigDecimal, "INTEGER_REQUIRED");
        try {
            return ((BigDecimal) value).intValueExact();
        } catch (ArithmeticException e) {
            throw new IllegalArgumentException("INTEGER_REQUIRED");
        }
    }

    static int compare(Object a, Object b) {
        if (a instanceof BigDecimal x && b instanceof BigDecimal y) return x.compareTo(y);
        if (a == null || b == null) return a == b ? 0 : a == null ? -1 : 1;
        if (a instanceof BigDecimal || b instanceof BigDecimal)
            return a instanceof BigDecimal ? -1 : 1;
        return String.valueOf(a).compareToIgnoreCase(String.valueOf(b));
    }

    // Excel wildcards, including escaped literals. No user-supplied regular expressions.
    private static boolean wildcard(Object value, String pattern) {
        if (!(value instanceof String s)) return false;
        int i = 0, j = 0, star = -1, from = 0;
        while (i < s.length()) {
            if (j < pattern.length() && pattern.charAt(j) == '*') {
                star = ++j;
                from = i;
                continue;
            }
            boolean escaped =
                    j + 1 < pattern.length()
                            && pattern.charAt(j) == '~'
                            && "*?~".indexOf(pattern.charAt(j + 1)) >= 0;
            int p = escaped ? j + 1 : j;
            if (p < pattern.length()
                    && (!escaped && pattern.charAt(p) == '?'
                            || s.regionMatches(true, i, pattern, p, 1))) {
                i++;
                j = p + 1;
            } else if (star != -1) {
                i = ++from;
                j = star;
            } else return false;
        }
        while (j < pattern.length() && pattern.charAt(j) == '*') j++;
        return j == pattern.length();
    }

    private static boolean criterion(Object v, Object criterion) {
        if (!(criterion instanceof String s)) return compare(v, criterion) == 0;
        String op = "=";
        for (String prefix : List.of(">=", "<=", "<>", "<", ">", "="))
            if (s.startsWith(prefix)) {
                op = prefix;
                s = s.substring(prefix.length());
                break;
            }
        if (s.isEmpty() && v == null) v = "";
        Object rhs = s;
        if (s.matches("[+-]?[0-9]+(?:[.][0-9]+)?")) rhs = new BigDecimal(s);
        if (rhs instanceof String && (op.equals("=") || op.equals("<>")))
            return wildcard(v, s) == op.equals("=");
        if ((v instanceof BigDecimal) != (rhs instanceof BigDecimal)) return op.equals("<>");
        int c = compare(v, rhs);
        return switch (op) {
            case ">" -> c > 0;
            case "<" -> c < 0;
            case ">=" -> c >= 0;
            case "<=" -> c <= 0;
            case "<>" -> c != 0;
            default -> c == 0;
        };
    }

    private static int find(
            List<Object> values, Object key, int mode, int direction, boolean lastEqual) {
        if (direction == 2 || direction == -2) {
            check(mode >= -1 && mode <= 1, "MATCH_MODE");
            int sign = direction > 0 ? 1 : -1, low = 0, high = values.size();
            while (low < high) {
                int mid = (low + high) >>> 1;
                if (compare(values.get(mid), key) * sign < 0) low = mid + 1;
                else high = mid;
            }
            if (low < values.size() && compare(values.get(low), key) == 0) return low;
            if (mode == 0) return -1;
            int near = mode == sign ? low : low - 1;
            return near < values.size() ? near : -1;
        }
        check(mode >= -1 && mode <= 2 && (direction == 1 || direction == -1), "MATCH_MODE");
        int best = -1;
        for (int t = 0; t < values.size(); t++) {
            int i = direction == 1 ? t : values.size() - 1 - t;
            var v = values.get(i);
            int cmp = compare(v, key);
            if (mode == 2 && key instanceof String s ? wildcard(v, s) : cmp == 0) {
                if (!lastEqual) return i;
                best = i;
            } else if ((mode == -1 && cmp < 0 || mode == 1 && cmp > 0)
                    && v != null
                    && ((v instanceof BigDecimal) == (key instanceof BigDecimal))
                    && (best < 0 || compare(v, values.get(best)) * mode < 0)) best = i;
        }
        return best;
    }

    static Object apply(String op, int n, IntFunction<Object> arg, MathContext math) {
        if (op.equals("index")) {
            var table = (Table) arg.apply(0);
            int index = integer(arg.apply(1));
            if (n == 2 && table.rows == 1) return table.result(1, index);
            return table.result(index, n == 3 ? integer(arg.apply(2)) : 1);
        }
        if (op.equals("sumifs")) {
            var total = (Table) arg.apply(0);
            var selected = new BitSet(total.values.size());
            selected.set(0, total.values.size());
            for (int j = 1; j < n; j += 2) {
                var test = (Table) arg.apply(j);
                check(total.same(test), "ARRAY_SHAPE");
                var rhs = arg.apply(j + 1);
                for (int i = selected.nextSetBit(0); i >= 0; i = selected.nextSetBit(i + 1))
                    if (!criterion(test.values.get(i), rhs)) selected.clear(i);
            }
            BigDecimal sum = BigDecimal.ZERO;
            for (int i = selected.nextSetBit(0); i >= 0; i = selected.nextSetBit(i + 1))
                if (total.selected(i) instanceof BigDecimal v) sum = sum.add(v, math);
            return sum;
        }
        var key = arg.apply(0);
        var keys = (Table) arg.apply(1);
        if (op.equals("xlookup")) {
            var returns = (Table) arg.apply(2);
            check(keys.same(returns), "ARRAY_SHAPE");
            int i =
                    find(
                            keys.vector(),
                            key,
                            n >= 5 ? integer(arg.apply(4)) : 0,
                            n >= 6 ? integer(arg.apply(5)) : 1,
                            false);
            if (i < 0 && n >= 4) {
                if (returns.hit != null) returns.hit.accept(-1);
                return arg.apply(3);
            }
            check(i >= 0, "NOT_FOUND");
            return returns.selected(i);
        }
        if (op.equals("match")) {
            int mode = n == 3 ? integer(arg.apply(2)) : 1;
            check(mode >= -1 && mode <= 1, "MATCH_MODE");
            int i = find(keys.vector(), key, mode == 0 ? 2 : -mode, 1, mode != 0);
            check(i >= 0, "NOT_FOUND");
            keys.selected(i);
            return BigDecimal.valueOf(i + 1);
        }
        int col = integer(arg.apply(2)), mode = n == 4 ? integer(arg.apply(3)) : 1;
        check(mode == 0 || mode == 1, "MATCH_MODE");
        List<Object> first = new ArrayList<>();
        for (int r = 1; r <= keys.rows; r++) first.add(keys.get(r, 1));
        int i = find(first, key, mode == 0 ? 2 : -1, 1, mode == 1);
        check(i >= 0, "NOT_FOUND");
        return keys.result(i + 1, col);
    }
}
