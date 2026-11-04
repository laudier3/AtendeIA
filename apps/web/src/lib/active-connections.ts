import 'server-only';

import { cache } from 'react';
import { prisma } from '@smartatende/database';

/**
 * Conexões WhatsApp ATIVAS de todos os tenants — a fonte real do contador
 * da landing (spec: nunca apresentar número fictício como dado real).
 *
 * Soma os DOIS canais de conexão do produto:
 *  - Meta (WhatsAppConnection.status === ACTIVE): webhook verificado;
 *  - Evolution/Baileys (EvolutionInstance.state === CONNECTED): sessão
 *    "open" do QR Code.
 *
 * Agregado global sem PII — seguro para exibir na home pública. React
 * cache: uma leitura por request (a landing já é force-dynamic).
 */
export const countActiveWhatsAppConnections = cache(async (): Promise<number> => {
  const [metaActive, evolutionConnected] = await Promise.all([
    prisma.whatsAppConnection.count({ where: { status: 'ACTIVE' } }),
    prisma.evolutionInstance.count({ where: { state: 'CONNECTED' } }),
  ]);
  return metaActive + evolutionConnected;
});
