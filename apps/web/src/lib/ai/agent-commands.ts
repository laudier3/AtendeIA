// ─── Comandos do tenant (Fase 6) ─────────────────────────────────
// Worker-safe (só prisma/types): carrega as linhas AgentCommand ativas
// do tenant e delega a resolução ao núcleo puro (commands.ts). O nome é
// gravado normalizado na criação; a leitura normaliza de novo por defesa.

import { prisma } from '@smartatende/database';

import { resolveCommand, type CommandResolution, type CustomCommand } from '@/lib/ai/commands';

/** Linhas de comando ativas do tenant, na ordem de exibição do menu. */
export async function getTenantCommands(tenantId: string): Promise<CustomCommand[]> {
  const commands = await prisma.agentCommand.findMany({
    where: { tenantId, active: true },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    select: { name: true, description: true, response: true },
  });
  return commands;
}

/** Resolve a mensagem contra os comandos do tenant + built-ins. */
export async function resolveTenantCommand(
  tenantId: string,
  text: string,
): Promise<CommandResolution> {
  const commands = await getTenantCommands(tenantId);
  return resolveCommand(text, commands);
}
