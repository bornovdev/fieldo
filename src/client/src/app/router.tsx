import React from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from '@/app/auth-context';
import { AppShell } from '@/design-system/layouts/AppShell';
import { LoginPage } from '@/features/auth/LoginPage';
import { DashboardPage } from '@/features/dashboard/DashboardPage';
import { CustomersPage } from '@/features/customers/CustomersPage';
import { CataloguePage } from '@/features/catalogue/CataloguePage';
import { EnquiriesPage } from '@/features/enquiries/EnquiriesPage';
import { AppointmentsPage } from '@/features/appointments/AppointmentsPage';
import { InspectionsPage } from '@/features/inspections/InspectionsPage';
import { QuotationsPage } from '@/features/quotations/QuotationsPage';
import { PublicQuotePage } from '@/features/public-portal/PublicQuotePage';
import { PublicFeedbackPage } from '@/features/public-portal/PublicFeedbackPage';
import { JobsPage } from '@/features/jobs/JobsPage';
import { FinancePage } from '@/features/finance/FinancePage';
import { ReportsPage } from '@/features/reports/ReportsPage';
import { PlatformAdminPage } from '@/features/platform-admin/PlatformAdminPage';
import { SettingsPage } from '@/features/settings/SettingsPage';
import { StaffPage } from '@/features/staff/StaffPage';

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, loading, sessionError, retrySessionCheck } = useAuth();
  const location = useLocation();
  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F7F8FA] text-sm font-medium text-[#6B7280]">
        Loading Fieldo workspace...
      </div>
    );
  }
  if (!user && sessionError) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#F7F8FA] px-4 text-center">
        <p className="text-sm font-medium text-[#DC2626]">{sessionError}</p>
        <button
          type="button"
          onClick={() => void retrySessionCheck()}
          className="rounded-xl bg-[#83502D] px-4 py-2 text-xs font-semibold text-white hover:bg-[#6D4123]"
        >
          Retry connection
        </button>
      </div>
    );
  }
  if (!user) {
    const requested = `${location.pathname}${location.search}${location.hash}`;
    return <Navigate to="/login" state={{ from: requested }} replace />;
  }
  return <AppShell>{children}</AppShell>;
}

export function AppRouter() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/q/:token" element={<PublicQuotePage />} />
        <Route path="/f/:token" element={<PublicFeedbackPage />} />
        <Route
          path="/dashboard"
          element={
            <ProtectedRoute>
              <DashboardPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/staff"
          element={
            <ProtectedRoute>
              <StaffPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/settings"
          element={
            <ProtectedRoute>
              <SettingsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/platform"
          element={
            <ProtectedRoute>
              <PlatformAdminPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/enquiries"
          element={
            <ProtectedRoute>
              <EnquiriesPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/customers"
          element={
            <ProtectedRoute>
              <CustomersPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/catalogue"
          element={
            <ProtectedRoute>
              <CataloguePage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/appointments"
          element={
            <ProtectedRoute>
              <AppointmentsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/inspections"
          element={
            <ProtectedRoute>
              <InspectionsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/quotations"
          element={
            <ProtectedRoute>
              <QuotationsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/jobs"
          element={
            <ProtectedRoute>
              <JobsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/finance"
          element={
            <ProtectedRoute>
              <FinancePage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/reports"
          element={
            <ProtectedRoute>
              <ReportsPage />
            </ProtectedRoute>
          }
        />
        <Route path="*" element={<Navigate to="/dashboard" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
