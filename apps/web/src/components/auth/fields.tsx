import { cn } from '@atendeia/ui';

/**
 * Campos de formulário de autenticação no tema da plataforma
 * (dark + vidro + verde neon) — compartilhados por entrar/registrar.
 */

export function TextField({
  id,
  label,
  type = 'text',
  name,
  placeholder,
  autoComplete,
  defaultValue,
  errors,
}: {
  id: string;
  label: string;
  type?: 'text' | 'email' | 'password';
  name: string;
  placeholder?: string;
  autoComplete?: string;
  defaultValue?: string;
  errors?: string[] | undefined;
}) {
  const invalid = errors && errors.length > 0;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-foreground">
        {label}
      </label>
      <input
        id={id}
        name={name}
        type={type}
        placeholder={placeholder}
        autoComplete={autoComplete}
        defaultValue={defaultValue}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? `${id}-error` : undefined}
        className={cn(
          'h-10 w-full rounded-lg border border-white/10 bg-white/5 px-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground',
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
export function FormMessage({ message }: { message?: string | undefined }) {
  if (!message) return null;
  return (
    <p
      role="alert"
      className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
    >
      {message}
    </p>
  );
}
