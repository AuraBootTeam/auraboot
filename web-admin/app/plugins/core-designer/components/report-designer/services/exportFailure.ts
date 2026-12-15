export class ReportRendererUnavailable extends Error {}

export function exportFailureText(error: unknown) {
  if (error instanceof ReportRendererUnavailable) {
    return {
      zh: 'HTML 导出需要报表渲染器。请先导出 Markdown，或联系管理员启用渲染器。',
      en: 'HTML export requires the report renderer. Export Markdown or ask an administrator to enable it.',
    };
  }
  return {
    zh: '导出未完成。请检查数据源和访问权限后重试。',
    en: 'Export could not be completed. Check the data source and access permissions, then retry.',
  };
}
