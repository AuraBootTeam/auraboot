import { useState, useEffect } from 'react';
import { fetchResult } from '~/shared/services/http-client';
import { ResultHelper } from '~/utils/type';
import { hasDetailApiDataSource, shouldSkipDetailModelFieldMeta } from './detailRecordRequests';
import type { useDetailPageState } from './useDetailPageState';

type UseDetailSharingArgs = Pick<
  ReturnType<typeof useDetailPageState>,
  'schema' | 'recordModelCode' | 'routeRecordPid' | 'token'
>;

export function useDetailSharing({
  schema,
  recordModelCode,
  routeRecordPid,
  token,
}: UseDetailSharingArgs) {
  const [shareDialogOpen, setShareDialogOpen] = useState(false);
  const [canManageRecordShares, setCanManageRecordShares] = useState(false);

  // API-only DTOs do not necessarily have a shareable model. Explicit opt-in wins.
  const shareEnabled = schema != null && (schema.extension?.showShare ??
    !(hasDetailApiDataSource(schema) && shouldSkipDetailModelFieldMeta(schema)));

  useEffect(() => {
    if (!shareEnabled || !recordModelCode || !routeRecordPid) {
      setCanManageRecordShares(false);
      return;
    }
    let cancelled = false;
    const params = new URLSearchParams({
      resourceCode: recordModelCode,
      recordPid: routeRecordPid,
    });
    fetchResult<{ canManage?: boolean }>(
      `/api/record-share/manage-capability?${params.toString()}`,
      { method: 'get', token: token || undefined },
    )
      .then((result) => {
        if (!cancelled) {
          setCanManageRecordShares(
            ResultHelper.isSuccess(result) && result.data?.canManage === true,
          );
        }
      })
      .catch(() => {
        if (!cancelled) setCanManageRecordShares(false);
      });
    return () => {
      cancelled = true;
    };
  }, [recordModelCode, routeRecordPid, shareEnabled, token]);
  return { shareDialogOpen, setShareDialogOpen, canManageRecordShares };
}
