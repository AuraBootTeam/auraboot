package com.auraboot.framework.automation;

import com.auraboot.framework.automation.entity.Automation;
import com.auraboot.framework.automation.entity.AutomationLog;

/** Only the final, confirmed transaction abort qualifies for a manual handoff. */
public interface EmployeeHandoffFailures {
    void record(Automation rule, AutomationLog failed);
}
