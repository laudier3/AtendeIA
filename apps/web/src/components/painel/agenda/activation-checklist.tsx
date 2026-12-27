'use client';

import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Circle, Copy, QrCode, Share2 } from 'lucide-react';
import { Button, cn } from '@smartatende/ui';

/**
 * Checklist de ativação da agenda + link público (com QR Code) — mostra
 * exatamente o que falta até a agenda poder receber cliente, e dá o link
 * pronto para bio do Instagram, Google Meu Negócio e impressão do QR.
 * Dados vêm do servidor (nunca conta nada no client).
 */

type ChecklistItem = {
  id: string;
  label: string;
  done: boolean;
  href: string;
};

const PUBLIC_BASE = 'https://smartatende.com/agendar/';

export function ActivationChecklist({
  slug,
  hasWhatsApp,
  serviceCount,
  professionalCount,
  hasSchedule,
  hasAppointments,
}: {
  slug: string;
  hasWhatsApp: boolean;
  serviceCount: number;
  professionalCount: number;
  hasSchedule: boolean;
  hasAppointments: boolean;
}) {
  const publicUrl = `${PUBLIC_BASE}${slug}`;
  const items: ChecklistItem[] = [
    {
      id: 'whatsapp',
      label: 'Conectar WhatsApp',
      done: hasWhatsApp,
      href: '/painel/integracoes',
    },
    {
      id: 'service',
      label: 'Cadastrar um serviço',
      done: serviceCount > 0,
      href: '/painel/agenda/servicos',
    },
    {
      id: 'professional',
      label: 'Cadastrar um profissional',
      done: professionalCount > 0,
      href: '/painel/agenda/profissionais',
    },
    {
      id: 'schedule',
      label: 'Definir os horários de atendimento',
      done: hasSchedule,
      href: '/painel/agenda/disponibilidade',
    },
    {
      id: 'test',
      label: 'Testar um agendamento',
      done: hasAppointments,
      href: '/painel/agenda/agendamentos',
    },
    {
      id: 'publish',
      label: 'Publicar o link na bio / Google / QR',
      done: serviceCount > 0 && professionalCount > 0 && hasSchedule,
      href: '#link-publico',
    },
  ];

  const doneCount = items.filter((item) => item.done).length;
  const ready = items.slice(0, 4).every((item) => item.done);

  const [qrSvg, setQrSvg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    // SVG inline (sem <img>): o qrcode escapa o conteúdo; nada de rede extra.
    QRCode.toString(publicUrl, { type: 'svg', width: 220, margin: 1, errorCorrectionLevel: 'M' })
      .then((svg) => {
        if (alive) setQrSvg(svg);
      })
      .catch(() => {
        if (alive) setQrSvg(null);
      });
    return () => {
      alive = false;
    };
  }, [publicUrl]);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(publicUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      // Clipboard sem permissão: o usuário copia manualmente pelo campo.
    }
  }

  return (
    <section aria-label="Ativar agenda" className="space-y-4">
      <div className="rounded-2xl border border-border/60 bg-card/60 p-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-semibold tracking-tight">Ativar sua agenda</h2>
          <span className="text-xs font-medium text-muted-foreground">
            {doneCount}/{items.length}
          </span>
        </div>
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-border" aria-hidden="true">
          <div
            className="h-full rounded-full bg-primary transition-all"
            style={{ width: `${(doneCount / items.length) * 100}%` }}
          />
        </div>
        <ul className="mt-4 space-y-1">
          {items.map((item) => (
            <li key={item.id}>
              <a
                href={item.href}
                className="flex items-center gap-2.5 rounded-lg px-2 py-2 text-sm transition-colors hover:bg-muted/60"
              >
                {item.done ? (
                  <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                    <Check className="size-3.5" aria-hidden="true" />
                  </span>
                ) : (
                  <Circle className="size-5 shrink-0 text-muted-foreground/50" aria-hidden="true" />
                )}
                <span className={cn(item.done ? 'text-muted-foreground line-through' : '')}>
                  {item.label}
                </span>
              </a>
            </li>
          ))}
        </ul>
        {!ready ? (
          <p className="mt-3 rounded-lg border border-amber-300/40 bg-amber-300/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
            Complete os passos acima para a agenda começar a receber clientes pelo link.
          </p>
        ) : null}
      </div>

      <div id="link-publico" className="rounded-2xl border border-primary/25 bg-primary/5 p-4">
        <div className="flex items-center gap-2">
          <Share2 className="size-4 text-primary" aria-hidden="true" />
          <h2 className="text-sm font-semibold tracking-tight">Seu link de agendamento</h2>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          Envie para os clientes, coloque na bio do Instagram e no Google Meu Negócio, ou imprima o
          QR Code para o balcão.
        </p>
        <div className="mt-3 flex items-center gap-2">
          <input
            readOnly
            value={publicUrl}
            onFocus={(event) => event.target.select()}
            aria-label="Link público de agendamento"
            className="h-10 flex-1 rounded-lg border border-border bg-input/40 px-3 text-xs text-foreground outline-none"
          />
          <Button type="button" size="sm" variant="outline" onClick={copyLink}>
            <Copy className="size-3.5" data-icon="inline-start" aria-hidden="true" />
            {copied ? 'Copiado!' : 'Copiar'}
          </Button>
        </div>
        {qrSvg ? (
          <div
            className="mt-4 flex justify-center rounded-xl border border-border/60 bg-background p-4"
            // SVG gerado pelo pacote qrcode a partir do nosso próprio link
            dangerouslySetInnerHTML={{ __html: qrSvg }}
          />
        ) : (
          <div className="mt-4 flex items-center justify-center gap-2 rounded-xl border border-dashed border-border/60 p-8 text-xs text-muted-foreground">
            <QrCode className="size-4" aria-hidden="true" />
            Gerando QR Code…
          </div>
        )}
        {!ready ? (
          <p className="mt-3 text-xs text-muted-foreground">
            O link já existe, mas só mostra horários depois que os 4 primeiros passos estiverem
            completos.
          </p>
        ) : null}
      </div>
    </section>
  );
}
