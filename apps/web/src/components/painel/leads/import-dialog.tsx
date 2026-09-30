'use client';

import { useActionState, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Dialog } from '@base-ui/react/dialog';
import { Button } from '@smartatende/ui';
import { Upload } from 'lucide-react';

import {
  importContactsCsvAction,
  importContactsPdfAction,
  type ContactFormState,
  type ImportReport,
} from '@/app/actions/contacts';
import { FormMessage } from '@/components/auth/fields';

function ImportReportView({ report }: { report: ImportReport }) {
  return (
    <div className="space-y-1.5 rounded-lg border border-border bg-card/60 p-3 text-sm">
      <p className="font-medium">
        {report.created} {report.created === 1 ? 'contato criado' : 'contatos criados'} ·{' '}
        {report.skipped} {report.skipped === 1 ? 'ignorado' : 'ignorados'} (já existiam)
      </p>
      {report.errors.length > 0 && (
        <ul className="max-h-32 space-y-0.5 overflow-y-auto text-xs text-muted-foreground">
          {report.errors.slice(0, 20).map((error) => (
            <li key={`${error.line}-${error.reason}`}>{error.reason}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Dialog "Importar" (Fase 9): CSV com colunas nome/telefone/e-mail ou PDF
 * com texto (extração heurística). Import direto com relatório por linha —
 * telefone único torna o re-import idempotente.
 */
export function ImportDialog() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [csvState, csvAction, csvPending] = useActionState<ContactFormState, FormData>(
    importContactsCsvAction,
    {},
  );
  const [pdfState, pdfAction, pdfPending] = useActionState<ContactFormState, FormData>(
    importContactsPdfAction,
    {},
  );

  // Sucesso (com relatório) mantém o dialog aberto para o usuário ver o
  // resultado; a lista é re-renderizada por revalidatePath no servidor.
  useEffect(() => {
    if (csvState.ok || pdfState.ok) router.refresh();
  }, [csvState.ok, pdfState.ok, router]);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger
        render={
          <Button variant="outline">
            <Upload data-icon="inline-start" aria-hidden="true" />
            Importar
          </Button>
        }
      />
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[min(92vw,32rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-border/70 bg-background p-6 shadow-2xl outline-none">
          <div>
            <Dialog.Title className="text-lg font-bold tracking-tight">
              Importar contatos
            </Dialog.Title>
            <Dialog.Description className="mt-1 text-sm text-muted-foreground">
              Adicione sua própria lista de contatos de uma vez.
            </Dialog.Description>
          </div>

          <section className="mt-4 space-y-3">
            <h3 className="text-sm font-semibold">Arquivo CSV</h3>
            <p className="text-xs text-muted-foreground">
              Colunas esperadas: <strong>nome</strong>, <strong>telefone</strong>,{' '}
              <strong>e-mail</strong> (opcional), <strong>tipo</strong> (opcional: lead/cliente).
              Máximo 5MB e 1000 linhas. Contatos já existentes são ignorados.
            </p>
            <form action={csvAction} className="flex flex-col gap-3" noValidate>
              <input
                type="file"
                name="file"
                accept=".csv,text/csv"
                className="block w-full rounded-lg border border-input bg-input/40 text-sm file:mr-3 file:rounded-md file:border-0 file:bg-primary/15 file:px-3 file:py-2 file:text-sm file:font-medium file:text-primary"
              />
              <FormMessage message={csvState.message} ok={csvState.ok} />
              {csvState.report ? <ImportReportView report={csvState.report} /> : null}
              <div className="flex justify-end">
                <Button type="submit" disabled={csvPending} variant="outline">
                  {csvPending ? 'Importando…' : 'Importar CSV'}
                </Button>
              </div>
            </form>
          </section>

          <section className="mt-5 space-y-3 border-t border-border pt-4">
            <h3 className="text-sm font-semibold">Arquivo PDF</h3>
            <p className="text-xs text-muted-foreground">
              PDF com texto (não escaneado), máximo 10MB. Os telefones e e-mails são extraídos
              automaticamente — a extração é <strong>aproximada</strong>: confira a lista depois.
            </p>
            <form action={pdfAction} className="flex flex-col gap-3" noValidate>
              <input
                type="file"
                name="file"
                accept=".pdf,application/pdf"
                className="block w-full rounded-lg border border-input bg-input/40 text-sm file:mr-3 file:rounded-md file:border-0 file:bg-primary/15 file:px-3 file:py-2 file:text-sm file:font-medium file:text-primary"
              />
              <FormMessage message={pdfState.message} ok={pdfState.ok} />
              {pdfState.report ? <ImportReportView report={pdfState.report} /> : null}
              <div className="flex justify-end">
                <Button type="submit" disabled={pdfPending} variant="outline">
                  {pdfPending ? 'Importando…' : 'Importar PDF'}
                </Button>
              </div>
            </form>
          </section>

          <div className="mt-5 flex justify-end">
            <Dialog.Close render={<Button type="button">Fechar</Button>} />
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
