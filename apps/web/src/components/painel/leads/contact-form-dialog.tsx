'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Dialog } from '@base-ui/react/dialog';
import { Button } from '@smartatende/ui';
import { UserPlus } from 'lucide-react';

import { createContactAction, type ContactFormState } from '@/app/actions/contacts';
import { FormMessage, TextField } from '@/components/auth/fields';

const TYPE_OPTIONS = [
  { value: 'LEAD', label: 'Lead' },
  { value: 'CLIENT', label: 'Cliente' },
] as const;

/**
 * Dialog "Adicionar contato" (Fase 9): cria contato MANUAL no CRM.
 * Fecha ao concluir e refresca a lista.
 */
export function ContactFormDialog() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [state, action, isPending] = useActionState<ContactFormState, FormData>(
    createContactAction,
    {},
  );

  // Sucesso → fecha e re-renderiza a lista (revalidatePath no servidor).
  // O gatilho é a transição isPending true→false de CADA submit: `state.ok`
  // sozinho não serve — no 2º envio seguido ok→ok não muda de valor e o
  // dialog ficaria aberto com a página inerte (bug do latch lastOk).
  const wasPending = useRef(false);
  useEffect(() => {
    if (wasPending.current && !isPending && state.ok) {
      setOpen(false);
      router.refresh();
    }
    wasPending.current = isPending;
  }, [isPending, state.ok, router]);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger
        render={
          <Button variant="outline">
            <UserPlus data-icon="inline-start" aria-hidden="true" />
            Adicionar contato
          </Button>
        }
      />
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[min(92vw,28rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-border/70 bg-background p-6 shadow-2xl outline-none">
          <div className="flex items-start justify-between gap-4">
            <div>
              <Dialog.Title className="text-lg font-bold tracking-tight">
                Adicionar contato
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-muted-foreground">
                Contatos do WhatsApp entram sozinhos aqui; este é para a sua lista própria.
              </Dialog.Description>
            </div>
          </div>

          <form action={action} className="mt-4 flex flex-col gap-4" noValidate>
            <TextField
              id="contact-name"
              label="Nome"
              name="name"
              placeholder="Maria Silva"
              autoComplete="name"
              errors={state.errors?.name}
            />
            <TextField
              id="contact-phone"
              label="Telefone"
              name="phone"
              placeholder="(11) 99999-8888"
              autoComplete="tel"
              errors={state.errors?.phone}
            />
            <TextField
              id="contact-email"
              label="E-mail (opcional)"
              type="email"
              name="email"
              placeholder="maria@email.com"
              autoComplete="email"
              errors={state.errors?.email}
            />
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              Tipo
              <select
                name="type"
                defaultValue="LEAD"
                className="h-10 rounded-lg border border-input bg-input/40 px-3 text-sm text-foreground outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                {TYPE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>

            <FormMessage message={state.message} ok={state.ok} />

            <div className="flex justify-end gap-2">
              <Dialog.Close
                render={
                  <Button variant="outline" type="button">
                    Cancelar
                  </Button>
                }
              />
              <Button type="submit" disabled={isPending}>
                {isPending ? 'Adicionando…' : 'Adicionar'}
              </Button>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
