'use client';

import { useActionState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@smartatende/ui';

import { updateContactAction, type ContactFormState } from '@/app/actions/contacts';
import { FormMessage, TextField } from '@/components/auth/fields';

const TYPE_OPTIONS = [
  { value: 'LEAD', label: 'Lead' },
  { value: 'CLIENT', label: 'Cliente' },
] as const;

/**
 * Formulário de edição do contato (detalhe /painel/leads/[id]). Atualiza
 * no servidor com a posse revalidada e re-renderiza a página.
 */
export function ContactEditForm({
  contactId,
  name,
  phone,
  email,
  type,
  notes,
}: {
  contactId: string;
  name: string;
  phone: string | null;
  email: string | null;
  type: 'LEAD' | 'CLIENT';
  notes: string | null;
}) {
  const router = useRouter();
  const [state, action, isPending] = useActionState<ContactFormState, FormData>(
    updateContactAction,
    {},
  );

  useEffect(() => {
    if (state.ok) router.refresh();
  }, [state.ok, router]);

  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      <input type="hidden" name="contactId" value={contactId} />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          id={`contact-${contactId}-name`}
          label="Nome"
          name="name"
          defaultValue={name}
          autoComplete="name"
          errors={state.errors?.name}
        />
        <TextField
          id={`contact-${contactId}-phone`}
          label="Telefone"
          name="phone"
          defaultValue={phone ?? ''}
          autoComplete="tel"
          errors={state.errors?.phone}
        />
      </div>
      <TextField
        id={`contact-${contactId}-email`}
        label="E-mail"
        type="email"
        name="email"
        defaultValue={email ?? ''}
        autoComplete="email"
        errors={state.errors?.email}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          Tipo
          <select
            name="type"
            defaultValue={type}
            className="h-10 rounded-lg border border-input bg-input/40 px-3 text-sm text-foreground outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {TYPE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        Anotações
        <textarea
          name="notes"
          defaultValue={notes ?? ''}
          rows={4}
          maxLength={2000}
          placeholder="Anotações sobre este cliente (só você vê)"
          className="rounded-lg border border-input bg-input/40 px-3 py-2 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        />
      </label>

      <FormMessage message={state.message} ok={state.ok} />

      <div>
        <Button type="submit" disabled={isPending}>
          {isPending ? 'Salvando…' : 'Salvar alterações'}
        </Button>
      </div>
    </form>
  );
}
