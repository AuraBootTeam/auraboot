package com.auraboot.framework.organization.service;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.common.constant.StatusConstants;
import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.meta.dto.AuditTrailEvent;
import com.auraboot.framework.meta.dto.DynamicQueryRequest;
import com.auraboot.framework.meta.dto.PaginationResult;
import com.auraboot.framework.meta.dto.QueryCondition;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.meta.service.impl.AuditTrailService;
import com.auraboot.framework.permission.service.UserPermissionService;
import com.auraboot.framework.tenant.dao.entity.TenantMember;
import com.auraboot.framework.tenant.service.TenantMemberApplicationService;
import com.auraboot.framework.tenant.service.TenantMemberService;
import com.auraboot.framework.user.dao.entity.User;
import com.auraboot.framework.user.service.UserService;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import lombok.RequiredArgsConstructor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.Map;

import static com.auraboot.framework.meta.dto.QueryCondition.Operator.EQ;
import static com.auraboot.framework.meta.dto.QueryCondition.Operator.IS_NULL;

@Service
@RequiredArgsConstructor
public class AccountPersonnelLinkService {
    private static final String PERSONNEL_MODEL = "org_employee";
    private static final String HUMAN = "human";
    private static final int PAGE_SIZE = 20;

    private final DynamicDataService data;
    private final TenantMemberApplicationService accounts;
    private final TenantMemberService members;
    private final UserService users;
    private final UserPermissionService permissions;
    private final JdbcTemplate jdbc;
    private final AuditTrailService audit;

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public PaginationResult<PersonnelOption> candidates(String memberPid, String keyword, int page, Long actorId) {
        TenantMember member = requireAccount(memberPid, actorId);
        requireAvailableAccount(member);
        var result = data.list(PERSONNEL_MODEL, DynamicQueryRequest.builder()
                .pageNum(page)
                .pageSize(PAGE_SIZE)
                .keyword(keyword.strip())
                .conditions(List.of(
                        condition("org_emp_status", EQ, StatusConstants.ACTIVE),
                        condition("org_emp_type", EQ, HUMAN),
                        condition("org_emp_member_id", IS_NULL, null),
                        condition("org_emp_user_id", IS_NULL, null)))
                .build());
        return PaginationResult.of(result.getRecords().stream().map(PersonnelOption::from).toList(),
                result.getTotal(), page, PAGE_SIZE);
    }

    @Transactional(isolation = Isolation.REPEATABLE_READ)
    public void link(String memberPid, String employeePid, Long actorId) {
        TenantMember member = requireAccount(memberPid, actorId);
        User user = requireAvailableAccount(member);
        requireReadablePersonnel(employeePid);

        // Guard both writes against stale pairs and let PostgreSQL reject concurrent row changes.
        int employeeUpdated = jdbc.update("""
                UPDATE mt_org_employee
                   SET org_emp_member_id = ?, org_emp_user_id = ?, updated_by = ?,
                       updated_at = CURRENT_TIMESTAMP, row_version = row_version + 1
                 WHERE tenant_id = ? AND pid = ? AND deleted_flag = FALSE
                   AND org_emp_status = 'active' AND org_emp_type = 'human'
                   AND org_emp_member_id IS NULL AND org_emp_user_id IS NULL
                """, memberPid, user.getPid(), actorId, member.getTenantId(), employeePid);
        requireUpdated(employeeUpdated);
        int accountUpdated = jdbc.update("""
                UPDATE ab_tenant_member
                   SET employee_id = (SELECT id FROM mt_org_employee WHERE tenant_id = ? AND pid = ?),
                       updated_at = CURRENT_TIMESTAMP
                 WHERE tenant_id = ? AND id = ? AND deleted_flag = FALSE
                   AND status = 'active' AND employee_id IS NULL
                """, member.getTenantId(), employeePid, member.getTenantId(), member.getId());
        requireUpdated(accountUpdated);
        auditChange(member, actorId, null, employeePid);
    }

    @Transactional(isolation = Isolation.REPEATABLE_READ)
    public void unlink(String memberPid, String employeePid, Long actorId) {
        TenantMember member = requireAccount(memberPid, actorId);
        requireReadablePersonnel(employeePid);

        int employeeUpdated = jdbc.update("""
                UPDATE mt_org_employee
                   SET org_emp_member_id = NULL, org_emp_user_id = NULL, updated_by = ?,
                       updated_at = CURRENT_TIMESTAMP, row_version = row_version + 1
                 WHERE tenant_id = ? AND pid = ? AND deleted_flag = FALSE
                   AND org_emp_member_id = ?
                """, actorId, member.getTenantId(), employeePid, memberPid);
        requireUpdated(employeeUpdated);
        int accountUpdated = jdbc.update("""
                UPDATE ab_tenant_member
                   SET employee_id = NULL, updated_at = CURRENT_TIMESTAMP
                 WHERE tenant_id = ? AND id = ? AND deleted_flag = FALSE
                   AND employee_id = (SELECT id FROM mt_org_employee WHERE tenant_id = ? AND pid = ?)
                """, member.getTenantId(), member.getId(), member.getTenantId(), employeePid);
        requireUpdated(accountUpdated);
        auditChange(member, actorId, employeePid, null);
    }

    private TenantMember requireAccount(String memberPid, Long actorId) {
        accounts.getMemberById(memberPid, actorId);
        if (!permissions.hasPermission(actorId, "model.org_employee.read")) {
            throw new BusinessException(ResponseCode.FORBIDDEN);
        }
        TenantMember member = members.findByPid(memberPid);
        if (member == null || !member.getTenantId().equals(MetaContext.getCurrentTenantId())) {
            throw new BusinessException(ResponseCode.NOT_FOUND);
        }
        return member;
    }

    private User requireAvailableAccount(TenantMember member) {
        User user = users.findByUserId(member.getUserId());
        if (member.getEmployeeId() != null || !StatusConstants.ACTIVE.equals(member.getStatus())
                || user == null || (user.getUserType() != null && !HUMAN.equalsIgnoreCase(user.getUserType()))) {
            throw new BusinessException(ResponseCode.BadParam, "The account is unavailable for personnel linking");
        }
        return user;
    }

    private void requireReadablePersonnel(String employeePid) {
        if (data.getById(PERSONNEL_MODEL, employeePid) == null) {
            throw new BusinessException(ResponseCode.NOT_FOUND);
        }
    }

    private void requireUpdated(int affectedRows) {
        if (affectedRows != 1) {
            throw new BusinessException(ResponseCode.BadParam, "The personnel link has changed or is unavailable");
        }
    }

    private void auditChange(TenantMember member, Long actorId, String before, String after) {
        var json = JsonNodeFactory.instance;
        audit.recordInCurrentTransaction(AuditTrailEvent.builder()
                .tenantId(member.getTenantId())
                .entityType("tenant_member")
                .entityId(member.getId())
                .entityPid(member.getPid())
                .eventType("DATA_CHANGE")
                .operationType("UPDATE")
                .actorId(actorId)
                .changedFields(new String[]{"employee_id"})
                .beforeSnapshot(json.objectNode().put("employeePid", before))
                .afterSnapshot(json.objectNode().put("employeePid", after))
                .build());
    }

    private static QueryCondition condition(String field, QueryCondition.Operator operator, String value) {
        return QueryCondition.builder().fieldName(field).operator(operator).value(value).build();
    }

    public record PersonnelOption(String pid, String name, String code, String department, String position) {
        private static PersonnelOption from(Map<String, Object> record) {
            return new PersonnelOption(text(record, "pid"), text(record, "org_emp_name"), text(record, "org_emp_code"),
                    text(record, "org_emp_dept_id_display"), text(record, "org_emp_position_id_display"));
        }

        private static String text(Map<String, Object> record, String field) {
            return record.get(field) instanceof String value ? value : null;
        }
    }
}
