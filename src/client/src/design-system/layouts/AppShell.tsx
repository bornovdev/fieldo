import React, { useEffect, useRef, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import {
  BarChart3,
  Bell,
  Building2,
  CalendarDays,
  ClipboardCheck,
  Contact,
  FileSpreadsheet,
  Home,
  LogOut,
  Menu,
  MessageSquareText,
  ReceiptIndianRupee,
  Ruler,
  Settings,
  ShieldCheck,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import { useAuth } from '@/app/auth-context';
import { FieldoLogo } from '@/design-system/components/FieldoLogo';
import { StatusChip } from '@/design-system/components/StatusChip';

interface NavItem {
  to: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  visible: boolean;
  badge?: string;
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const { user, activeTenant, hasPermission, isPlatformAdmin, logout } = useAuth();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 1024px)').matches : true,
  );
  const openMenuBtnRef = useRef<HTMLButtonElement | null>(null);
  const closeMenuBtnRef = useRef<HTMLButtonElement | null>(null);
  const drawerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const navigate = useNavigate();

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const onChange = () => setIsDesktop(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (mobileMenuOpen && !isDesktop) {
      closeMenuBtnRef.current?.focus();
    } else if (wasOpenRef.current && !mobileMenuOpen && !isDesktop) {
      openMenuBtnRef.current?.focus();
    }
    wasOpenRef.current = mobileMenuOpen;
  }, [mobileMenuOpen, isDesktop]);

  useEffect(() => {
    if (!mobileMenuOpen || isDesktop) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileMenuOpen(false);
        return;
      }
      if (e.key === 'Tab' && drawerRef.current) {
        const focusables = drawerRef.current.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        );
        if (focusables.length === 0) return;
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [mobileMenuOpen, isDesktop]);

  const navItems: NavItem[] = [
    { to: '/dashboard', label: 'Home', icon: Home, visible: true },
    {
      to: '/enquiries',
      label: 'Enquiries',
      icon: MessageSquareText,
      visible: hasPermission('enquiries.read_all'),
    },
    {
      to: '/customers',
      label: 'Customers',
      icon: Contact,
      visible: hasPermission('customers.read_all'),
    },
    {
      to: '/appointments',
      label: 'Appointments',
      icon: CalendarDays,
      visible: hasPermission('appointments.read_all') || hasPermission('appointments.read_assigned'),
    },
    {
      to: '/inspections',
      label: 'Inspections',
      icon: Ruler,
      visible: hasPermission('inspections.read_all') || hasPermission('inspections.capture_assigned'),
    },
    {
      to: '/jobs',
      label: 'Jobs',
      icon: ClipboardCheck,
      visible: hasPermission('jobs.read_all') || hasPermission('jobs.execute_assigned'),
    },
    {
      to: '/quotations',
      label: 'Quotations',
      icon: FileSpreadsheet,
      visible: hasPermission('quotations.read_all') || hasPermission('quotations.read_assigned'),
    },
    {
      to: '/finance',
      label: 'Invoices & Payments',
      icon: ReceiptIndianRupee,
      visible: hasPermission('invoices.read_all'),
    },
    {
      to: '/catalogue',
      label: 'Services',
      icon: Wrench,
      visible: hasPermission('catalogue.read') && !isPlatformAdmin,
    },
    {
      to: '/reports',
      label: 'Reports',
      icon: BarChart3,
      visible: hasPermission('reports.read'),
    },
    {
      to: '/staff',
      label: 'Staff',
      icon: Users,
      visible: hasPermission('staff.read'),
    },
    {
      to: '/settings',
      label: 'Settings',
      icon: Settings,
      visible: hasPermission('tenant.settings.read'),
    },
    {
      to: '/platform',
      label: 'Platform Console',
      icon: ShieldCheck,
      visible: isPlatformAdmin,
    },
  ].filter((i) => i.visible);

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  return (
    <div className="min-h-screen bg-[#F7F8FA] text-[#111827]">
      {/* Mobile drawer backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/25 backdrop-blur-xs lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        ref={drawerRef}
        role={!isDesktop && mobileMenuOpen ? 'dialog' : undefined}
        aria-modal={!isDesktop && mobileMenuOpen ? true : undefined}
        aria-label={!isDesktop && mobileMenuOpen ? 'Navigation menu' : undefined}
        aria-hidden={!isDesktop && !mobileMenuOpen}
        inert={!isDesktop && !mobileMenuOpen}
        className={`fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r border-[#EEF0F4] bg-white transition-transform duration-200 lg:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex h-16 items-center justify-between border-b border-[#EEF0F4] px-5">
          <FieldoLogo />
          <button
            ref={closeMenuBtnRef}
            type="button"
            aria-label="Close navigation"
            onClick={() => setMobileMenuOpen(false)}
            className="rounded-xl p-1.5 text-[#6B7280] hover:bg-[#F7F8FA] lg:hidden"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Active Tenant / Platform Context Pill */}
        <div className="px-4 pt-4">
          <div className="rounded-2xl border border-[#E6D3C1] bg-[#FAF4EE] p-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#6D4123]">
              <Building2 className="h-3.5 w-3.5" />
              <span>{activeTenant ? activeTenant.name : 'Fieldo Platform'}</span>
            </div>
            <div className="mt-1 flex items-center justify-between">
              <span className="text-[11px] font-medium text-[#6B7280]">
                {activeTenant ? activeTenant.roleName : user?.platformRole ?? 'Operator'}
              </span>
              <StatusChip
                label={activeTenant ? activeTenant.currency : 'ADMIN'}
                tone="orange"
              />
            </div>
          </div>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
          {navItems.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              onClick={() => setMobileMenuOpen(false)}
              className={({ isActive }) =>
                `flex items-center justify-between rounded-xl px-3.5 py-2.5 text-sm font-medium transition ${
                  isActive
                    ? 'bg-[#F5EBE1] font-semibold text-[#6D4123]'
                    : 'text-[#4B5563] hover:bg-[#F7F8FA] hover:text-[#111827]'
                }`
              }
            >
              <span className="flex items-center gap-3">
                <item.icon className="h-4 w-4" />
                <span>{item.label}</span>
              </span>
              {item.badge && (
                <span className="rounded-full bg-[#F1F5F9] px-2 py-0.5 text-[10px] font-medium text-[#64748B]">
                  {item.badge}
                </span>
              )}
            </NavLink>
          ))}
        </nav>

        <div className="border-t border-[#EEF0F4] p-4">
          <div className="mb-3 flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-[#F5EBE1] text-sm font-bold text-[#83502D]">
              {user?.fullName?.slice(0, 1).toUpperCase() ?? 'S'}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold text-[#111827]">{user?.fullName}</div>
              <div className="truncate text-xs text-[#6B7280]">{user?.email}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-[#EEF0F4] bg-[#F7F8FA] px-3 py-2 text-xs font-semibold text-[#4B5563] transition hover:border-[#DEC6B1] hover:bg-[#F5EBE1] hover:text-[#6D4123]"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Sign out</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="lg:pl-64" inert={mobileMenuOpen && !isDesktop ? true : undefined}>
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-[#EEF0F4] bg-white/90 px-4 backdrop-blur-md sm:px-8">
          <div className="flex items-center gap-3">
            <button
              ref={openMenuBtnRef}
              type="button"
              aria-label="Open navigation"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-xl p-2 text-[#4B5563] hover:bg-[#F7F8FA] lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="text-sm font-medium text-[#6B7280]">
              {activeTenant ? `${activeTenant.name} • ${activeTenant.timezone}` : 'Platform Administration'}
            </div>
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              title="Notifications"
              className="relative flex h-10 w-10 items-center justify-center rounded-full border border-[#EEF0F4] bg-white text-[#374151] transition hover:border-[#DEC6B1]"
            >
              <Bell className="h-4 w-4" />
              <span className="absolute top-2 right-2.5 h-2 w-2 rounded-full bg-[#83502D]" />
            </button>
          </div>
        </header>

        <main className="mx-auto max-w-6xl px-4 py-6 sm:px-8">{children}</main>
      </div>
    </div>
  );
}
