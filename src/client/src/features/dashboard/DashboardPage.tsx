import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowRight,
  CalendarCheck2,
  CalendarPlus,
  CheckCircle2,
  ChevronRight,
  Clock,
  FilePlus2,
  FileText,
  MapPin,
  Receipt,
  ShieldCheck,
  UserPlus,
  Wallet,
} from 'lucide-react';
import { apiRequest } from '@/api/client';
import { useAuth } from '@/app/auth-context';
import { KpiCard } from '@/design-system/components/KpiCard';
import { StatusChip } from '@/design-system/components/StatusChip';

interface DashboardSummary {
  scope: 'ADMIN' | 'SUPERVISOR' | 'PLATFORM';
  openEnquiries?: number;
  todaysVisits?: number;
  pendingQuotations?: number;
  approvedQuotesAwaitingBooking?: number;
  inProgressJobs?: number;
  pendingInvoiceCount?: number;
  pendingPaymentsTotal?: string;
  todayAssignments?: number;
  completedTasks?: number;
  pendingInspectionDrafts?: number;
  todaySchedule: Array<{
    id: string;
    number: string;
    status: string;
    scheduledStart: string;
    scheduledEnd: string;
    siteLabel: string;
    city: string;
  }>;
}

export function DashboardPage() {
  const { user, activeTenant, isPlatformAdmin } = useAuth();
  const navigate = useNavigate();

  const summaryQuery = useQuery({
    queryKey: ['dashboard-summary', activeTenant?.id],
    queryFn: () => apiRequest<DashboardSummary>('/dashboard/summary'),
    enabled: Boolean(activeTenant),
  });

  if (isPlatformAdmin && !activeTenant) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#111827]">
            Hello, {user?.fullName ?? 'Platform Admin'}
          </h1>
          <p className="mt-1 text-sm text-[#6B7280]">
            Manage tenant onboarding, usage metering, and platform-to-tenant invoicing.
          </p>
        </div>

        <div className="snap-card-warm flex flex-col items-start justify-between gap-4 p-6 sm:flex-row sm:items-center">
          <div className="flex items-center gap-4">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#F3E7DC] text-[#83502D]">
              <ShieldCheck className="h-6 w-6" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-[#111827]">Platform Operator Console</h2>
              <p className="text-sm text-[#6B7280]">
                Track tenant services taken, appointments, customer invoices &amp; issue SaaS invoices.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => navigate('/platform')}
            className="inline-flex items-center gap-2 rounded-xl bg-[#83502D] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#6D4123]"
          >
            <span>Open Platform Console</span>
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </div>
    );
  }

  const isSupervisor = activeTenant?.roleCode === 'SUPERVISOR';
  const summary = summaryQuery.data;

  if (summaryQuery.isLoading && !summary) {
    return (
      <div className="snap-card p-8 text-center text-sm font-medium text-[#6B7280]">
        Loading dashboard summary...
      </div>
    );
  }

  if (summaryQuery.isError && !summary) {
    return (
      <div className="snap-card flex flex-col items-center gap-3 p-8 text-center">
        <p className="text-sm font-medium text-[#DC2626]">
          Failed to load dashboard summary.
        </p>
        <button
          type="button"
          onClick={() => void summaryQuery.refetch()}
          className="rounded-xl bg-[#83502D] px-4 py-2 text-xs font-semibold text-white hover:bg-[#6D4123]"
        >
          Retry
        </button>
      </div>
    );
  }

  const quickActions = isSupervisor
    ? [
        { label: 'Capture Measurements', icon: FilePlus2, to: '/inspections' },
        { label: 'Update Checklist', icon: CheckCircle2, to: '/jobs' },
        { label: 'My Site Visits', icon: CalendarCheck2, to: '/appointments' },
        { label: 'My Services', icon: FileText, to: '/jobs' },
      ]
    : [
        { label: 'Book Visit', icon: CalendarPlus, to: '/appointments' },
        { label: 'Create Quotation', icon: FilePlus2, to: '/quotations' },
        { label: 'Create Invoice', icon: Receipt, to: '/finance' },
        { label: 'Add Customer', icon: UserPlus, to: '/customers' },
      ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#111827]">
            Hello, {user?.fullName ?? 'there'}
          </h1>
          <p className="text-sm text-[#6B7280]">
            {isSupervisor ? 'Ready for today?' : 'Have a great day!'}
          </p>
        </div>
        <StatusChip label={activeTenant?.name ?? 'Tenant'} tone="orange" />
      </div>

      {isSupervisor ? (
        <div className="snap-card-warm grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
          <div className="flex items-center gap-3.5">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-[#83502D] shadow-xs">
              <CalendarCheck2 className="h-5 w-5" />
            </div>
            <div>
              <div className="text-xs font-medium text-[#6B7280]">Today&apos;s Assignments</div>
              <div className="text-xl font-bold text-[#111827]">
                {summary?.todayAssignments ?? 0} Tasks
              </div>
            </div>
          </div>
          <div className="flex items-center gap-3.5">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#E7F8EE] text-[#16A34A]">
              <CheckCircle2 className="h-5 w-5" />
            </div>
            <div>
              <div className="text-xs font-medium text-[#6B7280]">Completed</div>
              <div className="text-xl font-bold text-[#111827]">
                {summary?.completedTasks ?? 0} Tasks
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard
            icon={CalendarCheck2}
            tone="orange"
            value={summary?.todaysVisits ?? 0}
            label="Today's Visits"
            onClick={() => navigate('/appointments')}
          />
          <KpiCard
            icon={CheckCircle2}
            tone="green"
            value={summary?.inProgressJobs ?? 0}
            label="In Progress"
            onClick={() => navigate('/jobs')}
          />
          <KpiCard
            icon={FileText}
            tone="blue"
            value={summary?.pendingQuotations ?? 0}
            label="Pending Quotation"
            onClick={() => navigate('/quotations')}
          />
          <KpiCard
            icon={Wallet}
            tone="purple"
            value={
              summary?.pendingPaymentsTotal === null || summary?.pendingPaymentsTotal === undefined
                ? '—'
                : `${activeTenant?.currency === 'INR' ? '₹' : activeTenant?.currency ? `${activeTenant.currency} ` : ''}${summary.pendingPaymentsTotal}`
            }
            label="Pending Payments"
            onClick={() => navigate('/finance')}
          />
        </div>
      )}

      <div>
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-base font-bold text-[#111827]">Quick Actions</h3>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {quickActions.map((action) => (
            <button
              key={action.label}
              type="button"
              onClick={() => navigate(action.to)}
              className="snap-card flex flex-col items-center justify-center gap-2.5 p-4 text-center transition hover:-translate-y-0.5 hover:border-[#DEC6B1]"
            >
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#F5EBE1] text-[#83502D]">
                <action.icon className="h-5 w-5" />
              </div>
              <span className="text-xs font-semibold text-[#111827]">{action.label}</span>
            </button>
          ))}
        </div>
      </div>

      <div>
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-base font-bold text-[#111827]">Today&apos;s Schedule</h3>
          <button
            type="button"
            onClick={() => navigate('/appointments')}
            className="inline-flex items-center gap-1 text-xs font-semibold text-[#83502D] hover:text-[#6D4123]"
          >
            <span>View All</span>
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
        <div className="space-y-2.5">
          {(summary?.todaySchedule ?? []).map((item) => (
            <Link
              key={item.id}
              to="/appointments"
              className="block snap-card border-l-4 border-l-[#83502D] p-4 transition hover:border-[#DEC6B1]"
            >
              <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[#6B7280]">
                    <Clock className="h-3.5 w-3.5 text-[#83502D]" />
                    <span>
                      {new Date(item.scheduledStart).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                        ...(activeTenant?.timezone ? { timeZone: activeTenant.timezone } : {}),
                      })}{' '}
                      –{' '}
                      {new Date(item.scheduledEnd).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                        ...(activeTenant?.timezone ? { timeZone: activeTenant.timezone } : {}),
                      })}{' '}
                      ({activeTenant?.timezone ?? 'Local'})
                    </span>
                  </div>
                  <div className="text-sm font-bold text-[#111827]">
                    {item.siteLabel} ({item.number})
                  </div>
                  <div className="flex items-center gap-1.5 text-xs text-[#6B7280]">
                    <MapPin className="h-3.5 w-3.5" />
                    <span>{item.city}</span>
                  </div>
                </div>
                <StatusChip label={item.status} tone="orange" />
              </div>
            </Link>
          ))}
          {summaryQuery.isSuccess && (summary?.todaySchedule ?? []).length === 0 && (
            <div className="snap-card p-6 text-center text-sm text-[#6B7280]">
              No upcoming visits on the schedule yet.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
