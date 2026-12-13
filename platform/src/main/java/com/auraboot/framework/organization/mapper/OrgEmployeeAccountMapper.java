package com.auraboot.framework.organization.mapper;

import org.apache.ibatis.annotations.Arg;
import org.apache.ibatis.annotations.ConstructorArgs;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

@Mapper
public interface OrgEmployeeAccountMapper {
    @Select("""
            SELECT id, org_emp_user_id, org_emp_member_id, org_emp_type
            FROM mt_org_employee
            WHERE pid = #{employeePid} AND deleted_flag = FALSE
            """)
    @ConstructorArgs({
            @Arg(column = "id", javaType = Long.class),
            @Arg(column = "org_emp_user_id", javaType = String.class),
            @Arg(column = "org_emp_member_id", javaType = String.class),
            @Arg(column = "org_emp_type", javaType = String.class)
    })
    AccountSelection findAccountSelection(@Param("employeePid") String employeePid);

    @Update("""
            UPDATE mt_org_employee
            SET org_emp_member_id = #{memberPid,jdbcType=VARCHAR}, updated_at = CURRENT_TIMESTAMP
            WHERE id = #{employeeId} AND deleted_flag = FALSE
            """)
    int updateLinkedMember(@Param("employeeId") Long employeeId, @Param("memberPid") String memberPid);

    record AccountSelection(Long id, String userPid, String memberPid, String type) {}
}
