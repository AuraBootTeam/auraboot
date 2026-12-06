import { useEffect, useState } from 'react';
import { useI18n } from '~/contexts/I18nContext';
import { del, get, put } from '~/shared/services/http-client';
import { Button } from '~/ui/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '~/ui/ui/dialog';
import { Input } from '~/ui/ui/input';
import { ResultHelper } from '~/utils/type';

interface PersonnelOption {
  pid: string;
  name: string | null;
  code: string | null;
  department: string | null;
  position: string | null;
}

interface CandidatePage {
  records: PersonnelOption[];
  totalPages: number;
}

export function MemberPersonnelActions({ memberPid, employeePid, employeeName, onUpdate }: {
  memberPid: string;
  employeePid?: string;
  employeeName?: string;
  onUpdate: () => Promise<void>;
}) {
  const { locale } = useI18n();
  const l = (zh: string, en: string) => locale.startsWith('zh') ? zh : en;
  const [open, setOpen] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<CandidatePage>();
  const [selected, setSelected] = useState('');
  const [loading, setLoading] = useState(true);
  const [searchFailed, setSearchFailed] = useState(false);
  const [searchAttempt, setSearchAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const accountUrl = `/api/tenant/members/${encodeURIComponent(memberPid)}`;
  const label = employeePid ? l('解除关联', 'Unlink record') : l('关联人员档案', 'Link personnel record');

  useEffect(() => {
    if (!open || employeePid) return;
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const response = await get<CandidatePage>(`${accountUrl}/personnel-candidates`, { keyword: keyword.trim(), page });
        if (!current) return;
        if (ResultHelper.isSuccess(response) && response.data) setResult(response.data);
        else setSearchFailed(true);
      } catch {
        if (current) setSearchFailed(true);
      } finally {
        if (current) setLoading(false);
      }
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [accountUrl, employeePid, keyword, open, page, searchAttempt]);

  function prepareSearch() {
    setSelected('');
    setResult(undefined);
    setLoading(true);
    setSearchFailed(false);
    setSaveFailed(false);
  }

  function openDialog() {
    prepareSearch();
    setPage(1);
    setKeyword('');
    setOpen(true);
  }

  async function submit() {
    const target = employeePid || selected;
    if (!target || busy) return;
    setBusy(true);
    setSaveFailed(false);
    try {
      const url = `${accountUrl}/personnel/${encodeURIComponent(target)}`;
      const response = employeePid ? await del(url) : await put(url);
      if (!ResultHelper.isSuccess(response)) {
        setSaveFailed(true);
        return;
      }
      setOpen(false);
      await onUpdate();
    } catch {
      setSaveFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button size="sm" variant={employeePid ? 'outline' : 'default'} onClick={openDialog}>{label}</Button>
      <Dialog open={open} onOpenChange={value => { if (!busy) setOpen(value); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{employeePid ? l('确认解除关联', 'Confirm unlinking') : label}</DialogTitle>
            <DialogDescription>{employeePid
              ? l(`解除此账号与「${employeeName || l('人员档案', 'personnel record')}」的关联。账号和人员档案均会保留。`,
                `Unlink this account from “${employeeName || 'personnel record'}”. Both records will be kept.`)
              : l('选择一份尚未关联账号的在职人员档案。', 'Choose an active personnel record without a linked account.')}
            </DialogDescription>
          </DialogHeader>
          {!employeePid && (
            <div className="min-w-0 space-y-3">
              <Input aria-label={l('搜索姓名或工号', 'Search by name or employee code')}
                placeholder={l('搜索姓名或工号', 'Search by name or employee code')} maxLength={100}
                disabled={busy} value={keyword} onChange={event => {
                  prepareSearch();
                  setPage(1);
                  setKeyword(event.target.value);
                }} />
              {loading && <p role="status" className="p-3 text-sm text-text-2">{l('正在查找人员档案…', 'Searching for personnel records…')}</p>}
              {searchFailed && <div role="alert" className="flex items-center justify-between gap-2 text-sm">
                <span>{l('无法加载人员档案。', 'Could not load personnel records.')}</span>
                <Button size="sm" variant="outline" onClick={() => {
                  prepareSearch();
                  setSearchAttempt(attempt => attempt + 1);
                }}>{l('重试', 'Retry')}</Button>
              </div>}
              {result?.records.length === 0 && (
                <p role="status" className="p-3 text-sm text-text-2">{l('没有符合条件的人员档案。', 'No matching personnel records.')}</p>
              )}
              {!!result?.records.length && (
                <fieldset disabled={busy} aria-label={l('人员档案', 'Personnel records')}
                  className="max-h-64 space-y-1 overflow-auto rounded-control border p-1">
                  {result.records.map(option => (
                    <label key={option.pid} className="flex cursor-pointer items-start gap-3 rounded-control p-2 hover:bg-subtle">
                      <input type="radio" name="personnel" className="mt-1" checked={selected === option.pid}
                        onChange={() => { setSelected(option.pid); setSaveFailed(false); }} />
                      <span className="min-w-0 text-sm">
                        <span className="block break-words font-medium">
                          {[option.name, option.code].filter(Boolean).join(' · ')}
                        </span>
                        <span className="block break-words text-xs text-text-2">
                          {[option.department, option.position].filter(Boolean).join(' / ')}
                        </span>
                      </span>
                    </label>
                  ))}
                </fieldset>
              )}
              {result && (page > 1 || result.totalPages > 1) && (
                <div className="flex items-center justify-between text-sm">
                  <Button size="sm" variant="outline" disabled={busy || page === 1}
                    onClick={() => { prepareSearch(); setPage(page - 1); }}>{l('上一页', 'Previous')}</Button>
                  <span>{page} / {result.totalPages}</span>
                  <Button size="sm" variant="outline" disabled={busy || page >= result.totalPages}
                    onClick={() => { prepareSearch(); setPage(page + 1); }}>{l('下一页', 'Next')}</Button>
                </div>
              )}
            </div>
          )}
          {saveFailed && <p role="alert" className="text-sm text-destructive">
            {l('未能保存关联。请刷新账号详情，确认人员档案仍可操作。', 'Could not save. Refresh account details to check whether the personnel record is still available.')}
          </p>}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>{l('取消', 'Cancel')}</Button>
            <Button variant={employeePid ? 'destructive' : 'default'} disabled={busy || (!employeePid && !selected)}
              onClick={submit}>{employeePid ? l('确认解除', 'Confirm unlink') : l('确认关联', 'Confirm link')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
