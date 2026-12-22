import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Plot, type PaperPlot } from './Plot';
vi.mock('../grid/GridSetup', () => ({ useLabel: () => (_zh: string, en: string) => en }));
const labels = Array.from({ length: 11 }, (_, i) => 'Sector ' + i);
const paper: PaperPlot = {
  shape: 'donut',
  legend: true,
  total: '9007199254740993',
  slices: labels.map((label) => ({ label, share: '9.1%', color: '#c00033' })),
  series: [{ label: 'Revenue', color: '#335577', mark: 'bar', values: labels.map(() => '1') }],
};
describe('sealed paper plot', () => {
  it('keeps the exact server total, colors and every legend item', () => {
    const html = renderToStaticMarkup(<Plot {...paper} labels={labels} paper={paper} />);
    expect(html).toContain('9007199254740993');
    expect(html).toContain('data-sector="10"');
    expect(html).toContain('fill="#c00033"');
    expect(html.match(/9\.1%/g)).toHaveLength(labels.length);
  });
  it('hides the legend without removing interactive sectors', () => {
    const html = renderToStaticMarkup(
      <Plot {...paper} legend={false} labels={labels} paper={paper} />,
    );
    expect(html).not.toContain('data-sector=');
    expect(html.match(/role="button"/g)).toHaveLength(labels.length);
  });
});
