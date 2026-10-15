import type { ReactNode } from 'react';
import { cn } from '@smartatende/ui';

/**
 * Campos de formulário de autenticação no tema da plataforma
 * (dark + vidro + verde neon) — compartilhados por entrar/registrar/
 * verificar-e-mail/recuperar-senha.
 */

export function TextField({
  id,
  label,
  type = 'text',
  name,
  placeholder,
  autoComplete,
  defaultValue,
  value,
  onChange,
  errors,
  trailing,
}: {
  id: string;
  label: string;
  type?: 'text' | 'email' | 'password';
  name: string;
  placeholder?: string;
  autoComplete?: string;
  defaultValue?: string;
  /** Controlado (ex.: e-mail levantado para o form de reenvio). */
  value?: string;
  onChange?: (value: string) => void;
  errors?: string[] | undefined;
  /** Nó extra à direita do label (ex.: seletor de emojis). */
  trailing?: ReactNode;
}) {
  const invalid = errors && errors.length > 0;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-sm font-medium text-foreground">
          {label}
        </label>
        {trailing ?? null}
      </div>
      <input
        id={id}
        name={name}
        type={type}
        placeholder={placeholder}
        autoComplete={autoComplete}
        defaultValue={value === undefined ? defaultValue : undefined}
        value={value}
        onChange={onChange ? (event) => onChange(event.target.value) : undefined}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? `${id}-error` : undefined}
        className={cn(
          'h-10 w-full rounded-lg border border-input bg-input/40 px-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground',
          'focus:border-primary/50 focus:ring-2 focus:ring-primary/20',
          invalid && 'border-destructive/60',
        )}
      />
      {invalid ? (
        <p id={`${id}-error`} className="text-xs text-destructive">
          {errors[0]}
        </p>
      ) : null}
    </div>
  );
}

/** Alerta de erro geral da action (credenciais, rate limit etc.). */
export function FormMessage({
  message,
  ok,
}: {
  message?: string | undefined;
  /** true = tom de sucesso (resposta genérica de reenvio etc.). */
  ok?: boolean | undefined;
}) {
  if (!message) return null;
  return (
    <p
      role="alert"
      className={cn(
        'rounded-lg border px-3 py-2 text-sm',
        ok
          ? 'border-primary/30 bg-primary/10 text-primary'
          : 'border-destructive/30 bg-destructive/10 text-destructive',
      )}
    >
      {message}
    </p>
  );
}

/** Aviso de página (ex.: "E-mail confirmado", "Senha alterada"). */
export function Banner({
  tone,
  children,
}: {
  tone: 'success' | 'destructive' | 'info';
  children: ReactNode;
}) {
  return (
    <p
      role="status"
      className={cn(
        'mb-4 rounded-lg border px-3 py-2 text-sm',
        tone === 'success' && 'border-primary/30 bg-primary/10 text-primary',
        tone === 'destructive' && 'border-destructive/30 bg-destructive/10 text-destructive',
        tone === 'info' && 'border-border bg-muted text-muted-foreground',
      )}
    >
      {children}
    </p>
  );
}
