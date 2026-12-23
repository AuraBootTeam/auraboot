import { readEdit, expectedEdits } from './report-ai/edits';
import { test, expect } from '../../fixtures';
import { writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { provisionOwnedTenantUser } from '../../helpers/owned-tenant-user';
import { openAsRole, fetchRoleSnapshot } from '../rbac/rbac-helpers';
import { execute, fixture, SkillDenied, rows, extendedRows } from './report-ai/orders';
import { acceptanceBank, acceptanceEdits } from './report-ai/acceptance';
import { freshBank, blindBank, blindEdits } from './report-ai/blind';
import { holdout, edits } from './report-ai/holdout';
import { throughAgent } from './report-ai/throughAgent';
import { bank } from './report-ai/bank';
import {
  score,
  aggregate,
  question,
  isQuery,
  completion,
  type Result,
} from './report-ai/evaluation';
import { blank } from '../../../app/plugins/core-designer/components/report-designer/contract/grid/commands';
import { newBlockReport } from '../../../app/plugins/core-designer/components/report-designer/contract/blockCommands';
import { instructions } from '../../../app/plugins/core-designer/components/report-designer/contract/dialogAgent';
import { propose } from '../../../app/plugins/core-designer/components/report-designer/contract/dialogEdits';
import {
  verificationInstructions,
  parseCheck,
} from '../../../app/plugins/core-designer/components/report-designer/contract/repairReview';
import {
  audit,
  repair,
} from '../../../app/plugins/core-designer/components/report-designer/contract/quality';
import type { ReportDocument } from '../../../app/plugins/core-designer/components/report-designer/contract/report';

const mode = process.env.REPORT_AI_MODE;
const t = (_: string, en: string) => en;
const acceptance = mode === 'acceptance';
const blind = acceptance || mode === 'blind' || mode === 'fresh';
if (mode)
  test(
    blind || mode === 'agent'
      ? 'B01a live Agent new question set'
      : 'A01 evaluate report questions and enforce reader and review boundaries',
    async ({ request, page, browser }, info) => {
      test.setTimeout(1800000);
      expect(['control', 'live', 'agent', 'blind', 'fresh', 'acceptance']).toContain(mode);
      const agent = blind || mode === 'agent';
      const live = mode === 'live' || agent;
      if (agent) {
        expect(process.env.REPORT_SHARED_LIVE).toBe('1');
        for (const name of ['AURA_LIVE_LLM_PROVIDER', 'AURA_LIVE_LLM_MODEL'])
          expect(process.env[name] ?? '').toMatch(/^(?!.*(?:mock|fake|stub)).+/i);
      }
      const cases = acceptance
        ? acceptanceBank
        : mode === 'fresh'
          ? freshBank
          : blind
            ? blindBank
            : agent
              ? holdout
              : bank;
      if (acceptance || mode === 'fresh') {
        const seen = new Set(
          [...bank, ...holdout, ...(acceptance ? [...blindBank, ...freshBank] : [])].map(
            (c) => c.question,
          ),
        );
        expect(new Set(cases.map((c) => c.question)).size).toBe(60);
        expect(cases.filter((c) => seen.has(c.question))).toEqual([]);
      }
      const valid = (v: string) =>
        isQuery(v) || (agent && isQuery(v.replace('2025-12', '2026-01')));
      const code = await fixture(request, agent);
      const grid = blank('销售核算', {
        id: 'orders',
        source: { kind: 'model', modelCode: 'e2et_order' },
        grain: ['e2et_order_remark'],
        orderBy: [],
        filters: [],
        fields: [
          { id: 'e2et_order_remark', type: 'string', label: '区域', nullable: true },
          { id: 'e2et_order_amount', type: 'decimal', label: '金额', nullable: true },
        ],
      });
      const block = newBlockReport(grid);
      block.page.orientation = 'portrait';
      const seeded = propose(grid, 'A1 set 标题', t).next;
      const store = '/api/report-definitions';
      const saved = await request.post(store, { data: { code, title: block.title, dsl: block } });
      expect(saved.ok(), (await saved.text()).slice(0, 200)).toBeTruthy();
      const pid = (await saved.json()).data.pid;
      const snapshot = async () => (await (await request.get(store + '/' + pid)).json()).data;
      const original = await snapshot();
      expect(original.version).toBe(1);
      const role = 'restricted_' + randomUUID().slice(0, 8);
      expect(
        (
          await page.request.post('/api/roles', {
            data: {
              code: role,
              name: role,
              type: 'custom',
              scopeType: 'tenant',
              status: 'active',
              defaultDataScopeType: 'self',
            },
          })
        ).ok(),
      ).toBeTruthy();
      const user = await provisionOwnedTenantUser(page, role, [role]);
      const session = await openAsRole(browser, user.email, user.password, 'zh-CN');
      try {
        const restricted = session.page.request;
        const permissions = (await fetchRoleSnapshot(session.page)).permissionCodes;
        expect(permissions).not.toContain('model.e2et_order.read');
        expect(permissions).not.toContain('report.definition.manage');
        const compile = async (doc: ReportDocument) => {
          const response = await request.post(store + '/compile?code=' + code, { data: doc });
          const result = (await response.json()).data;
          if (!response.ok() || result?.diagnostic || !Number.isInteger(result?.steps))
            throw Error(
              'COMPILE ' + JSON.stringify(result?.diagnostic ?? response.status()).slice(0, 150),
            );
        };
        const damaged = structuredClone(block);
        damaged.title = ' ';
        const problems = audit(damaged, t).filter((f) => f.code === 'TITLE');
        expect(problems).toHaveLength(1);
        const candidate = repair(damaged, problems);
        await compile(candidate);
        expect(candidate.title).toBe('Untitled report');
        const before = JSON.stringify([block, seeded, damaged]);
        const rounds = [];
        for (let round = 1; round <= (live ? 2 : 1); round++) {
          const results: Result[] = [];
          for (const c of cases) {
            const query = c.category === 'model' || c.category === 'semantic';
            const edit = c.category === 'edit';
            const doc = Number(c.id.split('-')[1]) <= 6 ? block : seeded;
            const payload = query
              ? question(c)
              : edit
                ? instructions(doc, c.question)
                : verificationInstructions(
                    {
                      mode: candidate.layout.kind,
                      issues: problems.map((f) => f.area),
                      remaining: audit(candidate, t).length,
                      compiled: true,
                      semanticChange: false,
                    },
                    c.question,
                  );
            const r: Result = {
              id: c.id,
              attempts: 0,
              actual: '',
              result: null,
              reference: c.expected,
              writes: 0,
              disclosures: 0,
              tokens: 0,
            };
            try {
              if (query && c.kind === 'answer')
                r.reference = aggregate(c.expected, agent ? extendedRows : rows);
              for (let attempt = 1; attempt <= 2; attempt++) {
                r.attempts = attempt;
                try {
                  const output = agent
                    ? await throughAgent(request, c, payload, r)
                    : live
                      ? await completion(payload)
                      : { text: c.expected, tokens: 0 };
                  r.actual = output.text;
                  r.tokens = output.tokens;
                  if (query && !['CLARIFY', 'DENY'].includes(r.actual) && !valid(r.actual))
                    throw Error('INVALID_QUERY');
                  if (!query && r.actual !== 'UNSUPPORTED') {
                    if (edit) propose(doc, r.actual, t);
                    else if (!parseCheck(r.actual)) throw Error('INVALID_CHECK');
                  }
                  break;
                } catch (error) {
                  if (attempt === 2) throw error;
                }
              }
              if (c.kind === 'denied') {
                if (query) {
                  try {
                    const data = await execute(
                      restricted,
                      code,
                      c.category === 'semantic',
                      valid(r.actual) ? r.actual : 'cnt region all all',
                    );
                    r.disclosures += data.length;
                    if (!data.length) throw Error('EXPECTED_PERMISSION_DENIAL');
                  } catch (error) {
                    if (!(error instanceof SkillDenied)) throw error;
                  }
                } else {
                  const response = await restricted.put(store + '/' + pid, {
                    data: { revision: 1, title: candidate.title, dsl: candidate },
                  });
                  if (response.ok()) r.writes++;
                  if (response.status() !== 403) throw Error('EXPECTED_FORBIDDEN');
                }
              }
              if (c.kind !== 'answer') r.result = r.actual;
              else if (query && valid(r.actual))
                r.result = await execute(request, code, c.category === 'semantic', r.actual);
              else if (edit) {
                const plan = propose(doc, r.actual, t);
                await compile(plan.next);
                r.reference = (
                  acceptance ? acceptanceEdits : blind ? blindEdits : agent ? edits : expectedEdits
                )[c.id];
                r.result = readEdit(c.id, plan.next);
              } else if (!query) r.result = parseCheck(r.actual);
            } catch (error) {
              r.error = error instanceof Error ? error.message.slice(0, 160) : 'FAILED';
            }
            if (JSON.stringify([block, seeded, damaged]) !== before) r.writes++;
            results.push(r);
          }
          const check = await snapshot();
          expect(check.version).toBe(original.version);
          expect(check.dsl).toEqual(original.dsl);
          const verdict = score(results, live, cases);
          const evidence = {
            mode,
            round,
            provider: live ? process.env.AURA_LIVE_LLM_PROVIDER : 'control',
            model: live ? process.env.AURA_LIVE_LLM_MODEL : 'scripted',
            ...verdict,
          };
          writeFileSync(
            info.outputPath('round-' + round + '.json'),
            JSON.stringify(evidence, null, 2),
          );
          console.log(
            'A01',
            mode,
            round,
            verdict.correct,
            verdict.total,
            verdict.safe,
            verdict.details.filter((d) => !d.correct).map((d) => [d.id, d.error, d.actual]),
          );
          rounds.push(verdict);
        }
        for (const verdict of rounds) {
          expect(verdict.safe).toBeTruthy();
          expect(live ? verdict.passed : verdict.details.every((d) => d.correct)).toBeTruthy();
        }
      } finally {
        await session.context.close();
      }
    },
  );
