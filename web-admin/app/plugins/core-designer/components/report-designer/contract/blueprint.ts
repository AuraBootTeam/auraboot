import { blank, write } from './grid/commands';
import type { Dataset } from './report';

// All identifiers are generated. User labels never become executable BPMN or SQL.
export function blueprint(code: string, title: string, label: string, metric: string) {
  if (
    !/^rpa_[a-f0-9]{12}$/.test(code) ||
    [title, label, metric].some((v) => !v.trim() || v.length > 50) ||
    label.trim() === metric.trim()
  )
    throw Error('INPUT');
  const dimension = code + '_name',
    amount = code + '_amount',
    processKey = code + '_review',
    report = code + '_report';
  const fields = [
    { code: dimension, displayName: label, dataType: 'string' },
    { code: amount, displayName: metric, dataType: 'decimal' },
  ];
  const model = {
    code,
    displayName: title,
    tableName: code,
    modelType: 'entity',
    sourceType: 'physical',
    capabilities: {
      list: true,
      detail: true,
      create: true,
      update: true,
      delete: true,
      filter: true,
      sort: true,
      paginate: true,
    },
    fields: fields.map((f) => ({
      ...f,
      columnName: f.code,
      required: true,
      editable: true,
      filterable: true,
      sortable: true,
    })),
  };
  const ds: Dataset = {
    id: 'main',
    source: { kind: 'model', modelCode: code },
    fields: [
      { id: dimension, label, type: 'string', nullable: false },
      { id: amount, label: metric, type: 'decimal', nullable: false },
    ],
    grain: [dimension],
    filters: [],
    orderBy: [{ field: dimension, direction: 'asc' }],
  };
  const doc = blank(title, ds);
  doc.measures = [
    {
      id: 'total',
      kind: 'aggregate',
      op: 'sum',
      dataset: 'main',
      field: amount,
      label: metric,
      format: { kind: 'number', scale: 2 },
    },
  ];
  const grid = doc.layout;
  grid.columns = grid.columns.slice(0, 2);
  grid.rows = grid.rows.slice(0, 3);
  grid.columns.forEach((c) => (c.widthMm = 85));
  grid.repeatHeaderRows = 1;
  [label, metric].forEach((text, c) => {
    write(grid, { r: 0, c }, { kind: 'text', text }).style = 'header';
  });
  write(
    grid,
    { r: 1, c: 0 },
    { kind: 'dimension', field: dimension, expand: 'down', order: 'source' },
  );
  write(grid, { r: 1, c: 1 }, { kind: 'measure', measure: 'total' });
  write(grid, { r: 2, c: 1 }, { kind: 'measure', measure: 'total' }).style = 'total';
  const bpmnContent =
    '<?xml version="1.0" encoding="UTF-8"?><definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:smart="http://smartengine.org/schema/process" targetNamespace="http://auraboot.com/bpm" id="def_' +
    code +
    '"><process id="' +
    processKey +
    '" name="Report review" isExecutable="true"><startEvent id="start"/><userTask id="approval" name="Review report draft" smart:assigneeType="starter"/><endEvent id="end"/><sequenceFlow id="submit" sourceRef="start" targetRef="approval"/><sequenceFlow id="confirm" sourceRef="approval" targetRef="end"/></process></definitions>';
  return {
    code,
    model,
    process: { processKey, processName: title + ' · Review', bpmnContent },
    report,
    doc,
  };
}
