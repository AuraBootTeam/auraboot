package com.auraboot.framework.organization.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.auth.service.PasswordPolicyService;
import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.organization.dto.CreateEmployeeRequest;
import com.auraboot.framework.organization.dto.EmployeeAccountProvisionResponse;
import com.auraboot.framework.organization.dto.LinkMemberRequest;
import com.auraboot.framework.organization.dto.OrgEmployeeDTO;
import com.auraboot.framework.organization.dto.TransferRequest;
import com.auraboot.framework.rbac.entity.Role;
import com.auraboot.framework.rbac.service.RoleService;
import com.auraboot.framework.tenant.dao.entity.TenantMember;
import com.auraboot.framework.tenant.service.TenantMemberService;
import com.auraboot.framework.user.dao.entity.User;
import com.auraboot.framework.user.service.UserService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.jdbc.core.JdbcTemplate;

import java.lang.reflect.Field;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.contains;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
@DisplayName("OrgEmployeeServiceImpl")
class OrgEmployeeServiceImplTest {

    @Mock private DynamicDataService dynamicDataService;
    @Mock private UserService userService;
    @Mock private TenantMemberService tenantMemberService;
    @Mock private OrganizationServiceImpl organizationService;
    @Mock private RoleService roleService;
    @Mock private PasswordPolicyService passwordPolicyService;
    @Mock private JdbcTemplate jdbcTemplate;

    private OrgEmployeeServiceImpl service;

    @BeforeEach
    void setUp() throws Exception {
        service = new OrgEmployeeServiceImpl(
            dynamicDataService, userService, tenantMemberService, organizationService, roleService,
            passwordPolicyService);
        injectField(service, "jdbcTemplate", jdbcTemplate);
        MetaContext.setContext(1L, 5L, "user-pid", "alice");
    }

    @Test
    @DisplayName("openAccount creates user and member, links both sides, and returns temporary password")
    void openAccountCreatesUserAndMember() {
        Map<String, Object> employee = new HashMap<>();
        employee.put("id", 200L);
        employee.put("pid", "emp-1");
        employee.put("org_emp_name", "Alice");
        employee.put("org_emp_email", "alice@x");
        when(dynamicDataService.getById("org_employee", "emp-1")).thenReturn(employee);
        when(userService.findByEmail("alice@x")).thenReturn(null);
        when(userService.findByUserName("emp_emp1")).thenReturn(null);
        when(passwordPolicyService.validate(anyString())).thenReturn(List.of());

        User user = new User();
        user.setId(99L);
        user.setPid("user-99");
        user.setEmail("alice@x");
        user.setUserName("emp_emp1");
        when(userService.signUp(eq("alice@x"), anyString(), eq("Alice"), eq("emp_emp1"))).thenReturn(user);
        when(tenantMemberService.findByTenantIdAndUserId(1L, 99L)).thenReturn(null);

        TenantMember member = new TenantMember();
        member.setId(50L);
        member.setPid("mem-50");
        when(tenantMemberService.addMember(99L, 1L, "active")).thenReturn(member);

        Role defaultRole = new Role();
        defaultRole.setId(8L);
        defaultRole.setCode("member");
        when(roleService.findDefaultRole(1L)).thenReturn(defaultRole);

        EmployeeAccountProvisionResponse response = service.openAccount("emp-1");

        assertTrue(response.isCreatedUser());
        assertTrue(response.isCreatedMember());
        assertNotNull(response.getTemporaryPassword());
        assertEquals("user-99", response.getUserPid());
        assertEquals("mem-50", response.getMemberPid());
        assertEquals(200L, member.getEmployeeId());
        assertEquals(List.of("member"), response.getAssignedRoles());
        verify(tenantMemberService).updateMember(member);
        verify(dynamicDataService).update(eq("org_employee"), eq("emp-1"), argThat(data ->
            "user-99".equals(data.get("org_emp_user_id")) && "mem-50".equals(data.get("org_emp_member_id"))));
        verify(roleService).assignRoleToMember(50L, 8L, 1L);
    }

    @Test
    @DisplayName("getUnlinkedMembers filters linked, inactive, missing-user, and keyword-mismatched members")
    void getUnlinkedMembersFiltersAndProjectsUsers() {
        TenantMember matching = member(1L, "member-1", null, "active");
        TenantMember linked = member(2L, "member-2", 200L, "active");
        TenantMember inactive = member(3L, "member-3", null, "inactive");
        TenantMember missingUser = member(4L, "member-4", null, "active");
        when(tenantMemberService.findByTenantId(1L))
                .thenReturn(List.of(matching, linked, inactive, missingUser));

        User user = new User();
        user.setId(1L);
        user.setNickName("Alice Example");
        user.setEmail("alice@example.com");
        user.setMobile("13800000000");
        when(userService.findByUserId(1L)).thenReturn(user);
        when(userService.findByUserId(4L)).thenReturn(null);

        List<Map<String, Object>> result = service.getUnlinkedMembers("EXAMPLE");

        assertEquals(1, result.size());
        assertEquals("member-1", result.getFirst().get("memberPid"));
        assertEquals("Alice Example", result.getFirst().get("name"));
        verify(userService, never()).findByUserId(2L);
        verify(userService, never()).findByUserId(3L);
    }

    private TenantMember member(Long userId, String pid, Long employeeId, String status) {
        TenantMember member = new TenantMember();
        member.setUserId(userId);
        member.setPid(pid);
        member.setEmployeeId(employeeId);
        member.setStatus(status);
        return member;
    }

    @Test
    @DisplayName("openAccount creates a username-only account when employee email is absent")
    void openAccountCreatesUserWithoutEmail() {
        Map<String, Object> employee = new HashMap<>();
        employee.put("id", 202L);
        employee.put("pid", "emp-no-email");
        employee.put("org_emp_name", "No Email Employee");
        when(dynamicDataService.getById("org_employee", "emp-no-email")).thenReturn(employee);
        when(userService.findByUserName("emp_empnoemail")).thenReturn(null);
        when(passwordPolicyService.validate(anyString())).thenReturn(List.of());

        User user = new User();
        user.setId(101L);
        user.setPid("user-no-email");
        user.setEmail(null);
        user.setUserName("emp_empnoemail");
        when(userService.signUp(
                isNull(), anyString(), eq("No Email Employee"), eq("emp_empnoemail")))
                .thenReturn(user);
        when(tenantMemberService.findByTenantIdAndUserId(1L, 101L)).thenReturn(null);

        TenantMember member = new TenantMember();
        member.setId(52L);
        member.setPid("mem-no-email");
        when(tenantMemberService.addMember(101L, 1L, "active")).thenReturn(member);

        EmployeeAccountProvisionResponse response = service.openAccount("emp-no-email");

        assertTrue(response.isCreatedUser());
        assertTrue(response.isCreatedMember());
        assertNull(response.getEmail());
        assertEquals("emp_empnoemail", response.getUserName());
        assertEquals("No Email Employee", response.getDisplayName());
        assertNotNull(response.getTemporaryPassword());
        assertEquals(202L, member.getEmployeeId());
        verify(userService, never()).findByEmail(anyString());
        verify(userService).signUp(
                isNull(), anyString(), eq("No Email Employee"), eq("emp_empnoemail"));
        verify(dynamicDataService).update(eq("org_employee"), eq("emp-no-email"), argThat(data ->
                "user-no-email".equals(data.get("org_emp_user_id"))
                        && "mem-no-email".equals(data.get("org_emp_member_id"))));
    }

    @Test
    @DisplayName("openAccount reuses existing user and member without resetting password or roles")
    void openAccountReusesExistingUserAndMember() {
        Map<String, Object> employee = new HashMap<>();
        employee.put("id", 201L);
        employee.put("pid", "emp-2");
        employee.put("org_emp_name", "Bob");
        employee.put("org_emp_email", "bob@x");
        when(dynamicDataService.getById("org_employee", "emp-2")).thenReturn(employee);

        User user = new User();
        user.setId(100L);
        user.setPid("user-100");
        user.setEmail("bob@x");
        user.setUserName("bob");
        when(userService.findByEmail("bob@x")).thenReturn(user);

        TenantMember member = new TenantMember();
        member.setId(51L);
        member.setPid("mem-51");
        when(tenantMemberService.findByTenantIdAndUserId(1L, 100L)).thenReturn(member);

        EmployeeAccountProvisionResponse response = service.openAccount("emp-2");

        assertFalse(response.isCreatedUser());
        assertFalse(response.isCreatedMember());
        assertNull(response.getTemporaryPassword());
        assertEquals(List.of(), response.getAssignedRoles());
        assertEquals(201L, member.getEmployeeId());
        verify(userService, never()).signUp(any(), any(), any(), any());
        verify(roleService, never()).assignRoleToMember(any(), any(), any());
        verify(dynamicDataService).update(eq("org_employee"), eq("emp-2"), anyMap());
    }

    @AfterEach
    void tearDown() {
        MetaContext.clear();
    }

    static void injectField(Object target, String name, Object value) throws Exception {
        Class<?> c = target.getClass();
        while (c != null) {
            try {
                Field f = c.getDeclaredField(name);
                f.setAccessible(true);
                f.set(target, value);
                return;
            } catch (NoSuchFieldException ignored) {
                c = c.getSuperclass();
            }
        }
        throw new NoSuchFieldException(name);
    }

    private CreateEmployeeRequest createRequest() {
        CreateEmployeeRequest r = new CreateEmployeeRequest();
        r.setName("Alice");
        r.setEmail("alice@x");
        r.setPhone("123");
        r.setGender("F");
        r.setDeptPid("d1");
        r.setPositionPid("p1");
        r.setManagerPid("m1");
        return r;
    }

    @Test
    @DisplayName("createWithUser creates user, member, employee, and writes back link")
    void createWithUserHappy() {
        User user = new User();
        user.setId(99L);
        user.setPid("user-pid-99");
        when(userService.signUp(eq("alice@x"), anyString(), eq("Alice"))).thenReturn(user);

        TenantMember member = new TenantMember();
        member.setId(50L);
        member.setPid("mem-50");
        when(tenantMemberService.addMember(99L, 1L, "active")).thenReturn(member);

        Map<String, Object> created = new HashMap<>();
        created.put("id", 200L);
        created.put("pid", "emp-pid");
        when(dynamicDataService.create(eq("org_employee"), anyMap())).thenReturn(created);

        OrgEmployeeDTO dto = new OrgEmployeeDTO("emp-pid", "Alice", null, "alice@x", "123",
            "F", "d1", "Eng", "p1", "Engineer", "ACTIVE", "human", "mem-50", "user-pid-99");
        when(organizationService.toEmployeeDTO(created)).thenReturn(dto);

        OrgEmployeeDTO result = service.createWithUser(createRequest());
        assertEquals("emp-pid", result.pid());
        assertEquals(200L, member.getEmployeeId());
        verify(tenantMemberService).updateMember(member);
    }

    @Test
    @DisplayName("createWithUser handles minimal request without optional fields")
    void createWithUserMinimal() {
        CreateEmployeeRequest r = new CreateEmployeeRequest();
        r.setName("B");
        r.setEmail("b@x");
        r.setPhone("9");
        r.setDeptPid("d1");

        User user = new User();
        user.setId(1L);
        user.setPid("u1");
        when(userService.signUp(anyString(), anyString(), anyString())).thenReturn(user);
        TenantMember m = new TenantMember();
        m.setId(2L);
        m.setPid("m1");
        when(tenantMemberService.addMember(any(), any(), any())).thenReturn(m);

        Map<String, Object> created = new HashMap<>();
        created.put("id", 5);
        created.put("pid", "emp1");
        when(dynamicDataService.create(eq("org_employee"), anyMap())).thenReturn(created);
        when(organizationService.toEmployeeDTO(created)).thenReturn(null);

        service.createWithUser(r);
        assertEquals(5L, m.getEmployeeId());
    }

    @Test
    @DisplayName("linkMember succeeds and writes back")
    void linkMemberHappy() {
        TenantMember member = new TenantMember();
        member.setId(50L);
        member.setTenantId(1L);
        member.setPid("mem-50");
        member.setUserId(99L);
        when(tenantMemberService.findByPid("mem-50")).thenReturn(member);

        User user = new User();
        user.setNickName("Alice");
        user.setEmail("alice@x");
        user.setMobile("13800000000");
        user.setPid("u-pid");
        when(userService.findByUserId(99L)).thenReturn(user);

        Map<String, Object> created = new HashMap<>();
        created.put("id", 200L);
        created.put("pid", "emp-pid");
        when(dynamicDataService.create(eq("org_employee"), anyMap())).thenReturn(created);
        when(organizationService.toEmployeeDTO(created)).thenReturn(null);

        LinkMemberRequest req = new LinkMemberRequest();
        req.setMemberPid("mem-50");
        req.setEmployeeCode("EMP001");
        req.setDeptPid("d1");
        req.setPositionPid("p1");

        service.linkMember(req);
        assertEquals(200L, member.getEmployeeId());
        verify(tenantMemberService).updateMember(member);
        verify(dynamicDataService).create(eq("org_employee"), argThat(data ->
                "EMP001".equals(data.get("org_emp_code"))
                        && "13800000000".equals(data.get("org_emp_phone"))));
    }

    @Test
    @DisplayName("linkExistingMember links an unbound employee and member bidirectionally")
    void linkExistingMemberHappy() {
        Map<String, Object> employee = new HashMap<>();
        employee.put("id", 200L);
        employee.put("pid", "emp-existing");
        when(dynamicDataService.getById("org_employee", "emp-existing")).thenReturn(employee);

        TenantMember member = new TenantMember();
        member.setId(50L);
        member.setTenantId(1L);
        member.setPid("mem-50");
        member.setUserId(99L);
        when(tenantMemberService.findByPid("mem-50")).thenReturn(member);
        User user = new User();
        user.setPid("user-pid");
        when(userService.findByUserId(99L)).thenReturn(user);
        when(dynamicDataService.update(eq("org_employee"), eq("emp-existing"), anyMap()))
                .thenReturn(employee);
        OrgEmployeeDTO expected = new OrgEmployeeDTO(
                "emp-existing", "Alice", "EMP001", null, null, null,
                "d1", "Sales", "p1", "Sales", "active", "human", "mem-50", "user-pid");
        when(organizationService.toEmployeeDTO(anyMap())).thenReturn(expected);

        OrgEmployeeDTO result = service.linkExistingMember("emp-existing", "mem-50");

        assertEquals("emp-existing", result.pid());
        assertEquals(200L, member.getEmployeeId());
        verify(dynamicDataService).update(eq("org_employee"), eq("emp-existing"), argThat(data ->
                "user-pid".equals(data.get("org_emp_user_id"))
                        && "mem-50".equals(data.get("org_emp_member_id"))));
        verify(organizationService).toEmployeeDTO(argThat(data ->
                "emp-existing".equals(data.get("pid"))
                        && "user-pid".equals(data.get("org_emp_user_id"))
                        && "mem-50".equals(data.get("org_emp_member_id"))));
        verify(tenantMemberService).updateMember(member);
    }

    @Test
    @DisplayName("linkMember uses userName when nickName null")
    void linkMemberUsesUserName() {
        TenantMember m = new TenantMember();
        m.setId(50L);
        m.setTenantId(1L);
        m.setUserId(99L);
        when(tenantMemberService.findByPid("mem-50")).thenReturn(m);

        User u = new User();
        u.setUserName("bob");
        u.setEmail("b@x");
        u.setPid("u");
        when(userService.findByUserId(99L)).thenReturn(u);

        Map<String, Object> created = new HashMap<>();
        created.put("id", 1L);
        when(dynamicDataService.create(eq("org_employee"), anyMap())).thenReturn(created);

        LinkMemberRequest req = new LinkMemberRequest();
        req.setMemberPid("mem-50");
        req.setDeptPid("d1");
        service.linkMember(req);
    }

    @Test
    @DisplayName("linkMember fails when member missing / already linked / user missing")
    void linkMemberRejections() {
        LinkMemberRequest req = new LinkMemberRequest();
        req.setMemberPid("mem-50");
        req.setDeptPid("d1");

        when(tenantMemberService.findByPid("mem-50")).thenReturn(null);
        assertThrows(BusinessException.class, () -> service.linkMember(req));

        TenantMember alreadyLinked = new TenantMember();
        alreadyLinked.setTenantId(1L);
        alreadyLinked.setEmployeeId(123L);
        when(tenantMemberService.findByPid("mem-50")).thenReturn(alreadyLinked);
        assertThrows(BusinessException.class, () -> service.linkMember(req));

        TenantMember m = new TenantMember();
        m.setTenantId(1L);
        m.setUserId(99L);
        when(tenantMemberService.findByPid("mem-50")).thenReturn(m);
        when(userService.findByUserId(99L)).thenReturn(null);
        assertThrows(BusinessException.class, () -> service.linkMember(req));
    }

    @Test
    @DisplayName("unlinkMember clears both sides via SQL")
    void unlinkMember() {
        Map<String, Object> emp = new HashMap<>();
        emp.put("org_emp_member_id", "mem-50");
        when(dynamicDataService.getById("org_employee", "emp-1")).thenReturn(emp);

        service.unlinkMember("emp-1");
        verify(jdbcTemplate).update(contains("mt_org_employee"), eq("emp-1"));
        verify(jdbcTemplate).update(contains("ab_tenant_member"), eq("mem-50"));
    }

    @Test
    @DisplayName("unlinkMember skips member-side update when no member")
    void unlinkMemberNoMember() {
        Map<String, Object> emp = new HashMap<>();
        when(dynamicDataService.getById("org_employee", "emp-1")).thenReturn(emp);
        service.unlinkMember("emp-1");
        verify(jdbcTemplate, times(1)).update(contains("mt_org_employee"), eq("emp-1"));
        verify(jdbcTemplate, never()).update(contains("ab_tenant_member"), anyString());
    }

    @Test
    @DisplayName("unlinkMember fails when employee missing")
    void unlinkMemberMissing() {
        when(dynamicDataService.getById("org_employee", "missing")).thenReturn(null);
        assertThrows(BusinessException.class, () -> service.unlinkMember("missing"));
    }

    @Test
    @DisplayName("transfer updates dept and optional position")
    void transfer() {
        Map<String, Object> emp = new HashMap<>();
        when(dynamicDataService.getById("org_employee", "emp-1")).thenReturn(emp);

        TransferRequest req = new TransferRequest();
        req.setNewDeptPid("d2");
        req.setNewPositionPid("p2");
        when(dynamicDataService.getById("org_position", "p2")).thenReturn(Map.of("org_pos_dept_id", "d2"));
        when(dynamicDataService.getById("org_department", "d2")).thenReturn(Map.of());
        service.transfer("emp-1", req);
        verify(dynamicDataService).update(eq("org_employee"), eq("emp-1"), anyMap());
    }

    @Test
    @DisplayName("transfer without position pid still updates")
    void transferNoPosition() {
        when(dynamicDataService.getById("org_employee", "emp-1")).thenReturn(new HashMap<>());
        TransferRequest req = new TransferRequest();
        req.setNewDeptPid("d2");
        when(dynamicDataService.getById("org_department", "d2")).thenReturn(Map.of());
        service.transfer("emp-1", req);
        verify(dynamicDataService).update(eq("org_employee"), eq("emp-1"), anyMap());
    }

    @Test
    @DisplayName("transfer fails when employee missing")
    void transferMissing() {
        when(dynamicDataService.getById("org_employee", "missing")).thenReturn(null);
        TransferRequest req = new TransferRequest();
        req.setNewDeptPid("d2");
        assertThrows(BusinessException.class, () -> service.transfer("missing", req));
    }

    @Test
    @DisplayName("batchTransfer iterates pids")
    void batchTransfer() {
        when(dynamicDataService.getById(eq("org_employee"), anyString())).thenReturn(new HashMap<>());
        TransferRequest req = new TransferRequest();
        req.setNewDeptPid("d2");
        when(dynamicDataService.getById("org_department", "d2")).thenReturn(Map.of());
        service.batchTransfer(List.of("e1", "e2", "e3"), req);
        verify(dynamicDataService, times(3)).update(eq("org_employee"), anyString(), anyMap());
    }

    @Test
    void transferClearsPreviousPositionWithoutChangingAccount() {
        when(dynamicDataService.getById("org_employee", "emp-1")).thenReturn(
                Map.of("org_emp_dept_id", "d1", "org_emp_position_id", "p1", "org_emp_member_id", "m1"));
        when(dynamicDataService.getById("org_department", "d2")).thenReturn(Map.of());
        TransferRequest request = new TransferRequest();
        request.setNewDeptPid("d2");

        service.transfer("emp-1", request);

        Map<String, Object> expected = new HashMap<>();
        expected.put("org_emp_dept_id", "d2");
        expected.put("org_emp_position_id", null);
        verify(dynamicDataService).update("org_employee", "emp-1", expected);
    }

    @Test
    void unassignPreservesMembershipAndRejectsDigitalEmployee() {
        when(dynamicDataService.getById("org_employee", "emp-1")).thenReturn(
                Map.of("org_emp_dept_id", "d1", "org_emp_member_id", "m1"));
        when(dynamicDataService.getById("org_employee", "agent-1")).thenReturn(Map.of("org_emp_type", "ai"));

        service.unassignDepartment("emp-1");
        assertThrows(BusinessException.class, () -> service.unassignDepartment("agent-1"));

        Map<String, Object> expected = new HashMap<>();
        expected.put("org_emp_dept_id", null);
        expected.put("org_emp_position_id", null);
        verify(dynamicDataService).update("org_employee", "emp-1", expected);
        verify(dynamicDataService, never()).update(eq("org_employee"), eq("agent-1"), anyMap());
    }

    @Test
    @DisplayName("createWithUser handles String id and Number id and rejects unparseable")
    void createWithUserIdExtraction() {
        // String id
        User user = new User();
        user.setId(1L);
        user.setPid("u");
        when(userService.signUp(anyString(), anyString(), anyString())).thenReturn(user);
        TenantMember m = new TenantMember();
        m.setId(2L);
        m.setPid("mp");
        when(tenantMemberService.addMember(any(), any(), any())).thenReturn(m);

        Map<String, Object> stringIdRecord = new HashMap<>();
        stringIdRecord.put("id", "777");
        stringIdRecord.put("pid", "e1");
        when(dynamicDataService.create(eq("org_employee"), anyMap())).thenReturn(stringIdRecord);

        service.createWithUser(createRequest());
        assertEquals(777L, m.getEmployeeId());

        // Unparseable id
        Map<String, Object> bad = new HashMap<>();
        bad.put("id", new Object());
        bad.put("pid", "e1");
        when(dynamicDataService.create(eq("org_employee"), anyMap())).thenReturn(bad);
        assertThrows(BusinessException.class, () -> service.createWithUser(createRequest()));
    }
}
