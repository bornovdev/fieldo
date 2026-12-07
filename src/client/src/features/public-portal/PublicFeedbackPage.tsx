import { useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Star } from 'lucide-react';
import { apiRequest, ApiError } from '@/api/client';

interface FeedbackData {
  status: string;
  rating: number | null;
  comments: string | null;
  jobNumber: string;
  businessName: string;
}

export function PublicFeedbackPage() {
  const { token } = useParams<{ token: string }>();
  const qc = useQueryClient();
  const ratingBtnRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [rating, setRating] = useState(5);
  const [comments, setComments] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const fbQuery = useQuery({
    queryKey: ['public-feedback', token],
    queryFn: () => apiRequest<FeedbackData>(`/public/feedback/${token}`, { skipAuthRetry: true }),
    enabled: Boolean(token),
  });

  const submitMut = useMutation({
    mutationFn: () =>
      apiRequest(`/public/feedback/${token}`, {
        method: 'POST',
        skipAuthRetry: true,
        body: { rating, comments: comments || undefined },
      }),
    onSuccess: () => {
      qc.setQueryData<FeedbackData>(['public-feedback', token], (prev) =>
        prev ? { ...prev, status: 'RECEIVED', rating, comments: comments || null } : prev,
      );
      void qc.invalidateQueries({ queryKey: ['public-feedback', token] });
      setErrorMsg(null);
    },
    onError: async (err) => {
      const msg = err instanceof ApiError ? err.message : 'Unable to submit feedback';
      setErrorMsg(msg);
      if (!(err instanceof ApiError) || err.status >= 500 || err.status === 409) {
        const refreshed = await fbQuery.refetch();
        if (refreshed.data?.status === 'RECEIVED') {
          setErrorMsg(null);
        }
      }
    },
  });

  const fb = fbQuery.data;

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#F7F8FA] px-4 py-12">
      <div className="snap-card w-full max-w-md p-8">
        {fbQuery.isLoading ? (
          <div className="text-center text-sm text-[#6B7280]">Loading...</div>
        ) : fbQuery.isError ? (
          fbQuery.error instanceof ApiError && fbQuery.error.status === 404 ? (
            <div className="text-center text-sm text-[#DC2626]">Feedback link is invalid.</div>
          ) : (
            <div className="flex flex-col items-center gap-3 text-center">
              <p className="text-sm text-[#DC2626]">
                {fbQuery.error instanceof ApiError ? fbQuery.error.message : 'Unable to load feedback form.'}
              </p>
              <button
                type="button"
                onClick={() => void fbQuery.refetch()}
                className="rounded-xl bg-[#83502D] px-4 py-2 text-xs font-semibold text-white hover:bg-[#6D4123]"
              >
                Retry
              </button>
            </div>
          )
        ) : !fb ? (
          <div className="text-center text-sm text-[#DC2626]">Feedback link is invalid.</div>
        ) : fb.status === 'RECEIVED' ? (
          <div className="text-center space-y-2">
            <div className="text-xl font-bold text-[#111827]">Thank you for your feedback!</div>
            <p className="text-sm text-[#6B7280]">
              You rated {fb.businessName} ({fb.jobNumber}) {fb.rating}/5 stars.
            </p>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submitMut.mutate();
            }}
            className="space-y-5"
          >
            <div>
              <div className="text-xs font-bold text-[#83502D]">{fb.jobNumber}</div>
              <h1 className="mt-1 text-xl font-bold text-[#111827]">
                How was your service with {fb.businessName}?
              </h1>
            </div>

            {errorMsg && (
              <div className="rounded-xl bg-[#FEF2F2] p-3 text-xs font-semibold text-[#DC2626]">
                {errorMsg}
              </div>
            )}

            <div role="radiogroup" aria-label="Service rating" className="flex justify-center gap-2">
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  ref={(el) => {
                    ratingBtnRefs.current[n - 1] = el;
                  }}
                  type="button"
                  role="radio"
                  tabIndex={rating === n ? 0 : -1}
                  aria-checked={rating === n}
                  aria-label={`${n} out of 5 stars`}
                  onClick={() => setRating(n)}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                      e.preventDefault();
                      const next = Math.min(5, rating + 1);
                      setRating(next);
                      ratingBtnRefs.current[next - 1]?.focus();
                    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                      e.preventDefault();
                      const next = Math.max(1, rating - 1);
                      setRating(next);
                      ratingBtnRefs.current[next - 1]?.focus();
                    }
                  }}
                  className={`rounded-xl p-2 transition ${
                    rating >= n ? 'text-[#83502D]' : 'text-[#D1D5DB]'
                  }`}
                >
                  <Star className="h-8 w-8 fill-current" />
                </button>
              ))}
            </div>

            <textarea
              rows={3}
              maxLength={1000}
              value={comments}
              onChange={(e) => setComments(e.target.value)}
              placeholder="Share any comments..."
              className="w-full rounded-xl border border-[#E5E7EB] p-3 text-sm outline-none focus:border-[#83502D]"
            />

            <button
              type="submit"
              disabled={submitMut.isPending}
              className="w-full rounded-xl bg-[#83502D] py-3 text-sm font-semibold text-white hover:bg-[#6D4123]"
            >
              {submitMut.isPending ? 'Submitting...' : 'Submit Feedback'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
