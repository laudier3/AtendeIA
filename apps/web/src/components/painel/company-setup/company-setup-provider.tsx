'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { checkCompanyConfigStatusAction } from '@/app/actions/company-config';
import type { CompanyConfigOverview } from '@/lib/company-config-shared';
import { CompanySetupModal, type CompanyAgentDefaults } from './company-setup-modal';

/** Reabertura do modal enquanto a empresa NÃO tiver NENHUM dado salvo
 * (NOT_CONFIGURED) — 300000 ms EXATOS (5 minutos), contados a partir do
 * fechamento. Com qualquer dado salvo (INCOMPLETE/COMPLETE) o modal não
 * abre mais sozinho — só manualmente, pelas Configurações. */
export const COMPANY_SETUP_REOPEN_MS = 300000;

/**
 * Chave (localStorage) do ÚLTIMO fechamento. Conveniência de UI — o
 * STATUS continua vindo do servidor a cada request: o timestamp só
 * garante a cadência de 5 minutos através de navegação/reload (o modal
 * não reabre a cada request, só depois de 300000 ms do fechamento).
 */
const COMPANY_SETUP_LAST_CLOSE_KEY = 'smartatende.company-setup.lastCloseAt';

function readLastCloseAt(): number | null {
  try {
    const raw = window.localStorage.getItem(COMPANY_SETUP_LAST_CLOSE_KEY);
    if (!raw) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

function writeLastCloseAt(): void {
  try {
    window.localStorage.setItem(COMPANY_SETUP_LAST_CLOSE_KEY, String(Date.now()));
  } catch {
    // Armazenamento bloqueado (privado/limpo): só a cadência desta sessão
    // é afetada — o backend segue sendo a fonte de verdade do status.
  }
}

/** Deve abrir ao montar? Sim quando a empresa NÃO tem nenhum dado salvo
 * (NOT_CONFIGURED) E nunca fechou ou o fechamento tem 300000 ms ou mais.
 * Com qualquer dado já salvo (INCOMPLETE/COMPLETE) NUNCA abre sozinho. */
function shouldAutoOpen(status: CompanyConfigOverview['status'], autoOpen: boolean): boolean {
  if (!autoOpen || status !== 'NOT_CONFIGURED') return false;
  const lastClose = readLastCloseAt();
  if (lastClose === null) return true;
  return Date.now() - lastClose >= COMPANY_SETUP_REOPEN_MS;
}

type CompanySetupContextValue = {
  /** Abre o modal manualmente (botão das Configurações). */
  openSetup: () => void;
};

const CompanySetupContext = createContext<CompanySetupContextValue | null>(null);

export function useCompanySetup(): CompanySetupContextValue {
  const context = useContext(CompanySetupContext);
  if (!context) {
    throw new Error('useCompanySetup precisa do CompanySetupProvider (painel/layout).');
  }
  return context;
}

/**
 * Monta o modal de configuração obrigatória UMA única vez por sessão do
 * painel (layout persistente). Abre sozinho SÓ enquanto a empresa não tem
 * nenhum dado salvo (NOT_CONFIGURED), com reabertura de 5 em 5 minutos;
 * depois de qualquer salvamento (INCOMPLETE/COMPLETE) só abre manualmente
 * pelas Configurações. Fonte de verdade: SEMPRE o servidor (overview
 * inicial + re-checagem da action) — o browser não guarda estado. Um
 * único timer por fechamento (ref + cleanup do effect: sem timers nem
 * modais duplicados), válido através de navegação/reload/sessão porque o
 * layout re-monta e o servidor redecide a cada request.
 */
export function CompanySetupProvider({
  initialStatus,
  initialOverview,
  agent,
  autoOpen,
  children,
}: {
  initialStatus: CompanyConfigOverview['status'];
  initialOverview: CompanyConfigOverview;
  agent: CompanyAgentDefaults;
  /** true = abre já ao montar (empresa sem nenhum dado salvo e sem o
   * modal de planos na frente — o layout decide no servidor). */
  autoOpen: boolean;
  children: ReactNode;
}) {
  const [overview, setOverview] = useState(initialOverview);
  const [open, setOpen] = useState(() => shouldAutoOpen(initialStatus, autoOpen));

  const status = overview.status;
  const statusRef = useRef(status);
  statusRef.current = status;

  // Reabertura de 5 em 5 minutos (300000 ms EXATOS a partir do último
  // fechamento): um timer por fechamento, com o delay = tempo RESTANTE —
  // reloads/navegações no meio não atrasam a cadência. Armado quando o
  // modal está FECHADO, já houve um fechamento registrado e a empresa NÃO
  // tem nenhum dado salvo (NOT_CONFIGURED); desarmado ao abrir/salvar/
  // desmontar. A re-checagem é SEMPRE no backend
  // (checkCompanyConfigStatusAction) — o browser não decide o status.
  useEffect(() => {
    if (open || statusRef.current !== 'NOT_CONFIGURED') return;
    const lastClose = readLastCloseAt();
    // Sem fechamento registrado, a abertura é decidida na montagem
    // (shouldAutoOpen) — nada a reagendar aqui.
    if (lastClose === null) return;
    const timer = setTimeout(
      () => {
        void checkCompanyConfigStatusAction()
          .then((fresh) => {
            if (fresh.status === 'NOT_CONFIGURED') setOpen(true);
          })
          .catch(() => {
            // Falha de rede/action: não abrir agora é inofensivo — o próximo
            // fechamento/request rearma o timer.
          });
      },
      Math.max(0, COMPANY_SETUP_REOPEN_MS - (Date.now() - lastClose)),
    );
    return () => clearTimeout(timer);
  }, [open, status]);

  const openSetup = useCallback(() => setOpen(true), []);

  const handleOverviewChange = useCallback((next: CompanyConfigOverview) => {
    setOverview(next);
  }, []);

  const handleOpenChange = useCallback((next: boolean) => {
    // Fechar registra o instante (cadência de 5 min) mas NUNCA marca a
    // configuração como completa — isso só o backend faz ao validar+persistir.
    if (!next) writeLastCloseAt();
    setOpen(next);
  }, []);

  return (
    <CompanySetupContext.Provider value={{ openSetup }}>
      {children}
      <CompanySetupModal
        open={open}
        onOpenChange={handleOpenChange}
        overview={overview}
        agent={agent}
        onOverviewChange={handleOverviewChange}
      />
    </CompanySetupContext.Provider>
  );
}
