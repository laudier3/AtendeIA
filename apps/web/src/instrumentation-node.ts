import { loadEnvFile, parseEnv } from '@smartatende/config';

/**
 * Validação de ambiente do runtime Node (fail-fast).
 *
 * Roda antes de o servidor aceitar requests: se uma variável obrigatória
 * faltar, o processo não sobe e o erro aparece claro no log. O Next.js
 * NÃO carrega o `.env` da raiz do monorepo (procura só em apps/web) —
 * por isso carregamos aqui com a caminhada de diretórios do config.
 *
 * Mantido em arquivo separado porque usa `node:fs` — o bundler do Edge
 * não pode compilar este módulo (importado condicionalmente em
 * instrumentation.ts via NEXT_RUNTIME).
 */
export async function registerNodeInstrumentation(): Promise<void> {
  try {
    loadEnvFile();
    parseEnv();
    console.log('[smartatende] ambiente validado com sucesso.');
  } catch (err) {
    console.error('[smartatende] ERRO FATAL de ambiente:', err);
    throw err;
  }
}
