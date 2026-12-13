package com.auraboot.framework.meta.handler;

import com.auraboot.framework.meta.service.CommandHandler;
import com.auraboot.framework.meta.service.CommandHandlerContext;
import com.auraboot.framework.meta.service.DryRunSafe;
import com.auraboot.framework.organization.service.OrgEmployeeService;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

import java.util.Map;

@Component("orgEmployeeAccountLinkHandler")
@RequiredArgsConstructor
@DryRunSafe
public class OrgEmployeeAccountLinkHandler implements CommandHandler {
    private final OrgEmployeeService employees;

    @Override
    public String getHandlerName() {
        return "orgEmployeeAccountLinkHandler";
    }

    @Override
    public Map<String, Object> execute(CommandHandlerContext context) {
        if (context.getPayload().containsKey("org_emp_user_id")) {
            employees.synchronizeSavedAccount(context.getTargetRecordId());
        }
        return Map.of();
    }
}
