import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('~/contexts/I18nContext', () => ({ useI18n: () => ({ locale: 'zh-CN' }) }));
vi.mock('~/shared/services/http-client', () => ({ get, post }));
import { parseTerms, VocabularyTab, EvaluationTab } from '../pages/aurabot/KnowledgeQuality';

describe('Knowledge quality', () => {
  it('rejects collisions and accepts explicit overrides', () => {
    expect(parseTerms([{ term: '抽真空', aliases: '负压， Vacuum' }])).toEqual({ 抽真空: ['负压','Vacuum'] });
    expect(parseTerms([{ term: '钻孔', aliases: '' }])).toEqual({ 钻孔: [] });
    expect(parseTerms([{ term: 'AB', aliases: 'ab' }])).toBeNull();
    expect(parseTerms([{ term: '压铸', aliases: '精铸' },{term:'精铸',aliases:''}])).toBeNull();
  });
  it('requires confirmation and preserves the draft after a conflict', async () => {
    get.mockResolvedValueOnce({data:[{revision:8,entries:{固化:['硬化']},publishedAt:new Date().toISOString()}]});
    post.mockRejectedValueOnce(new Error('conflict'));
    render(<VocabularyTab />);
    const aliases = await screen.findByLabelText(/别名 1/);
    fireEvent.change(aliases,{target:{value:'凝固'}});
    fireEvent.click(screen.getByText('发布新版本'));
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('确认发布'));
    expect(await screen.findByRole('alert')).toHaveTextContent('发布失败');
    expect(aliases).toHaveValue('凝固');
    expect(post).toHaveBeenCalledWith('/api/admin/knowledge-terms',{expectedRevision:8,entries:{固化:['凝固']}});
  });
  it('replays a saved suite against the same KB and marks regressions', async () => {
    const input={question:'如何加热',expected:'预热',candidate:''};
    const row={input,passed:true,documents:[],verification:'not_requested',path:'keyword'};
    const old={id:'v1',name:'工艺',time:new Date().toISOString(),passed:1,rows:[row]};
    get.mockResolvedValueOnce({data:[old]});
    post.mockResolvedValueOnce({data:{...old,id:'v2',passed:0,rows:[{...row,passed:false}]}});
    render(<EvaluationTab kbPid="process" />);
    fireEvent.click(await screen.findByText('载入题集'));
    fireEvent.click(screen.getByText('运行评测'));
    await waitFor(()=>expect(screen.getByText(/较上次回退/)).toBeVisible());
    expect(post).toHaveBeenLastCalledWith('/api/ai/knowledge/process/evaluations',{name:'工艺',cases:[input]});
  });
});
