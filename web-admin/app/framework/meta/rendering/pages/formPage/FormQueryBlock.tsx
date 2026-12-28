import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { BlockConfig } from '~/framework/meta/schemas/types';
import {
  hasExecutableHelperDataSource, mapRowsToHelperBlockData, normalizeNamedQueryRequest,
  normalizeQueryRequest, type HelperBlock, type RuntimeHelperBlockData,
} from '~/shared/services/helperBlockData';
import { namedQueryService } from '~/shared/services/namedQueryService';
import { queryBuilderService } from '~/shared/services/queryBuilderService';

async function load(block: HelperBlock) {
  const named = normalizeNamedQueryRequest(block);
  if (named) {
    const result = await namedQueryService.execute(named.code, named.request);
    return mapRowsToHelperBlockData(block, result.records ?? [], 'named-query');
  }
  const query = normalizeQueryRequest(block);
  if (!query) throw new Error('Missing query');
  const result = await queryBuilderService.execute(query);
  if (String(result.code) !== '0') throw new Error('Query failed');
  return mapRowsToHelperBlockData(block, result.data ?? [], 'query-builder');
}

export default function FormQueryBlock({ block, locale, children }: {
  block: BlockConfig;
  locale: string;
  children: (resolved: BlockConfig) => ReactNode;
}) {
  // Form state changes can recreate block objects on each keystroke.
  const signature = JSON.stringify({
    blockType: block.blockType, props: { emptyText: block.props?.emptyText },
    dataSource: typeof block.dataSource === 'object' ? block.dataSource : undefined,
  });
  const source = useMemo(() => JSON.parse(signature) as HelperBlock, [signature]);
  const enabled = hasExecutableHelperDataSource(source);
  const [result, setResult] = useState<{ source: HelperBlock; data?: RuntimeHelperBlockData }>();
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void Promise.resolve().then(() => active ? load(source) : undefined).then(
      data => { if (active) setResult({ source, data }); },
      () => { if (active) setResult({ source }); },
    );
    return () => { active = false; };
  }, [enabled, source]);
  if (!enabled) return children(block);
  const zh = locale.startsWith('zh');
  if (result?.source !== source) return <p role="status">{zh ? '加载中…' : 'Loading…'}</p>;
  if (!result.data) return <p role="alert">{zh ? '数据加载失败，请检查查询配置或权限' : 'Unable to load data. Check query settings or permissions.'}</p>;
  const props = { ...block.props };
  for (const [key, value] of Object.entries(result.data)) {
    if (value !== undefined) props[key] = value;
  }
  return children({ ...block, props });
}
