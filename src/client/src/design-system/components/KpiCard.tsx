import type { LucideIcon } from 'lucide-react';
import { ChevronRight } from 'lucide-react';

export type KpiTone = 'orange' | 'green' | 'blue' | 'purple';

const ICON_BG: Record<KpiTone, string> = {
  orange: 'bg-[#F5EBE1] text-[#83502D]',
  green: 'bg-[#E7F8EE] text-[#16A34A]',
  blue: 'bg-[#EAF3FF] text-[#2563EB]',
  purple: 'bg-[#F3EEFF] text-[#7C3AED]',
};

export function KpiCard({
  icon: Icon,
  tone,
  value,
  label,
  onClick,
}: {
  icon: LucideIcon;
  tone: KpiTone;
  value: string | number;
  label: string;
  onClick?: () => void;
}) {
  const content = (
    <>
      <div className="flex items-center gap-3.5">
        <div className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl ${ICON_BG[tone]}`}>
          <Icon className="h-5 w-5" />
        </div>
        <div>
          <div className="text-2xl font-bold tracking-tight text-[#111827]">{value}</div>
          <div className="text-xs font-medium text-[#6B7280]">{label}</div>
        </div>
      </div>
      {onClick && (
        <ChevronRight className="h-4 w-4 text-[#9CA3AF] transition group-hover:translate-x-0.5 group-hover:text-[#83502D]" />
      )}
    </>
  );

  if (!onClick) {
    return (
      <div className="snap-card flex w-full items-center justify-between p-4 text-left">
        {content}
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={onClick}
      className="snap-card group flex w-full items-center justify-between p-4 text-left transition hover:-translate-y-0.5 hover:border-[#DEC6B1] hover:shadow-md"
    >
      {content}
    </button>
  );
}
