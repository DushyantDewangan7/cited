export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid min-h-screen lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <div className="flex flex-col bg-background px-6 py-8 sm:px-12">
        <p className="text-lg font-semibold tracking-[-0.01em]">Cited</p>
        <div className="flex flex-1 items-center">
          <div className="w-full max-w-sm py-12">{children}</div>
        </div>
        <p className="max-w-sm text-sm text-muted-foreground">
          Your documents are visible only to your account. You can delete any of them, or the whole
          account, at any time.
        </p>
      </div>

      {/* The product in one picture: an answer, and the line of the document it came from. */}
      <aside
        aria-hidden="true"
        className="hidden flex-col justify-center gap-8 bg-desk px-16 py-16 lg:flex"
      >
        <div className="max-w-md">
          <p className="text-[1.65rem] leading-snug font-medium tracking-[-0.01em]">
            Flood damage is covered after a deductible of 2,500 per claim
            <sup className="ml-1 inline-flex size-5 -translate-y-1 items-center justify-center rounded-full bg-highlight text-[0.7rem] font-semibold">
              1
            </sup>
          </p>
        </div>
        <figure className="max-w-md rounded-lg bg-background p-6 shadow-[0_1px_0_rgba(27,36,51,0.08)]">
          <blockquote className="font-serif text-[1.05rem] leading-[1.7] text-ink-soft">
            4.2 Flood. We will pay for loss or damage caused by flood,{' '}
            <mark className="highlight-mark text-foreground">
              after a deductible of 2,500 for each claim
            </mark>
            , up to the sum insured shown in your schedule.
          </blockquote>
          <figcaption className="mt-4 text-sm text-muted-foreground">
            Home policy, version 2, page 12
          </figcaption>
        </figure>
        <p className="max-w-md text-sm text-muted-foreground">
          Every answer quotes its source. When your documents don't say, Cited tells you so.
        </p>
      </aside>
    </div>
  );
}
