'use client';

import { cn } from '@/lib/utils';

/** A numbered source marker. Highlighter yellow: the one colour that means "from your document". */
export function CitationChip({
  n,
  label,
  onClick,
  pending = false,
  active = false,
}: {
  n: number;
  label: string;
  onClick?: () => void;
  pending?: boolean;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className={cn(
        'mx-0.5 inline-flex size-[1.15rem] -translate-y-[0.35em] items-center justify-center rounded-full align-baseline text-[0.68rem] font-semibold leading-none transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
        pending
          ? 'bg-muted text-muted-foreground'
          : 'bg-highlight text-foreground hover:bg-highlight-strong',
        active && 'ring-2 ring-foreground',
      )}
    >
      {n}
    </button>
  );
}
