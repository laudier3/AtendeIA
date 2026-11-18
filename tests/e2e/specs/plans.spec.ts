import path from 'node:path';
import { config as loadEnvFile } from 'dotenv';
import { Redis } from 'ioredis';
import { expect, test, type Page } from '@playwright/test';

import { acceptCookieConsent } from '../helpers/consent';

/**
 * E2E de monetização (Fase 3): planos REAIS do banco no painel, modal de
 * planos a cada login de tenant sem assinatura (com dismiss por cookie),
 * integração WhatsApp gated por assinatura (criação + verificação real do
 * webhook da Meta + exclusão) e chat de IA gated (bloqueado sem plano,
 * responde no demo — a resposta vem do provider real OU do fallback
 * honesto, nunca de mock).
 *
 * REGRA: o botão "Assinar" NUNCA é clicado — criaria o checkout real da
 * Stripe (checkout.stripe.com), testado em vitest com SDK mockado. Navegar
 * pelo link "Assinar" até a página dedicada de checkout é seguro.
 */

loadEnvFile({ path: path.resolve(__dirname, '../../../.env') });

const runId = Date.now().toString(36);
const DEMO_EMAIL = 'owner@demo.smartatende.local';
const DEMO_PASSWORD = 'Demo1234';
// Fase 8 (spec §5): com mailer o registro não abre sessão — o gate de
// confirmação de e-mail entra no caminho (ver registerNewTenant).
const MAILER_CONFIGURED = Boolean(process.env.RESEND_API_KEY && process.env.RESEND_FROM?.trim());

test.beforeEach(async ({ page }) => {
  // Modal LGPD (z-50) cobriria form/botões num context novo — cobre
  // também o helper de registro (que navega direto para /registrar).
  await acceptCookieConsent(page);
});

async function loginDemo(page: Page): Promise<void> {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(DEMO_EMAIL);
  await page.getByLabel('Senha', { exact: true }).fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL('**/painel');
}

/**
 * Fixture do gate de confirmação: marca o e-mail como verificado direto
 * no banco (mesmo efeito do clique no link — não há mailer real no CI).
 */
async function markEmailVerified(email: string): Promise<void> {
  const { prisma } = await import('@smartatende/database');
  await prisma.user.update({ where: { email }, data: { emailVerifiedAt: new Date() } });
  await prisma.$disconnect();
}

/** Registra um tenant NOVO (nasce sem assinatura → modal no 1º login). */
async function registerNewTenant(page: Page, email: string, tenantName: string): Promise<void> {
  await page.goto('/registrar');
  await page.getByLabel('Seu nome').fill('Ana Nova');
  await page.getByLabel('Nome da empresa').fill(tenantName);
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha', { exact: true }).fill('Senha123');
  await page.getByRole('button', { name: 'Criar conta' }).click();

  if (MAILER_CONFIGURED) {
    await page.waitForURL('**/verificar-email');
    await markEmailVerified(email);
    await page.goto('/entrar');
    await page.getByLabel('E-mail').fill(email);
    await page.getByLabel('Senha', { exact: true }).fill('Senha123');
    await page.getByRole('button', { name: 'Entrar' }).click();
  }

  await page.waitForURL('**/painel');
}

/**
 * Limpa conexões WhatsApp de execuções anteriores PELA UI (o plano Starter
 * tem limite de 1 número — sobras esconderiam o formulário).
 */
async function deleteExistingConnections(page: Page): Promise<void> {
  // Espera a seção do WhatsApp terminar de renderizar (streaming do RSC)
  // antes de contar os botões — sem isso o count pode ler 0 cedo demais.
  // Regex ancorada: o parágrafo "Limite de 1 número(s)..." também contém
  // o trecho e quebraria o strict mode.
  await expect(page.getByText(/^\d de 1 número\(s\)$/)).toBeVisible();
  const deleteButtons = page.getByRole('button', { name: /Excluir conexão do número/ });
  while ((await deleteButtons.count()) > 0) {
    const before = await deleteButtons.count();
    await deleteButtons.first().click();
    await expect(deleteButtons).toHaveCount(before - 1);
  }
}

/**
 * Limpa o chat de IA do usuário demo (fixtures dos próprios testes). O
 * seed não cria nenhuma conversa de IA; execuções anteriores acumulam
 * linhas reais no banco — limpar mantém o chat determinístico e o banco
 * sem lixo antes E depois da suíte (só aparecem conversas reais do usuário).
 */
async function clearDemoAiChat(): Promise<void> {
  const { prisma } = await import('@smartatende/database');
  const demo = await prisma.tenant.findUnique({ where: { slug: 'demo' } });
  const demoUser = await prisma.user.findUnique({ where: { email: DEMO_EMAIL } });
  if (demo && demoUser) {
    await prisma.aiChatMessage.deleteMany({
      where: { conversation: { tenantId: demo.id, userId: demoUser.id } },
    });
    await prisma.aiChatConversation.deleteMany({
      where: { tenantId: demo.id, userId: demoUser.id },
    });
  }
  await prisma.$disconnect();
}

test.beforeAll(async () => {
  // Zera rate limits de dev para execuções repetidas da suíte (registro
  // e chat) não se auto-bloquearem — mesmo padrão de auth.spec.ts.
  const url = process.env.REDIS_URL;
  if (url) {
    const redis = new Redis(url, { maxRetriesPerRequest: 1 });
    const keys = await redis.keys('ratelimit:*');
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
  }

  await clearDemoAiChat();
});

test('demo com assinatura ativa: seção de planos real, sem modal, banner de checkout', async ({
  page,
}) => {
  await loginDemo(page);

  // Seção de planos com os 3 planos REAIS do banco (spec §34).
  await expect(page.getByRole('heading', { name: 'Planos' })).toBeVisible();
  await expect(page.getByText('Starter', { exact: true })).toBeVisible();
  await expect(page.getByText('Pro', { exact: true })).toBeVisible();
  await expect(page.getByText('Business', { exact: true })).toBeVisible();
  await expect(page.getByText(/R\$\s*49,00/)).toBeVisible();
  await expect(page.getByText(/R\$\s*199,00/)).toBeVisible();

  // Status REAL da assinatura vem do banco (demo é ACTIVE no seed).
  await expect(page.getByText('Plano atual')).toBeVisible();
  await expect(page.getByText(/Assinatura ativa/)).toBeVisible();

  // Com assinatura ativa o modal NÃO aparece.
  await expect(page.getByText('Ative um plano para continuar')).toHaveCount(0);

  // Botões de assinar não são exibidos para quem já assina (sem botão morto).
  await expect(page.getByRole('link', { name: /^Assinar/ })).toHaveCount(0);

  // Banner de retorno do checkout (redirect de sucesso da Stripe).
  await page.goto('/painel?checkout=ok');
  await expect(page.getByText('Checkout concluído!')).toBeVisible();

  // Página dedicada de checkout renderiza (demo já assina → estado honesto
  // sem formulário de pagamento; o botão "Assinar" nunca é clicado).
  await page.goto('/painel/planos/checkout?plano=STARTER');
  await expect(page.getByRole('heading', { name: 'Assinar Starter' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Assinar|Pagar/ })).toHaveCount(0);

  // Tela pós-checkout: o demo é ACTIVE no banco (fallback verificado no
  // SERVIDOR — não há session_id na URL direta) → sucesso + redirect para
  // o WhatsApp. A tela nunca confirma por URL direta sem prova real.
  await page.goto('/painel/planos/checkout/sucesso?plano=STARTER');
  await expect(page.getByText('Pagamento realizado!')).toBeVisible();
  await expect(page.getByText(/Redirecionando para a integração do WhatsApp em/)).toBeVisible();
});

test('tenant sem assinatura: modal a cada login, dismiss por cookie e botões de assinar', async ({
  page,
}) => {
  const email = `ana-${runId}@teste.smartatende.local`;
  await registerNewTenant(page, email, `Nova Clínica ${runId}`);

  // Modal de planos aparece no 1º login com os planos reais.
  // (Escopo `dialog`: a seção de planos atrás do modal tem os mesmos
  // botões de assinar — strict mode quebraria sem o escopo.)
  const modal = page.getByRole('dialog');
  await expect(modal.getByText('Ative um plano para continuar')).toBeVisible();
  await expect(modal.getByRole('link', { name: 'Assinar Starter' })).toBeVisible();
  await expect(modal.getByRole('link', { name: 'Assinar Pro' })).toBeVisible();
  await expect(modal.getByRole('link', { name: 'Assinar Business' })).toBeVisible();

  // "Agora não" dispensa (cookie) e o modal some.
  await page.getByRole('button', { name: 'Agora não' }).click();
  await expect(page.getByText('Ative um plano para continuar')).toHaveCount(0);

  // Reload: continua dispensado nesta sessão.
  await page.reload();
  await expect(page.getByText('Ative um plano para continuar')).toHaveCount(0);

  // A configuração obrigatória da empresa abre em seguida (tenant novo,
  // nada configurado — a abertura é o comportamento mandatório da spec).
  // Fechar NUNCA marca como completo (só o backend valida+persiste) e o
  // timestamp de fechamento garante a cadência de 5 minutos: o modal não
  // reabre nas navegações seguintes deste teste.
  await page.getByRole('dialog').getByRole('button', { name: 'Fechar configuração' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Seção de planos mostra estado honesto e botões de assinar reais.
  await expect(page.getByText('Sem assinatura ativa')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Assinar Starter' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Assinar Pro' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Assinar Business' })).toBeVisible();

  // Navegar pela página dedicada é seguro: o checkout SÓ é criado ao
  // clicar no botão "Assinar" (que leva ao checkout.stripe.com real —
  // nunca clicado nos testes, coberto por vitest com SDK mockado).
  await page.getByRole('link', { name: 'Assinar Starter' }).click();
  await page.waitForURL('**/painel/planos/checkout?plano=STARTER');
  await expect(page.getByRole('heading', { name: 'Assinar Starter' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Assinar Starter/ })).toBeVisible();
  await page.goBack();

  // Logout limpa o dismiss → novo login mostra o modal de novo.
  await page.getByRole('button', { name: 'Menu do usuário' }).click();
  await page.getByRole('button', { name: 'Sair' }).click();
  await page.waitForURL('/');
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha', { exact: true }).fill('Senha123');
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL('**/painel');
  await expect(page.getByText('Ative um plano para continuar')).toBeVisible();
});

/**
 * Fecha o modal da empresa quando ele abre (tenant recém-registrado =
 * NOT_CONFIGURED): após dispensar o modal de planos, o SERVIDOR passa a
 * liberar o auto-open da configuração no próximo render (o redirect 307
 * do build de produção re-renderiza; no dev o redirect client-side não).
 * O comportamento do modal é o produto — o teste apenas navega por ele.
 */
async function dismissCompanySetupIfOpen(page: Page): Promise<void> {
  const close = page.getByRole('button', { name: 'Fechar configuração' });
  if (await close.isVisible().catch(() => false)) {
    await close.click();
    await expect(close).toBeHidden();
  }
}

test('tenant sem pagamento: tela de sucesso por URL direta mostra estado honesto', async ({
  page,
}) => {
  const email = `carla-${runId}@teste.smartatende.local`;
  await registerNewTenant(page, email, `Nova Clínica Carla ${runId}`);

  // Fecha o modal do 1º login para navegar.
  await page.getByRole('button', { name: 'Agora não' }).click();

  // A tela pós-checkout NÃO confirma por URL direta: sem sessão de
  // checkout verificada e sem assinatura no banco, o estado honesto é
  // "Pagamento não confirmado" — e NÃO há redirect para o WhatsApp.
  await page.goto('/painel/planos/checkout/sucesso?plano=STARTER');
  await dismissCompanySetupIfOpen(page);
  await expect(page.getByRole('heading', { name: 'Pagamento não confirmado' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Tentar novamente' })).toBeVisible();
  await expect(page.getByText(/Redirecionando para a integração do WhatsApp em/)).toHaveCount(0);
});

test('tenant sem assinatura: página Financeiro redireciona para os planos', async ({ page }) => {
  const email = `dora-${runId}@teste.smartatende.local`;
  await registerNewTenant(page, email, `Nova Clínica Dora ${runId}`);
  await page.getByRole('button', { name: 'Agora não' }).click();

  // Menu lateral mostra "Financeiro" para papéis de gestão…
  await expect(page.getByRole('link', { name: 'Financeiro' })).toBeVisible();

  // …mas sem assinatura (e sem customer Stripe) não há nada para
  // gerenciar: a página volta para a seção de planos, sem chamar a
  // Stripe. Nenhum clique em "Adicionar cartão"/"Assinar" acontece aqui.
  // O redirect é feito pelo client no dev (o HTML é streamado com 200) —
  // waitForURL com goto em paralelo cobre 307 E redirect client-side.
  await Promise.all([
    page.waitForURL(/\/painel#planos$/, { timeout: 15_000 }),
    page.goto('/painel/financeiro'),
  ]);
  await dismissCompanySetupIfOpen(page);
  await expect(page.getByRole('heading', { name: 'Planos' })).toBeVisible();
});

test('demo: menu lateral com Financeiro e página redireciona (sem customer Stripe)', async ({
  page,
}) => {
  await loginDemo(page);
  await expect(page.getByRole('link', { name: 'Financeiro' })).toBeVisible();

  // O demo assina (ACTIVE) mas nunca fez checkout: stripeCustomerId é
  // NULL — nada para listar na Stripe, volta para os planos.
  await Promise.all([
    page.waitForURL(/\/painel#planos$/, { timeout: 15_000 }),
    page.goto('/painel/financeiro'),
  ]);
  await expect(page.getByRole('heading', { name: 'Planos' })).toBeVisible();
});

test('tenant em TRIALING: sem modal, badge de teste grátis e sem botões de assinar', async ({
  page,
}) => {
  const email = `trial-${runId}@teste.smartatende.local`;
  // Nome ÚNICO do tenant (os outros testes deste arquivo registram o mesmo
  // runId — findFirstOrThrow pegaria o tenant de outro teste).
  const trialTenantName = `Nova Clínica Trial ${runId}`;
  await registerNewTenant(page, email, trialTenantName);

  // Fecha o modal do 1º login (sem assinatura) para o fixture entrar.
  await page.getByRole('button', { name: 'Agora não' }).click();

  // Fixture: o estado nasce no banco como o webhook da Stripe deixaria
  // num checkout com trial de 7 dias — o resto é 100% real (gate,
  // badges, botões). O checkout real (Stripe) não roda no e2e.
  const { prisma } = await import('@smartatende/database');
  const tenant = await prisma.tenant.findFirstOrThrow({
    where: { name: trialTenantName },
  });
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const trialEndsAt = new Date(Date.now() + 7 * 86_400 * 1000);

  try {
    await prisma.subscription.upsert({
      where: { tenantId: tenant.id },
      create: {
        tenantId: tenant.id,
        planId: starter.id,
        status: 'TRIALING',
        trialEndsAt,
      },
      update: { status: 'TRIALING', trialEndsAt },
    });

    await page.reload();

    // Trial conta como assinatura ativa: modal NÃO aparece.
    await expect(page.getByText('Ative um plano para continuar')).toHaveCount(0);

    // Badge de teste grátis com a data real do banco.
    await expect(page.getByText(/Teste grátis ativo até/)).toBeVisible();

    // Sem botões de assinar durante o trial (1 linha por tenant — sem
    // checkout duplicado; o pagamento começa sozinho ao fim dos 7 dias).
    await expect(page.getByRole('link', { name: /^Assinar/ })).toHaveCount(0);
  } finally {
    await prisma.subscription.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.$disconnect();
  }
});

test('tenant sem assinatura: WhatsApp e IA bloqueados com caminho para os planos', async ({
  page,
}) => {
  const email = `bia-${runId}@teste.smartatende.local`;
  await registerNewTenant(page, email, `Nova Clínica Bia ${runId}`);

  // Fecha o modal para navegar.
  await page.getByRole('button', { name: 'Agora não' }).click();

  // Integrações: card do WhatsApp bloqueado, SEM formulário.
  await page.getByRole('link', { name: 'Integrações' }).click();
  await page.waitForURL('**/painel/integracoes');
  await expect(page.getByText('WhatsApp Business API', { exact: true })).toBeVisible();
  await expect(page.getByText('Disponível nos planos assinados')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Salvar conexão' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Ver planos' }).click();
  await page.waitForURL('**/painel#planos');

  // IA: estado bloqueado honesto com CTA para a seção de planos.
  await page.getByRole('link', { name: 'IA', exact: true }).click();
  await page.waitForURL('**/painel/ia');
  await expect(page.getByText('Disponível nos planos assinados')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Ver planos' })).toBeVisible();
  // Sem o composer: o chat não funciona sem assinatura (gate no servidor).
  await expect(page.getByLabel('Mensagem para a IA')).toHaveCount(0);
});

test('demo: formulário manual com token falso mostra o erro honesto da Meta', async ({ page }) => {
  await loginDemo(page);

  await page.getByRole('link', { name: 'Integrações' }).click();
  await page.waitForURL('**/painel/integracoes');

  // Limpa sobras de execuções anteriores e espera o estado inicial.
  await deleteExistingConnections(page);
  await expect(page.getByText('0 de 1 número(s)')).toBeVisible();

  // Fase 7: o submit valida o token na Meta ANTES de salvar (falha
  // rápida em vez de conexão quebrada). Token falso → erro honesto de
  // campo e NADA é salvo. (O modo automático é o default; o manual é a
  // aba com os 3 campos — o token de verificação agora é GERADO no
  // servidor, não há mais campo para escolhê-lo.)
  await page.getByRole('tab', { name: 'Configuração manual' }).click();
  await page.getByLabel('ID do número (phone_number_id)').fill('5511999990000');
  await page.getByLabel('ID da conta de negócios (WABA ID)').fill('5511999991111');
  await page.getByLabel('Token de acesso (Meta)').fill(`EAA-token-falso-${runId}`);
  await page.getByRole('button', { name: 'Conectar', exact: true }).click();

  await expect(
    page.getByText('Token inválido, expirado ou sem acesso a este número.'),
  ).toBeVisible();
  await expect(page.getByText('0 de 1 número(s)')).toBeVisible();
  await expect(page.locator('code', { hasText: '/api/webhooks/whatsapp/' })).toHaveCount(0);
});

test('demo: conexão WhatsApp (fixture) verifica webhook da Meta, exibe e exclui', async ({
  page,
}) => {
  // O teste inteiro custa ~30s com o dev server (2 logins reais, 2
  // reloads, verificação hub.challenge real da Meta e o POST de saudação
  // do chat de suporte) — o teto padrão de 30s estoura com tudo verde.
  // Teto folgado, o objetivo do teste é o fluxo, não velocidade.
  test.setTimeout(90_000);
  await loginDemo(page);

  await page.getByRole('link', { name: 'Integrações' }).click();
  await page.waitForURL('**/painel/integracoes');

  // Limpa sobras de execuções anteriores e espera o estado inicial.
  await deleteExistingConnections(page);
  await expect(page.getByText('0 de 1 número(s)')).toBeVisible();

  // Fixture: a criação REAL pelo formulário exige token válido da Meta
  // (validado no submit — o teste acima cobre a rejeição). Aqui a conexão
  // nasce no banco como a action faria (access token encriptado, verify
  // token com hash + encriptado para exibição) e o resto é 100% real:
  // card da UI, verificação hub.challenge da Meta e exclusão pela UI.
  const { prisma } = await import('@smartatende/database');
  const { encryptSecret, hashVerifyToken } =
    await import('../../../apps/web/src/lib/whatsapp/crypto');
  const authSecret = process.env.AUTH_SECRET ?? '';
  const phoneNumberId = `5511${Date.now().toString().slice(-11)}`;
  const verifyToken = `token-e2e-${runId}`;
  const demo = await prisma.tenant.findUniqueOrThrow({ where: { slug: 'demo' } });
  let connection: { id: string } | null = null;

  try {
    connection = await prisma.whatsAppConnection.create({
      data: {
        tenantId: demo.id,
        phoneNumberId,
        businessAccountId: '5511999991111',
        accessTokenEncrypted: encryptSecret(`EAA-token-falso-${runId}`, authSecret),
        verifyTokenHash: hashVerifyToken(verifyToken),
        verifyTokenEncrypted: encryptSecret(verifyToken, authSecret),
      },
    });

    await page.reload();
    const whatsappSection = page.getByRole('region', { name: 'WhatsApp Business API' });

    // Card com estado real: pendente + URL do webhook + token de
    // verificação gerado no servidor (a Meta exige colar no painel dela).
    await expect(whatsappSection.getByText('Verificação pendente')).toBeVisible();
    const webhookUrl = await whatsappSection
      .locator('code', { hasText: '/api/webhooks/whatsapp/' })
      .textContent();
    expect(webhookUrl).toMatch(/\/api\/webhooks\/whatsapp\/[0-9a-f-]{36}$/);
    await expect(whatsappSection.getByText(verifyToken)).toBeVisible();

    // Verificação REAL da Meta (GET hub.challenge), como o painel da Meta faria.
    const verification = await page.request.get(
      `${webhookUrl}?hub.mode=subscribe&hub.verify_token=${verifyToken}&hub.challenge=desafio-${runId}`,
    );
    expect(verification.status()).toBe(200);
    expect(await verification.text()).toBe(`desafio-${runId}`);

    // Token errado → 403 (nunca verifica com credencial errada).
    const wrongToken = await page.request.get(
      `${webhookUrl}?hub.mode=subscribe&hub.verify_token=token-errado&hub.challenge=x`,
    );
    expect(wrongToken.status()).toBe(403);

    // Recarregar mostra o estado real: Conectada (verificada no banco).
    await page.reload();
    await expect(whatsappSection.getByText('Conectada', { exact: true })).toBeVisible();
    await expect(
      whatsappSection.getByText(
        'Webhook verificado. A IA responde automaticamente às mensagens recebidas neste número.',
      ),
    ).toBeVisible();

    // Limite 1 atingido: formulário some (honesto, sem nova conexão possível).
    await expect(page.getByText('1 de 1 número(s)')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Conectar', exact: true })).toHaveCount(0);
    await expect(page.getByText(/Limite de 1 número\(s\) do seu plano atingido/)).toBeVisible();

    // Exclui a conexão: volta ao estado vazio (contador 0 de 1).
    await page.getByRole('button', { name: /Excluir conexão do número/ }).click();
    await expect(page.getByText('0 de 1 número(s)')).toBeVisible();
    await expect(page.locator('code', { hasText: '/api/webhooks/whatsapp/' })).toHaveCount(0);
  } finally {
    if (connection) {
      await prisma.whatsAppConnection.deleteMany({ where: { id: connection.id } });
    }
    await prisma.$disconnect();
  }
});

test('demo: chat de IA responde (provider real ou fallback honesto) e persiste conversa', async ({
  page,
}) => {
  await loginDemo(page);

  try {
    await page.getByRole('link', { name: 'IA', exact: true }).click();
    await page.waitForURL('**/painel/ia');

    // Composer disponível (assinatura ativa).
    const input = page.getByLabel('Mensagem para a IA');
    await expect(input).toBeVisible();

    // Nova conversa para o teste ser independente do histórico (conversas
    // REAIS acumulam no banco entre execuções).
    await page.getByRole('button', { name: 'Nova conversa' }).click();

    // Envia e espera a resposta: com DEEPSEEK_API_KEY o provider responde de
    // verdade; sem chave, o fallback rule-based honesto responde (degraded)
    // — em ambos os casos UMA resposta chega e nada é mockado. Mensagem
    // única por execução (título da conversa nova).
    const message = `Quero agendar uma consulta ${runId}.`;
    await input.fill(message);
    await page.getByRole('button', { name: 'Enviar mensagem' }).click();

    // Balão do usuário aparece imediatamente (escopo na região do chat).
    const chatRegion = page.getByRole('region', { name: 'Conversa com a IA' });
    await expect(chatRegion.getByText(message)).toBeVisible();

    // Conversa persistida: aparece na lista lateral com o título real.
    // O item novo só entra na lista quando o POST termina — o round-trip
    // completo (mensagem + resposta + persistência) já aconteceu. (Sem
    // DEEPSEEK_API_KEY o fallback chega na hora; com chave, até o timeout do
    // provider de 15s.)
    const conversationList = page.locator('nav[aria-label="Conversas anteriores"]');
    await expect(conversationList.getByText(message)).toBeVisible({ timeout: 25_000 });

    // Round-trip completo: exatamente uma bolha do usuário e uma resposta na
    // região (toHaveCount aguarda o estado estabilizar através do re-carrega-
    // mento do histórico pós-criação da conversa). Nada fica sem resposta,
    // nem em contingência.
    await expect(chatRegion.locator('.rounded-br-md')).toHaveCount(1);
    await expect(chatRegion.locator('.rounded-bl-md')).toHaveCount(1);
  } finally {
    // Fixture do próprio teste: apaga a conversa criada (o e2e não deixa
    // lixo no chat de IA — a página exibe só conversas reais do usuário).
    await clearDemoAiChat();
  }
});
