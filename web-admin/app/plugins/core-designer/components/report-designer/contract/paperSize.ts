import type { Page } from './report';

export function paperSize(page: Page) {
  const paper = page.paper;
  const [x, y] =
    paper.kind === 'custom'
      ? [paper.widthMm, paper.heightMm]
      : {
          A3: [297, 420],
          A4: [210, 297],
          A5: [148, 210],
          letter: [215.9, 279.4],
          legal: [215.9, 355.6],
        }[paper.size];
  const a = Math.min(x, y),
    b = Math.max(x, y);
  return page.orientation === 'portrait' ? [a, b] : [b, a];
}
