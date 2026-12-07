type ChipTone = 'orange' | 'green' | 'blue' | 'purple' | 'slate' | 'red';

const TONE_CLASSES: Record<ChipTone, string> = {
  orange: 'bg-[#F5EBE1] text-[#6D4123] border-[#E6D3C1]',
  green: 'bg-[#E7F8EE] text-[#15803D] border-[#C9F0D8]',
  blue: 'bg-[#EAF3FF] text-[#1D4ED8] border-[#CFE3FF]',
  purple: 'bg-[#F3EEFF] text-[#6D28D9] border-[#E4D9FF]',
  slate: 'bg-[#F1F5F9] text-[#475569] border-[#E2E8F0]',
  red: 'bg-[#FEF2F2] text-[#B91C1C] border-[#FECACA]',
};

export function StatusChip({ label, tone = 'slate' }: { label: string; tone?: ChipTone }) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold tracking-tight ${TONE_CLASSES[tone]}`}
    >
      {label}
    </span>
  );
}
