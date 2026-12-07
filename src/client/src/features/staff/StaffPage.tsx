import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Shield, UserCheck, UserX } from 'lucide-react';
import { apiRequest, ApiError } from '@/api/client';
import { useAuth } from '@/app/auth-context';
import { StatusChip } from '@/design-system/components/StatusChip';

interface StaffRow {
  id: string;
  isActive: boolean;
  user: {
    id: string;
    email: string;
    fullName: string;
    phone: string | null;
    isActive: boolean;
  };
  role: {
    id: string;
    code: 'TENANT_OWNER' | 'OPERATIONS_ADMIN' | 'SUPERVISOR';
    name: string;
  };
}

export function StaffPage() {
  const { user, hasPermission } = useAuth();
  const canManage = hasPermission('staff.manage');
  const qc = useQueryClient();

  const [showAdd, setShowAdd] = useState(false);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [roleCode, setRoleCode] = useState<'OPERATIONS_ADMIN' | 'SUPERVISOR' | 'TENANT_OWNER'>('SUPERVISOR');
  const [formError, setFormError] = useState<string | null>(null);
  const [toggleError, setToggleError] = useState<string | null>(null);

  const staffQuery = useQuery({
    queryKey: ['staff'],
    queryFn: () => apiRequest<StaffRow[]>('/staff'),
  });

  const addMutation = useMutation({
    mutationFn: (payload: {
      fullName: string;
      email: string;
      phone?: string;
      password: string;
      roleCode: string;
    }) => apiRequest<StaffRow>('/staff', { method: 'POST', body: payload }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['staff'] });
      setShowAdd(false);
      setFullName('');
      setEmail('');
      setPhone('');
      setPassword('');
      setFormError(null);
    },
    onError: (err) => {
      setFormError(err instanceof ApiError ? err.message : 'Failed to add staff member');
    },
  });

  const toggleStatusMutation = useMutation({
    mutationFn: ({ staffId, isActive }: { staffId: string; isActive: boolean }) =>
      apiRequest<StaffRow>(`/staff/${staffId}`, { method: 'PATCH', body: { isActive } }),
    onMutate: () => {
      setToggleError(null);
    },
    onSuccess: () => {
      setToggleError(null);
      void qc.invalidateQueries({ queryKey: ['staff'] });
    },
    onError: (err) => {
      setToggleError(err instanceof ApiError ? err.message : 'Unable to update staff status');
    },
  });

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    addMutation.mutate({
      fullName,
      email,
      phone: phone || undefined,
      password,
      roleCode,
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#111827]">Staff &amp; Roles</h1>
          <p className="text-sm text-[#6B7280]">
            Manage owners, operations admins, and field supervisors for this tenant.
          </p>
        </div>
        {canManage && (
          <button
            type="button"
            onClick={() => setShowAdd(true)}
            className="inline-flex items-center gap-2 rounded-xl bg-[#83502D] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#6D4123]"
          >
            <Plus className="h-4 w-4" />
            <span>Add Staff</span>
          </button>
        )}
      </div>

      {toggleError && (
        <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-2.5 text-xs font-semibold text-[#DC2626]">
          {toggleError}
        </div>
      )}

      {showAdd && (
        <form onSubmit={handleCreate} className="snap-card space-y-4 p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-[#111827]">New Staff Member</h2>
            <button
              type="button"
              onClick={() => {
                setShowAdd(false);
                setPassword('');
                setFormError(null);
              }}
              className="text-xs font-semibold text-[#6B7280] hover:text-[#111827]"
            >
              Cancel
            </button>
          </div>

          {formError && (
            <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs font-medium text-[#DC2626]">
              {formError}
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="staff-full-name" className="mb-1 block text-xs font-semibold text-[#4B5563]">
                Full Name
              </label>
              <input
                id="staff-full-name"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="w-full rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm outline-none focus:border-[#83502D]"
              />
            </div>
            <div>
              <label htmlFor="staff-email" className="mb-1 block text-xs font-semibold text-[#4B5563]">
                Email
              </label>
              <input
                id="staff-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm outline-none focus:border-[#83502D]"
              />
            </div>
            <div>
              <label htmlFor="staff-phone" className="mb-1 block text-xs font-semibold text-[#4B5563]">
                Phone (E.164)
              </label>
              <input
                id="staff-phone"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+919876543210"
                className="w-full rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm outline-none focus:border-[#83502D]"
              />
            </div>
            <div>
              <label htmlFor="staff-role" className="mb-1 block text-xs font-semibold text-[#4B5563]">
                Role
              </label>
              <select
                id="staff-role"
                value={roleCode}
                onChange={(e) =>
                  setRoleCode(e.target.value as 'OPERATIONS_ADMIN' | 'SUPERVISOR' | 'TENANT_OWNER')
                }
                className="w-full rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-sm outline-none focus:border-[#83502D]"
              >
                <option value="SUPERVISOR">Site Supervisor</option>
                <option value="OPERATIONS_ADMIN">Operations Admin</option>
                <option value="TENANT_OWNER">Business Owner</option>
              </select>
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="staff-password" className="mb-1 block text-xs font-semibold text-[#4B5563]">
                Temporary Password (min 8 chars)
              </label>
              <input
                id="staff-password"
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm outline-none focus:border-[#83502D]"
              />
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={addMutation.isPending}
              className="rounded-xl bg-[#83502D] px-4 py-2 text-sm font-semibold text-white hover:bg-[#6D4123] disabled:opacity-60"
            >
              {addMutation.isPending ? 'Saving...' : 'Create Staff Account'}
            </button>
          </div>
        </form>
      )}

      <div className="snap-card overflow-hidden">
        {staffQuery.isLoading ? (
          <div className="p-6 text-sm text-[#6B7280]">Loading staff directory...</div>
        ) : staffQuery.isError ? (
          <div className="p-6 text-sm text-[#DC2626]">Failed to load staff list.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[#EEF0F4] bg-[#F9FAFB] text-xs font-semibold uppercase tracking-wide text-[#6B7280]">
                <tr>
                  <th className="px-5 py-3.5">Staff Member</th>
                  <th className="px-5 py-3.5">Role</th>
                  <th className="px-5 py-3.5">Status</th>
                  {canManage && <th className="px-5 py-3.5 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF0F4]">
                {(staffQuery.data ?? []).map((member) => (
                  <tr key={member.id} className="hover:bg-[#FAFAFC]">
                    <td className="px-5 py-4">
                      <div className="font-semibold text-[#111827]">{member.user.fullName}</div>
                      <div className="text-xs text-[#6B7280]">
                        {member.user.email}
                        {member.user.phone ? ` • ${member.user.phone}` : ''}
                      </div>
                    </td>
                    <td className="px-5 py-4">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#374151]">
                        <Shield className="h-3.5 w-3.5 text-[#83502D]" />
                        {member.role.name}
                      </span>
                    </td>
                    <td className="px-5 py-4">
                      <StatusChip
                        label={member.isActive ? 'Active' : 'Inactive'}
                        tone={member.isActive ? 'green' : 'slate'}
                      />
                    </td>
                    {canManage && (
                      <td className="px-5 py-4 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            if (
                              member.isActive &&
                              member.user.id === user?.id &&
                              !window.confirm(
                                'You are about to deactivate your own account and will be signed out. Continue?',
                              )
                            ) {
                              return;
                            }
                            toggleStatusMutation.mutate({
                              staffId: member.id,
                              isActive: !member.isActive,
                            });
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#E5E7EB] px-2.5 py-1 text-xs font-semibold text-[#374151] hover:border-[#DEC6B1] hover:text-[#6D4123]"
                        >
                          {member.isActive ? (
                            <>
                              <UserX className="h-3.5 w-3.5" />
                              <span>Deactivate</span>
                            </>
                          ) : (
                            <>
                              <UserCheck className="h-3.5 w-3.5" />
                              <span>Activate</span>
                            </>
                          )}
                        </button>
                      </td>
                    )}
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
