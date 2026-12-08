import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { apiRequest, apiRequestWithMeta } from '@/api/client';
import { useAuth } from '@/app/auth-context';

type ReportType = 'enquiries' | 'appointments' | 'quotations' | 'jobs' | 'finance' | 'workload';

const REPORT_TYPES: Array<{ id: ReportType; label: string }> = [
  { id: 'enquiries', label: 'Enquiries' },
  { id: 'appointments', label: 'Appointments' },
  { id: 'quotations', label: 'Quotations' },
  { id: 'jobs', label: 'Jobs' },
  { id: 'finance', label: 'Finance & Collections' },
  { id: 'workload', label: 'Staff Workload' },
];

export function ReportsPage() {
  const { activeTenant } = useAuth();
  const [reportType, setReportType] = useState<ReportType>('finance');
  const [downloadErrors, setDownloadErrors] = useState<Partial<Record<ReportType, string>>>({});
  const downloadError = downloadErrors[reportType] ?? null;

  const reportQuery = useQuery({
    queryKey: ['report', activeTenant?.id, reportType],
    queryFn: () =>
      apiRequestWithMeta<
        { reportType: ReportType; rows: Array<Record<string, unknown>> },
        { requestId?: string; truncated?: boolean; limit?: number; notice?: string }
      >(`/reports/${reportType}`),
  });

  const downloadGenRef = useRef<Partial<Record<ReportType, number>>>({});

  const downloadCsv = async () => {
    const targetType = reportType;
    const attemptGen = (downloadGenRef.current[targetType] ?? 0) + 1;
    downloadGenRef.current[targetType] = attemptGen;
    setDownloadErrors((prev) => ({ ...prev, [targetType]: undefined }));
    try {
      const text = await apiRequest<string>(`/reports/${targetType}?format=csv`, {
        responseType: 'text',
      });
      if (downloadGenRef.current[targetType] !== attemptGen) return;
      const blob = new Blob([text], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `fieldo-${targetType}-report.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      if (downloadGenRef.current[targetType] !== attemptGen) return;
      setDownloadErrors((prev) => ({
        ...prev,
        [targetType]: err instanceof Error ? err.message : 'Unable to download CSV report.',
      }));
    }
  };

  const rows = reportQuery.data?.data.rows ?? [];
  const truncNotice = reportQuery.data?.meta?.truncated
    ? (reportQuery.data.meta.notice ??
      `Showing the latest ${reportQuery.data.meta.limit ?? 200} records. Export CSV for the complete report.`)
    : null;
  const columns = rows.length > 0 ? Object.keys(rows[0]!) : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#111827]">
            Operational &amp; Finance Reports
          </h1>
          <p className="text-sm text-[#6B7280]">
            Role-checked MVP summary reports with one-click CSV export.
          </p>
        </div>
        <button
          type="button"
          onClick={downloadCsv}
          className="inline-flex items-center gap-2 rounded-xl bg-[#83502D] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#6D4123]"
        >
          <Download className="h-4 w-4" />
          <span>Export CSV</span>
        </button>
      </div>

      <div className="flex flex-wrap gap-2 border-b border-[#EEF0F4] pb-3">
        {REPORT_TYPES.map((rt) => (
          <button
            key={rt.id}
            type="button"
            onClick={() => setReportType(rt.id)}
            className={`rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
              reportType === rt.id
                ? 'bg-[#83502D] text-white'
                : 'border border-[#EEF0F4] bg-white text-[#4B5563] hover:border-[#DEC6B1]'
            }`}
          >
            {rt.label}
          </button>
        ))}
      </div>

      {truncNotice && (
        <div className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-4 py-3 text-sm font-medium text-[#B45309]">
          {truncNotice}
        </div>
      )}
      {downloadError && (
        <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-sm font-medium text-[#DC2626]">
          {downloadError}
        </div>
      )}

      <div className="snap-card overflow-hidden">
        {reportQuery.isPending ? (
          <div className="p-8 text-center text-sm text-[#6B7280]">Loading report...</div>
        ) : reportQuery.isError ? (
          <div className="flex flex-col items-center gap-3 p-8 text-center">
            <p className="text-sm font-medium text-[#DC2626]">Failed to load report.</p>
            <button
              type="button"
              onClick={() => void reportQuery.refetch()}
              className="rounded-xl bg-[#83502D] px-4 py-2 text-xs font-semibold text-white hover:bg-[#6D4123]"
            >
              Retry
            </button>
          </div>
        ) : rows.length === 0 ? (
          <div className="p-8 text-center text-sm text-[#6B7280]">
            No records available for this report yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[#EEF0F4] bg-[#F9FAFB] text-xs font-semibold uppercase text-[#6B7280]">
                <tr>
                  {columns.map((col) => (
                    <th key={col} className="px-5 py-3.5">
                      {col}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF0F4]">
                {rows.map((row, idx) => (
                  <tr key={idx} className="hover:bg-[#FAFAFC]">
                    {columns.map((col) => (
                      <td key={col} className="px-5 py-3.5 text-xs font-medium text-[#111827]">
                        {String(row[col] ?? '')}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
