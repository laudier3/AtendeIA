import type { ReactNode } from 'react';
import { cn } from '@smartatende/ui';
import { Sparkles } from 'lucide-react';

/** Cabeçalho padrão de seção: pílula + título + descrição opcional. */
export function SectionHeading({
  badge,
  title,
  description,
  className,
}: {
  badge: string;
  title: ReactNode;
  description?: string;
  className?: string;
}) {
  return (
    <div
      className={cn('mx-auto flex max-w-2xl flex-col items-center gap-4 text-center', className)}
    >
      <span className="inline-flex h-7 items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-3 text-xs font-medium text-primary">
        <Sparkles className="size-3" aria-hidden="true" />
        {badge}
      </span>
      <h2 className="text-3xl font-bold tracking-tight text-balance sm:text-4xl">{title}</h2>
      {description ? (
        <p className="text-base text-pretty text-muted-foreground sm:text-lg">{description}</p>
      ) : null}
    </div>
  );
}
