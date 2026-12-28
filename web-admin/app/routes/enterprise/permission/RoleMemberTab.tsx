/**
 * RoleMemberTab — Shows members assigned to a role with add/remove capability.
 *
 * Displays a paginated table of role members (name, department, position, assigned date).
 * Provides "Add Member" button to open AddMemberDialog.
 * Each row has a "Remove" action with confirmation.
 */

import { useState, useEffect, useCallback } from 'react';
import { UserPlusIcon, TrashIcon, UsersIcon } from '@heroicons/react/24/outline';
import { useI18n } from '~/contexts/I18nContext';
import { useToastContext } from '~/contexts/ToastContext';
import { LoadingSpinner } from '~/ui/LoadingSpinner';
import ConfirmDialog from '~/ui/ConfirmDialog';
import AddMemberDialog from './AddMemberDialog';
import { permissionService } from '~/shared/services/permissionService';
import type { RoleMemberDTO } from './types';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface RoleMemberTabProps {
  rolePid: string | null;
  readOnly?: boolean;
  onMembershipChange?: () => void;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function RoleMemberTab({
  rolePid,
  readOnly = false,
  onMembershipChange,
}: RoleMemberTabProps) {
  const { t } = useI18n();
  const { showSuccessToast, showErrorToast } = useToastContext();

  // Data state
  const [members, setMembers] = useState<RoleMemberDTO[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [pageNum, setPageNum] = useState(1);
  const pageSize = 20;

  // Dialog state
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<{
    open: boolean;
    member: RoleMemberDTO | null;
  }>({ open: false, member: null });
  const [removing, setRemoving] = useState(false);

  useEffect(() => {
    if (!readOnly) return;
    setShowAddDialog(false);
    setConfirmRemove({ open: false, member: null });
  }, [readOnly]);

  // ---------------------------------------------------------------------------
  // Data fetching
  // ---------------------------------------------------------------------------

  const fetchMembers = useCallback(async () => {
    if (!rolePid) return;
    setLoading(true);
    setLoadError(false);
    try {
      const data = await permissionService.getRoleMembers(rolePid, { pageNum, pageSize });
      if (data.total == null) throw new Error('Role member count is required');
      setMembers(data.records);
      setTotal(data.total);
    } catch {
      setMembers([]);
      setTotal(0);
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [rolePid, pageNum]);

  useEffect(() => {
    setPageNum(1);
    setMembers([]);
    setTotal(0);
  }, [rolePid]);

  useEffect(() => {
    fetchMembers();
  }, [fetchMembers]);

  // ---------------------------------------------------------------------------
  // Remove handler
  // ---------------------------------------------------------------------------

  const handleRemove = async () => {
    if (readOnly || !rolePid || !confirmRemove.member) return;
    setRemoving(true);
    try {
      await permissionService.removeRoleMembers(rolePid, [confirmRemove.member.memberPid]);
      showSuccessToast(
        t('admin.permission.members.removeSuccess', undefined, 'Member removed: {name}').replace(
          '{name}',
          confirmRemove.member.userName ||
            confirmRemove.member.email ||
            t('admin.permission.members.unnamed', undefined, 'Member'),
        ),
      );
      setConfirmRemove({ open: false, member: null });
      fetchMembers();
      onMembershipChange?.();
    } catch (err: any) {
      showErrorToast(err?.message || t('common.error', undefined, 'Failed'));
    } finally {
      setRemoving(false);
    }
  };

  // ---------------------------------------------------------------------------
  // Pagination
  // ---------------------------------------------------------------------------

  const totalPages = Math.ceil(total / pageSize);

  // ---------------------------------------------------------------------------
  // No role selected
  // ---------------------------------------------------------------------------

  if (!rolePid) {
    return (
      <div
        data-testid="role-member-tab-empty"
        className="flex items-center justify-center rounded-lg border border-dashed border-gray-300 py-24 text-sm text-gray-400 dark:border-gray-600"
      >
        {t('admin.permission.members.selectRole', undefined, 'Select a role to view members')}
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // Existing member PIDs for disabling in AddMemberDialog
  // ---------------------------------------------------------------------------

  const existingMemberPids = members.map((m) => m.memberPid);

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  return (
    <div data-testid="role-member-tab">
      <p className="bg-subtle text-text-2 rounded-control mb-4 px-3 py-3 text-xs">
        {t(
          'rbacExperience.membersHelp',
          undefined,
          'Menus merge across effective roles. Business grants, record scopes and fields are evaluated separately. Membership dates do not by themselves grant business access.',
        )}
      </p>
      {/* Toolbar */}
      <div className="mb-4 flex items-center justify-between">
        <span className="text-sm text-gray-500 dark:text-gray-400">
          {total > 0
            ? t('admin.permission.members.totalCount', undefined, '{count} member(s)').replace(
                '{count}',
                String(total),
              )
            : ''}
        </span>
        <button
          data-testid="role-member-add-btn"
          disabled={readOnly}
          onClick={() => setShowAddDialog(true)}
          className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-gray-200 disabled:text-gray-400 dark:disabled:bg-gray-700 dark:disabled:text-gray-500"
        >
          <UserPlusIcon className="h-4 w-4" />
          {t('admin.permission.members.add', undefined, 'Add Members')}
        </button>
      </div>

      {/* Table */}
      {loading ? (
        <div className="flex items-center justify-center py-16">
          <LoadingSpinner />
        </div>
      ) : loadError ? (
        <div
          role="alert"
          data-testid="role-member-load-error"
          className="rounded-lg border border-red-200 p-6 text-sm text-red-700 dark:border-red-800 dark:text-red-300"
        >
          {t(
            'admin.permission.members.loadFailed',
            undefined,
            'Members could not be loaded. Please retry.',
          )}
          <button className="ml-3 underline" onClick={fetchMembers}>
            {t('common.retry', undefined, 'Retry')}
          </button>
        </div>
      ) : members.length === 0 ? (
        <div
          data-testid="role-member-empty"
          className="flex flex-col items-center justify-center rounded-lg border border-dashed border-gray-300 py-16 dark:border-gray-600"
        >
          <UsersIcon className="mb-3 h-10 w-10 text-gray-300" />
          <p className="mb-3 text-sm text-gray-400">
            {t('admin.permission.members.empty', undefined, 'No members in this role')}
          </p>
          <button
            data-testid="role-member-empty-add-btn"
            disabled={readOnly}
            onClick={() => setShowAddDialog(true)}
            className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700"
          >
            <UserPlusIcon className="h-4 w-4" />
            {t('admin.permission.members.add', undefined, 'Add Members')}
          </button>
        </div>
      ) : (
        <>
          <div className="overflow-x-auto rounded-lg border border-gray-200 dark:border-gray-700">
            <table className="w-full min-w-[620px] table-fixed divide-y divide-gray-200 dark:divide-gray-700">
              <colgroup>
                <col className="w-[28%]" />
                <col className="w-[12%]" />
                <col className="w-[12%]" />
                <col className="w-[15%]" />
                <col className="w-[27%]" />
                <col className="w-[6%]" />
              </colgroup>
              <thead className="bg-gray-50 dark:bg-gray-800">
                <tr>
                  <th className="px-4 py-3 text-left text-xs font-medium tracking-wider whitespace-nowrap text-gray-500 uppercase">
                    {t('admin.permission.members.colName', undefined, 'Name')}
                  </th>
                  <th className="px-2 py-3 text-left text-xs font-medium tracking-wider whitespace-nowrap text-gray-500 uppercase">
                    {t('admin.permission.members.colDepartment', undefined, 'Department')}
                  </th>
                  <th className="px-2 py-3 text-left text-xs font-medium tracking-wider whitespace-nowrap text-gray-500 uppercase">
                    {t('admin.permission.members.colPosition', undefined, 'Position')}
                  </th>
                  <th className="px-2 py-3 text-left text-xs font-medium tracking-wider whitespace-nowrap text-gray-500 uppercase">
                    {t('admin.permission.members.colAssignedAt', undefined, 'Assigned')}
                  </th>
                  <th className="px-2 py-3 text-left text-xs font-medium tracking-wider whitespace-nowrap text-gray-500 uppercase">
                    {t('admin.permission.members.colValidity', undefined, 'Validity')}
                  </th>
                  <th className="px-2 py-3 text-right text-xs font-medium text-gray-500">
                    <span className="sr-only">{t('common.actions', undefined, 'Actions')}</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200 bg-white dark:divide-gray-700 dark:bg-gray-900">
                {members.map((member) => (
                  <tr
                    key={member.memberPid}
                    data-testid={`role-member-row-${member.memberPid}`}
                    className="hover:bg-gray-50 dark:hover:bg-gray-800"
                  >
                    <td className="px-4 py-3 text-sm font-medium whitespace-nowrap text-gray-900 dark:text-gray-100">
                      <div>
                        <div>
                          {member.userName ||
                            member.email ||
                            t('admin.permission.members.unnamed', undefined, 'Member')}
                        </div>
                        <div className="text-xs text-gray-400">{member.email}</div>
                      </div>
                    </td>
                    <td className="px-2 py-3 text-sm whitespace-nowrap text-gray-500 dark:text-gray-400">
                      {member.departmentName || '-'}
                    </td>
                    <td className="px-2 py-3 text-sm whitespace-nowrap text-gray-500 dark:text-gray-400">
                      {member.positionName || '-'}
                    </td>
                    <td className="px-2 py-3 text-sm whitespace-nowrap text-gray-500 dark:text-gray-400">
                      {member.assignedAt ? new Date(member.assignedAt).toLocaleDateString() : '-'}
                    </td>
                    <td className="px-2 py-3 text-sm whitespace-nowrap text-gray-500 dark:text-gray-400">
                      <span className="bg-subtle text-text-2 mb-1 block w-fit rounded px-1.5 py-0.5 text-xs">
                        {(() => {
                          const now = new Date();
                          const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
                          return member.expiryDate && member.expiryDate < today
                            ? t('rbacExperience.assignmentExpired', undefined, 'Assignment expired')
                            : member.effectiveDate && member.effectiveDate > today
                              ? t('rbacExperience.assignmentScheduled', undefined, 'Not started')
                              : t(
                                  'rbacExperience.assignmentWithinWindow',
                                  undefined,
                                  'Within assignment period',
                                );
                        })()}
                      </span>
                      {member.effectiveDate || member.expiryDate
                        ? `${member.effectiveDate || t('rbacExperience.immediate', undefined, 'Immediately')} - ${member.expiryDate || t('rbacExperience.indefinite', undefined, 'No expiry')}`
                        : t('admin.permission.members.permanent', undefined, 'Permanent')}
                    </td>
                    <td className="px-2 py-3 text-right whitespace-nowrap">
                      <button
                        data-testid={`role-member-remove-${member.memberPid}`}
                        disabled={readOnly}
                        aria-label={`${t('common.remove', undefined, 'Remove')} ${member.userName || member.email || t('admin.permission.members.unnamed', undefined, 'Member')}`}
                        title={t('common.remove', undefined, 'Remove')}
                        onClick={() => setConfirmRemove({ open: true, member })}
                        className="inline-flex h-8 w-8 items-center justify-center rounded text-red-600 hover:bg-red-50 disabled:cursor-not-allowed disabled:text-gray-400 disabled:hover:bg-transparent dark:text-red-400 dark:hover:bg-red-900/20 dark:disabled:text-gray-500 dark:disabled:hover:bg-transparent"
                      >
                        <TrashIcon className="h-4 w-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="mt-4 flex items-center justify-between">
              <span className="text-xs text-gray-500">
                {t('common.pagination.showing', undefined, 'Page {page} of {total}')
                  .replace('{page}', String(pageNum))
                  .replace('{total}', String(totalPages))}
              </span>
              <div className="flex gap-1">
                <button
                  disabled={pageNum <= 1}
                  onClick={() => setPageNum((p) => p - 1)}
                  className="rounded border border-gray-300 px-3 py-1 text-sm disabled:opacity-50 dark:border-gray-600"
                >
                  {t('common.pagination.prev', undefined, 'Prev')}
                </button>
                <button
                  disabled={pageNum >= totalPages}
                  onClick={() => setPageNum((p) => p + 1)}
                  className="rounded border border-gray-300 px-3 py-1 text-sm disabled:opacity-50 dark:border-gray-600"
                >
                  {t('common.pagination.next', undefined, 'Next')}
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {/* Add Member Dialog */}
      <AddMemberDialog
        open={showAddDialog && !readOnly}
        onClose={() => setShowAddDialog(false)}
        rolePid={rolePid}
        existingMemberPids={existingMemberPids}
        onSuccess={() => {
          setShowAddDialog(false);
          fetchMembers();
          onMembershipChange?.();
        }}
      />

      {/* Remove Confirmation */}
      <ConfirmDialog
        open={confirmRemove.open && !readOnly}
        title={t('admin.permission.members.removeTitle', undefined, 'Remove Member')}
        content={t(
          'rbacExperience.removeMemberConfirmation',
          {
            name:
              confirmRemove.member?.userName ||
              confirmRemove.member?.email ||
              t('admin.permission.members.unnamed', undefined, 'Member'),
          },
          `Remove "${confirmRemove.member?.userName || confirmRemove.member?.email || t('admin.permission.members.unnamed', undefined, 'Member')}" from this role?`,
        )}
        variant="danger"
        onConfirm={handleRemove}
        onCancel={() => setConfirmRemove({ open: false, member: null })}
      />
    </div>
  );
}
