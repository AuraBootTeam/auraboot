function point(ref: string) {
  const m = /^([A-Z]{1,3})([1-9]\d*)$/.exec(ref);
  if (!m) throw Error('HEADERS');
  const c = [...m[1]].reduce((n, ch) => 26 * n + ch.charCodeAt(0) - 64, 0) - 1;
  return { c, r: Number(m[2]) - 1 };
}

// Read literal strings only. Keep sparse coordinates and limit merge expansion
// to the same 10 × 256 window as ordinary headers.
export function* headerRows(sheet: Document, shared: string[]) {
  const rows = Array.from({ length: 10 }, () => Array<string>(256).fill(''));
  const skip = new Set<number>();
  for (const cell of sheet.querySelectorAll('sheetData > row > c')) {
    const { r, c } = point(cell.getAttribute('r') ?? '');
    if (r >= 10) continue;
    if (c >= 256 || cell.querySelector('f')) {
      skip.add(r);
      continue;
    }
    const value = cell.querySelector('v')?.textContent ?? '';
    const type = cell.getAttribute('t');
    rows[r][c] =
      (type === 's' && /^\d+$/.test(value)
        ? shared[Number(value)]
        : type === 'inlineStr'
          ? cell.querySelector('is')?.textContent
          : type === 'str'
            ? value
            : ''
      )?.trim() ?? '';
  }
  const covered = new Set<number>();
  for (const merge of sheet.querySelectorAll('mergeCell')) {
    const [start, end] = (merge.getAttribute('ref') ?? '').split(':');
    const a = point(start),
      b = point(end);
    if (a.r >= 10) continue;
    if (b.r >= 10 || b.c >= 256 || a.r > b.r || a.c > b.c) throw Error('HEADERS');
    for (let r = a.r; r <= b.r; r++)
      for (let c = a.c; c <= b.c; c++) {
        const id = r * 256 + c;
        if (covered.has(id)) throw Error('HEADERS');
        covered.add(id);
        rows[r][c] = rows[a.r][a.c];
      }
  }
  for (let end = 0; end < 10; end++) {
    for (let n = Math.min(3, end + 1); n > 0; n--) {
      const part = rows.slice(end + 1 - n, end + 1);
      if (part.some((_, i) => skip.has(end + 1 - n + i))) continue;
      yield rows[end].map((name, c) =>
        name ? [...new Set(part.map((row) => row[c]).filter(Boolean))].join('') : '',
      );
    }
  }
}
