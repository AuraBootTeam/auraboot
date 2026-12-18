package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.check;

import com.auraboot.framework.bi.report.dataset.DatasetEngine.Choice;
import com.auraboot.framework.bi.report.dataset.DatasetEngine.Cursor;
import com.auraboot.framework.bi.report.dataset.DatasetEngine.Options;

import java.util.*;

/** Ordered window over authorized projections. A cursor is a position, never a grant. */
final class OptionPage {
    static final int SIZE = 20;
    private static final Comparator<Choice> ORDER =
            Comparator.comparing(Choice::label).thenComparing(Choice::value);

    private final TreeSet<Choice> window = new TreeSet<>(ORDER);
    private final Map<String, Choice> identities;
    private final Choice boundary;
    private final int skip;

    OptionPage(int page, Cursor after, boolean labelIsKey) {
        if (after != null) {
            check(
                    page > 0
                            && valid(after.label())
                            && valid(after.value()),
                    "LOOKUP_CURSOR");
        }
        boundary = after == null ? null : new Choice(after.value(), after.label(), null);
        skip = after == null ? page * SIZE : 0;
        identities = labelIsKey ? null : new HashMap<>();
    }

    private static boolean valid(String value) {
        return value != null && !value.isBlank() && value.length() <= 512;
    }

    void accept(Choice choice) {
        // Check conflicting labels and tree parents even outside the requested window.
        if (identities != null) {
            var previous = identities.putIfAbsent(choice.value(), choice);
            check(previous == null || previous.equals(choice), "LOOKUP_AMBIGUOUS");
        }
        if (boundary != null && ORDER.compare(choice, boundary) <= 0) return;
        window.add(choice);
        if (window.size() > skip + SIZE + 1) window.pollLast();
    }

    Options result() {
        return new Options(
                window.stream().skip(skip).limit(SIZE).toList(), window.size() > skip + SIZE);
    }
}
