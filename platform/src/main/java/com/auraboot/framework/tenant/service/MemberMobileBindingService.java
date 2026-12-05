package com.auraboot.framework.tenant.service;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.auth.service.VerificationCodeService;
import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.common.constant.StatusConstants;
import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.tenant.dao.entity.TenantMember;
import com.auraboot.framework.tenant.dao.mapper.TenantMemberMapper;
import com.auraboot.framework.user.dao.entity.User;
import com.auraboot.framework.user.mapper.UserMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.regex.Pattern;

@Slf4j
@Service
@RequiredArgsConstructor
public class MemberMobileBindingService {
    private static final Pattern MOBILE = Pattern.compile("^\\+?[0-9]{10,15}$");
    private static final String PURPOSE = VerificationCodeService.ACCOUNT_MOBILE_PURPOSE;

    private final TenantMemberMapper members;
    private final UserMapper users;
    private final VerificationCodeService codes;

    public void send(String memberPid, Long actorId, String submittedMobile, String remoteAddress) {
        String mobile = normalize(submittedMobile);
        Subject subject = subject(memberPid, false);
        assertAvailable(subject.user(), mobile);
        codes.sendScopedCode(mobile, PURPOSE, remoteAddress, consumerKey(subject, actorId));
    }

    @Transactional
    public void confirm(String memberPid, Long actorId, String submittedMobile, String code) {
        String mobile = normalize(submittedMobile);
        Subject subject = subject(memberPid, true);
        assertAvailable(subject.user(), mobile);
        if (!codes.verifyScopedCode(mobile, code, PURPOSE, consumerKey(subject, actorId))) {
            throw new BusinessException(ResponseCode.CommonValidationFailed, "Invalid or expired verification code");
        }
        try {
            if (users.bindVerifiedMobile(subject.user().getId(), mobile) != 1) {
                throw new BusinessException(ResponseCode.NOT_FOUND, "Account no longer exists");
            }
        } catch (DuplicateKeyException e) {
            throw new BusinessException(ResponseCode.IdentifierAlreadyBeenTaken,
                    "This mobile number is linked to another account");
        }
        log.info("Account mobile credential changed: tenantId={}, memberPid={}, actorId={}",
                subject.tenantId(), memberPid, actorId);
    }

    private Subject subject(String memberPid, boolean lockUser) {
        Long tenantId = MetaContext.getCurrentTenantId();
        TenantMember member = tenantId == null ? null : members.findByTenantIdAndPid(tenantId, memberPid);
        if (member == null || !StatusConstants.ACTIVE.equalsIgnoreCase(member.getStatus())) {
            throw new BusinessException(ResponseCode.NOT_FOUND, "Active tenant member not found");
        }
        User user = lockUser ? users.lockForCredentialChange(member.getUserId()) : users.selectById(member.getUserId());
        if (user == null || !user.isEnabled()
                || (user.getUserType() != null && !"human".equalsIgnoreCase(user.getUserType()))) {
            throw new BusinessException(ResponseCode.FORBIDDEN, "This account cannot be managed here");
        }
        if (members.hasMembershipInOtherTenant(user.getId(), tenantId)) {
            throw new BusinessException(ResponseCode.FORBIDDEN,
                    "A shared account must change its mobile number through account security");
        }
        return new Subject(tenantId, user);
    }

    private void assertAvailable(User user, String mobile) {
        if (mobile.equals(user.getMobile())) {
            throw new BusinessException(ResponseCode.BadParam, "Enter a different mobile number");
        }
        if (users.isMobileAssignedToAnotherUser(mobile, user.getId())) {
            throw new BusinessException(ResponseCode.IdentifierAlreadyBeenTaken,
                    "This mobile number is linked to another account");
        }
    }

    private static String normalize(String submittedMobile) {
        String mobile = submittedMobile == null ? "" : submittedMobile.strip();
        if (!MOBILE.matcher(mobile).matches()) {
            throw new BusinessException(ResponseCode.BadParam, "Enter a valid mobile number");
        }
        return mobile;
    }

    private static String consumerKey(Subject subject, Long actorId) {
        String input = subject.tenantId() + ":" + actorId + ":" + subject.user().getId()
                + ":" + subject.user().getMobile();
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(input.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 is unavailable", e);
        }
    }

    private record Subject(Long tenantId, User user) {}
}
