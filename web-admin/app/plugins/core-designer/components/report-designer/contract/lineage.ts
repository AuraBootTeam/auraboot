import type { components } from '~/generated/internal-api/schema';
import { Coordinates } from './grid/coordinates';
import { formulaText } from './grid/language';
import { tabs } from './grid/workbook';
import { formulaText as metricText } from './modeling';
import type { ReportDocument, CellGridReport } from './report';

export type Graph = components['schemas']['LineageGraph'];
export type Node = components['schemas']['LineageNode'];

export function edges(nodes: Node[]) {
  const outputs = nodes.map((): number[] => []);
  nodes.forEach((node, i) => node.inputs?.forEach((j) => outputs[j]?.push(i)));
  return { outputs, inputs: nodes.map((node) => node.inputs ?? []) };
}

// Breadth-first distances preserve immediate causes first, even for diamond-shaped plans.
export function reachable(adj: number[][], start: number) {
  const distances = new Map([[start, 0]]);
  for (const [index, distance] of distances)
    for (const next of adj[index] ?? [])
      if (!distances.has(next) && adj[next]) distances.set(next, distance + 1);
  distances.delete(start);
  return Array.from(distances);
}

export function expression(doc: ReportDocument | undefined, node: Node) {
  if (!doc || !node.target) return;
  if (node.kind === 'MEASURE') {
    const m = doc.measures.find((m) => m.id === node.target);
    if (m?.kind === 'derived') return '=' + metricText(m.expr, doc);
  }
  if (node.kind === 'CELL' && doc.layout.kind === 'cellGrid') {
    for (const { layout } of tabs(doc as CellGridReport)) {
      const content = layout.cells.find((c) => c.id === node.target)?.content;
      if (content?.kind === 'formula')
        return formulaText(
          content.expr,
          new Coordinates({
            ...layout,
            tabs: tabs(doc as CellGridReport).filter(
              (t) => t.layout.sheet?.position !== layout.sheet?.position,
            ),
          }),
        );
    }
  }
}
