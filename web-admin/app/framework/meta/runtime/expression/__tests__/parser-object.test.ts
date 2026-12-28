import { describe, expect, it } from 'vitest';
import { ExpressionParser } from '../parser';
import { createExpressionContext } from '../context';

describe('ExpressionParser object plugin', () => {
  const parser = () => new ExpressionParser(createExpressionContext({ form: { score: 3, name: 'Ada' } }));

  it('evaluates nested object and array values using the expression context', () => {
    expect(parser().evaluate('${({ score: form.score + 2, details: { name: form.name }, values: [form.score] })}'))
      .toEqual({ score: 5, details: { name: 'Ada' }, values: [3] });
  });

  it('retains dangerous property rejection inside object values', () => {
    expect(() => parser().evaluate('${({ value: form.constructor })}')).toThrow(/constructor/);
  });
});

it('evaluates a cached ICU message against the current context and clears it', () => {
  const parser = new ExpressionParser(createExpressionContext({ locale: 'zh-CN' }));
  expect(parser.evaluate('{locale}')).toBe('zh-CN');
  const stats = parser.getCacheStats();
  parser.updateContext({ locale: 'en-US' });
  expect(parser.evaluate('{locale}')).toBe('en-US');
  expect(parser.getCacheStats()).toEqual(stats);
  parser.clearCache();
  expect(parser.getCacheStats().size).toBe(0);
});
