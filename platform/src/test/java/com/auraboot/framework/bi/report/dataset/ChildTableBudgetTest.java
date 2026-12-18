package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.exception.BusinessException;

import org.junit.jupiter.api.Test;

class ChildTableBudgetTest {
    @Test
    void siblingsShareOneWorkLimit() {
        var budget = new ChildTable.Budget();
        budget.debit(99999);
        budget.debit(1);
        assertThrows(BusinessException.class, () -> budget.debit(1));
    }
}
