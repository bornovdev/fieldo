import React, { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, Lock, Mail } from 'lucide-react';
import { useAuth } from '@/app/auth-context';
import { ApiError } from '@/api/client';
import { FieldoLogo } from '@/design-system/components/FieldoLogo';

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const fromState = (location.state as { from?: string } | null)?.from;
  const redirectTarget = fromState && fromState.startsWith('/') ? fromState : '/dashboard';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await login(email, password);
      navigate(redirectTarget, { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Unable to reach Fieldo API. Please verify the server is running.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#F7F8FA] px-4 py-12">
      <div className="w-full max-w-md">
        <div className="mb-8 flex flex-col items-center text-center">
          <FieldoLogo size={42} />
          <p className="mt-2 text-sm text-[#6B7280]">
            Service operations, inspections, quotations & billing portal
          </p>
        </div>

        <div className="snap-card p-6 sm:p-8">
          <h1 className="text-xl font-bold text-[#111827]">Sign in to your workspace</h1>
          <p className="mt-1 text-sm text-[#6B7280]">
            Enter your business or platform administrator credentials.
          </p>

          {error && (
            <div
              role="alert"
              className="mt-4 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-sm font-medium text-[#DC2626]"
            >
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            <div>
              <label
                htmlFor="login-email"
                className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[#4B5563]"
              >
                Email address
              </label>
              <div className="relative">
                <Mail className="pointer-events-none absolute top-3 left-3.5 h-4 w-4 text-[#9CA3AF]" />
                <input
                  id="login-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@company.com"
                  className="w-full rounded-xl border border-[#E5E7EB] bg-[#F9FAFB] py-2.5 pr-3.5 pl-10 text-sm text-[#111827] outline-none transition focus:border-[#83502D] focus:bg-white focus:ring-2 focus:ring-[#F5EBE1]"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="login-password"
                className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[#4B5563]"
              >
                Password
              </label>
              <div className="relative">
                <Lock className="pointer-events-none absolute top-3 left-3.5 h-4 w-4 text-[#9CA3AF]" />
                <input
                  id="login-password"
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full rounded-xl border border-[#E5E7EB] bg-[#F9FAFB] py-2.5 pr-3.5 pl-10 text-sm text-[#111827] outline-none transition focus:border-[#83502D] focus:bg-white focus:ring-2 focus:ring-[#F5EBE1]"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#83502D] px-4 py-3 text-sm font-semibold text-white shadow-xs transition hover:bg-[#6D4123] disabled:opacity-60"
            >
              <span>{submitting ? 'Signing in...' : 'Sign in'}</span>
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>
        </div>

        <p className="mt-6 text-center text-xs text-[#9CA3AF]">
          Fieldo Multi-Tenant Service Platform
        </p>
      </div>
    </div>
  );
}
