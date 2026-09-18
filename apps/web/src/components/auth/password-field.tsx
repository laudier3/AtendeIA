'use client';

import { useState } from 'react';
import { cn } from '@smartatende/ui';
import { Eye, EyeOff } from 'lucide-react';

/**
 * Campo de senha com alternância mostrar/ocultar (olho). Cliente puro:
 * `fields.tsx` é importado por páginas de servidor, então o estado do
 * toggle vive aqui. Mesmo visual do TextField (tema dark + vidro).
 */
export function PasswordField({
  id,
  label,
  name,
  placeholder,
  autoComplete,
  errors,
}: {
  id: string;
  label: string;
  name: string;
  placeholder?: string;
  autoComplete?: string;
  errors?: string[] | undefined;
}) {
  const [visible, setVisible] = useState(false);
  const invalid = errors && errors.length > 0;

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-foreground">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          name={name}
          type={visible ? 'text' : 'password'}
          placeholder={placeholder}
          autoComplete={autoComplete}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? `${id}-error` : undefined}
          className={cn(
            'h-10 w-full rounded-lg border border-white/10 bg-white/5 px-3 pr-11 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground',
            'focus:border-primary/50 focus:ring-2 focus:ring-primary/20',
            invalid && 'border-destructive/60',
          )}
        />
        <button
          type="button"
          onClick={() => setVisible((previous) => !previous)}
          aria-label={visible ? 'Ocultar senha' : 'Mostrar senha'}
          aria-pressed={visible}
          title={visible ? 'Ocultar senha' : 'Mostrar senha'}
          className="absolute inset-y-0 right-0 flex items-center justify-center rounded-r-lg px-3 text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          {visible ? (
            <EyeOff className="size-4" aria-hidden="true" />
          ) : (
            <Eye className="size-4" aria-hidden="true" />
          )}
        </button>
      </div>
      {invalid ? (
        <p id={`${id}-error`} className="text-xs text-destructive">
          {errors[0]}
        </p>
      ) : null}
    </div>
  );
}
