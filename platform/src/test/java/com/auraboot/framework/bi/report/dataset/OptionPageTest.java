package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.bi.report.dataset.DatasetEngine.Choice;
import com.auraboot.framework.bi.report.dataset.DatasetEngine.Cursor;
import com.auraboot.framework.exception.BusinessException;

import org.junit.jupiter.api.Test;

class OptionPageTest {
    @Test
    void cursorAndDirectPageAgreeBeyondTwentyThousandWithUnorderedDuplicates() {
        var page = new OptionPage(1000, new Cursor("119999", "119999"), true);
        var direct = new OptionPage(1000, null, true);
        for (int i = 120020; i >= 100000; i--) {
            var key = Integer.toString(i);
            var row = new Choice(key, key, null);
            page.accept(row);
            page.accept(row);
            direct.accept(row);
        }
        assertEquals(direct.result(), page.result());
        assertEquals(20, page.result().rows().size());
        assertTrue(page.result().more());
        assertEquals("120000", page.result().rows().getFirst().value());
        assertEquals("120019", page.result().rows().getLast().value());
    }

    @Test
    void tieBreaksByValueAndRejectsAmbiguityBeforeBoundary() {
        var page = new OptionPage(1, new Cursor("Store", "B"), false);
        page.accept(new Choice("A", "Store", "parent"));
        page.accept(new Choice("C", "Store", null));
        page.accept(new Choice("B", "Store", null));
        assertFalse(page.result().more());
        assertEquals("C", page.result().rows().getFirst().value());
        assertThrows(BusinessException.class, () -> page.accept(new Choice("A", "Store", null)));
        assertThrows(BusinessException.class, () -> page.accept(new Choice("A", "X", "parent")));
    }

    @Test
    void invalidPositionFailsBeforeReadingData() {
        assertThrows(BusinessException.class, () -> new OptionPage(0, new Cursor("a", "a"), true));
        assertThrows(BusinessException.class, () -> new OptionPage(1, new Cursor(null, "a"), true));
        assertThrows(BusinessException.class,
                () -> new OptionPage(1, new Cursor("a", "b".repeat(513)), true));
    }
}
