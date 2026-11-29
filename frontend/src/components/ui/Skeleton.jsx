import React from 'react';

/**
 * Skeleton Loader Component
 * Shimmering placeholder (static when the user prefers reduced motion).
 * @param {string} variant - 'text' | 'card' | 'avatar' | 'line'
 * @param {string} className - Additional classes
 */
export default function Skeleton({ variant = 'text', className = '', style }) {
  const variants = {
    text: 'h-4 w-full rounded',
    card: 'h-32 w-full rounded-lg',
    avatar: 'h-10 w-10 rounded-full',
    line: 'h-3 w-3/4 rounded',
  };

  return <div aria-hidden="true" style={style} className={`skeleton ${variants[variant] || variants.text} ${className}`} />;
}

/**
 * Announces loading once for a whole group of placeholders.
 */
function SkeletonRegion({ label = 'Loading', className = '', children }) {
  return (
    <div className={className} role="status" aria-live="polite" aria-busy="true">
      <span className="sr-only">{label}</span>
      {children}
    </div>
  );
}

/**
 * Skeleton Card Component - useful for lists
 */
export function SkeletonCard() {
  return (
    <div className="card p-4 space-y-3">
      <Skeleton variant="text" className="h-5" />
      <Skeleton variant="text" className="w-5/6" />
      <div className="pt-2 space-y-2">
        <Skeleton variant="line" />
        <Skeleton variant="line" className="w-4/5" />
      </div>
    </div>
  );
}

/**
 * Multiple skeleton loaders
 */
export function SkeletonGrid({ count = 3, variant = 'card' }) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
      {Array.from({ length: count }).map((_, i) => (
        <Skeleton key={i} variant={variant} />
      ))}
    </div>
  );
}

/**
 * KPI / dashboard metric cards (2 columns on phones, 4 on larger screens).
 */
export function SkeletonKpiGrid({ count = 4, label = 'Loading figures', className = '' }) {
  return (
    <SkeletonRegion label={label} className={`grid grid-cols-2 gap-3 lg:grid-cols-4 ${className}`}>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="skeleton-surface min-h-[7.5rem] p-4">
          <Skeleton className="!h-9 !w-9 rounded-xl" />
          <Skeleton className="mt-4 !h-6 w-1/2" />
          <Skeleton variant="line" className="mt-2 w-3/4" />
        </div>
      ))}
    </SkeletonRegion>
  );
}

/**
 * Product cards with a 4:3 image, matching the POS / catalogue grid.
 */
export function SkeletonProductGrid({ count = 8, label = 'Loading products', className = '' }) {
  return (
    <SkeletonRegion label={label} className={`grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4 2xl:grid-cols-5 ${className}`}>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="skeleton-surface p-2.5 sm:p-3">
          <Skeleton className="aspect-[4/3] !h-auto w-full rounded-[var(--radius-md)]" />
          <Skeleton className="mt-3 !h-4 w-4/5" />
          <Skeleton variant="line" className="mt-2 w-1/2" />
          <Skeleton className="mt-4 !h-8 w-full" />
        </div>
      ))}
    </SkeletonRegion>
  );
}

/**
 * Mobile list rows (customers, suppliers, invoices, expenses...).
 */
export function SkeletonListRows({ count = 5, label = 'Loading list', className = '' }) {
  return (
    <SkeletonRegion label={label} className={`space-y-2.5 ${className}`}>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="skeleton-surface flex min-h-[4.5rem] items-center gap-3 p-3">
          <Skeleton variant="avatar" className="shrink-0" />
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className="!h-3.5 w-3/5" />
            <Skeleton variant="line" className="w-2/5" />
          </div>
          <Skeleton className="!h-7 !w-16 shrink-0" />
        </div>
      ))}
    </SkeletonRegion>
  );
}

/**
 * Desktop table rows.
 */
export function SkeletonTableRows({ rows = 6, columns = 5, label = 'Loading table', className = '' }) {
  return (
    <SkeletonRegion label={label} className={`skeleton-surface overflow-hidden ${className}`}>
      <div className="grid gap-4 border-b border-[var(--color-border-light)] bg-[var(--color-bg-secondary)] px-4 py-3" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
        {Array.from({ length: columns }, (_, index) => <Skeleton key={index} variant="line" className="!h-2.5 w-2/3" />)}
      </div>
      {Array.from({ length: rows }, (_, rowIndex) => (
        <div key={rowIndex} className="grid gap-4 border-b border-[var(--color-border-light)] px-4 py-4 last:border-b-0" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
          {Array.from({ length: columns }, (_, columnIndex) => (
            <Skeleton key={columnIndex} className={`!h-3.5 ${columnIndex === 0 ? 'w-4/5' : 'w-3/5'}`} />
          ))}
        </div>
      ))}
    </SkeletonRegion>
  );
}
