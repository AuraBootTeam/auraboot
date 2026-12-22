import { ReportDesigner } from '../ReportDesigner';

/** A reader opens one published report PID. No page-schema or draft lookup. */
export function ReportPageContent({ pageKey }: { pageKey: string }) {
  return <ReportDesigner reportId={pageKey} read />;
}
