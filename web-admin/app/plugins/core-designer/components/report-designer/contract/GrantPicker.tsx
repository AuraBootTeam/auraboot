import { useEffect, useState } from 'react';
import { request } from '../services/reportDesignerService';
import { buttonClass, inputClass, useLabel } from './grid/GridSetup';
import { departmentChoices, directoryPage, type DirectoryRow } from './panel/directory';

type Choice = DirectoryRow & { hint?: string };
type Options = { rows: Choice[]; more: boolean };
const size = 20;

async function find(kind: string, keyword: string, page: number): Promise<Options> {
  if (kind === 'user') {
    const { searchTenantMembers } = await import('~/shared/services/tenantMemberSearchService');
    const members = await searchTenantMembers({
      status: 'active',
      pageNum: page + 1,
      pageSize: size,
      keyword,
    });
    return {
      rows: members.flatMap(({ user }) => {
        const label = user?.realName || user?.username || user?.email;
        return user?.pid && label
          ? [{ value: user.pid, label, hint: user.email ?? undefined }]
          : [];
      }),
      more: members.length === size,
    };
  }
  if (kind === 'reader') {
    const query = new URLSearchParams({ query: keyword, page: String(page) });
    const rows = await request<Choice[]>('/api/report-analysis/readers?' + query);
    return {
      rows: rows.slice(0, size).map((r) => ({ ...r, hint: r.value })),
      more: rows.length > size,
    };
  }
  if (kind !== 'role') throw Error('Unknown audience');
  const params = new URLSearchParams({
    pageNum: String(page + 1),
    pageSize: String(size),
    keyword,
    status: 'active',
  });
  const roles = await request<{
    records: { code?: string; name: string; status: string }[];
    total: number;
  }>('/api/roles?' + params);
  return {
    rows: roles.records.flatMap((r) =>
      r.status === 'active' &&
      r.code &&
      r.code !== '*' &&
      !r.code.startsWith('@') &&
      !r.code.includes(',')
        ? [{ value: r.code, label: r.name, hint: r.code }]
        : [],
    ),
    more: (page + 1) * size < roles.total,
  };
}

export function GrantPicker({
  kind,
  single = false,
  subject,
  onChange,
}: {
  single?: boolean;
  kind: string;
  subject: string;
  onChange: (next: string, label?: string) => void;
}) {
  const t = useLabel();
  const selected = subject ? subject.split(',') : [];
  const [initial] = useState(() => selected);
  const [names, remember] = useState(new Map<string, string>());
  const [term, search] = useState(''),
    [page, jump] = useState(0),
    [attempt, retry] = useState(0);
  const [departments, tree] = useState<ReturnType<typeof departmentChoices>>();
  const [result, show] = useState<Options & { key: string }>(),
    [error, fail] = useState('');
  const key = JSON.stringify([kind, term, page, attempt]);
  const dept = kind === 'department' || kind === 'department_tree';
  useEffect(() => {
    let live = true;
    async function load() {
      if (dept) {
        const { organizationService } = await import('~/shared/services/organizationService');
        const result = await organizationService.getDepartmentTree();
        if (!result.data) throw Error('Directory unavailable');
        if (live) tree(departmentChoices(result.data));
        return;
      }
      // Resolve saved selections via the same permission-scoped services used for search.
      for (const value of initial) {
        if (!live) return;
        const match = (await find(kind, value, 0)).rows.find((row) => row.value === value);
        if (live && match) remember((old) => new Map(old).set(value, match.label));
      }
    }
    void load().catch(() => {
      if (live && dept) fail('tree');
    });
    return () => {
      live = false;
    };
  }, [attempt, dept, initial, kind]);
  useEffect(() => {
    if (dept) return;
    let live = true;
    const timer = window.setTimeout(() => {
      void find(kind, term.trim(), page)
        .then((data) => {
          if (!live) return;
          fail('');
          show({ ...data, key });
        })
        .catch(() => {
          if (live) fail(key);
        });
    }, 200);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [key, kind, term, page, dept]);
  const current = dept
    ? departments &&
      directoryPage(
        {
          ...departments,
          matches: departments.matches.filter((row) =>
            row.label.toLowerCase().includes(term.trim().toLowerCase()),
          ),
        },
        page,
      )
    : result?.key === key
      ? result
      : undefined;
  function toggle(row: Choice) {
    if (selected.includes(row.value)) {
      onChange(selected.filter((v) => v !== row.value).join(','));
    } else if (selected.length < size) {
      remember((old) => new Map(old).set(row.value, row.label));
      const next = single ? row.value : [...selected, row.value].join(',');
      if (kind === 'reader' && single) onChange(next, row.label);
      else onChange(next);
    }
  }
  const label =
    kind === 'user'
      ? t('搜索成员', 'Find member')
      : dept
        ? t('搜索部门', 'Find department')
        : t('搜索角色', 'Find role');
  return (
    <div data-testid="grant-picker" className="w-full space-y-2 rounded-lg border bg-slate-50 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          className={inputClass + ' min-w-0 flex-1'}
          value={term}
          placeholder={label}
          aria-label={label}
          maxLength={100}
          onChange={(e) => {
            search(e.target.value);
            jump(0);
          }}
        />
        <span>
          {t('已选', 'Selected')} {selected.length} / {single ? 1 : size}
        </span>
        <button
          className={buttonClass}
          type="button"
          disabled={!selected.length}
          onClick={() => onChange('')}
        >
          {t('清空选择', 'Clear selection')}
        </button>
      </div>
      <div data-testid="grant-selected" className="flex flex-wrap gap-2">
        {selected.map((value, i) => {
          const name =
            departments?.names.get(value) ??
            names.get(value) ??
            current?.rows.find((r) => r.value === value)?.label ??
            t('未解析对象 ', 'Unresolved selection ') + (i + 1);
          return (
            <button
              key={value}
              type="button"
              aria-label={t('移除 ', 'Remove ') + name}
              className="max-w-full rounded bg-blue-100 px-2 py-1 break-words text-blue-900"
              onClick={() => toggle({ value, label: name })}
            >
              {name} ×
            </button>
          );
        })}
      </div>
      {error === key || error === 'tree' ? (
        <button
          className={buttonClass}
          type="button"
          onClick={() => {
            fail('');
            retry((n) => n + 1);
          }}
        >
          {t('读取失败，检查目录权限后重试', 'Check directory access and retry')}
        </button>
      ) : !current ? (
        <span>{t('加载中', 'Loading')}</span>
      ) : (
        <>
          <div className="grid max-h-52 gap-1 overflow-auto sm:grid-cols-2">
            {!current.rows.length && <span>{t('无匹配项', 'No matches')}</span>}
            {current.rows.map((row: Choice) => {
              const checked = selected.includes(row.value);
              return (
                <label
                  key={row.value}
                  className="flex items-start gap-2 rounded bg-white p-2 break-words"
                >
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={checked}
                    disabled={!checked && selected.length >= size}
                    onChange={() => toggle(row)}
                  />
                  <span className="min-w-0">
                    {row.label}
                    {row.hint && row.hint !== row.label && (
                      <small className="block text-slate-600">{row.hint}</small>
                    )}
                  </span>
                </label>
              );
            })}
          </div>
          {(page > 0 || current.more) && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                className={buttonClass}
                disabled={!page}
                onClick={() => jump(page - 1)}
              >
                {t('上一页', 'Previous')}
              </button>
              {page + 1}
              <button
                type="button"
                className={buttonClass}
                disabled={!current.more}
                onClick={() => jump(page + 1)}
              >
                {t('下一页', 'Next')}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
