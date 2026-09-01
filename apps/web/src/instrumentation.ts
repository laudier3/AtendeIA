/**
 * O Next 16 chama `register` em TODOS os runtimes — cada lado importa só
 * o código que suporta (padrão oficial do guia de instrumentation).
 * O runtime Node valida o ambiente no boot; o Edge não precisa de .env.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { registerNodeInstrumentation } = await import('./instrumentation-node');
    await registerNodeInstrumentation();
  }
}
