import path from 'node:path';
import { config as loadEnvFile } from 'dotenv';
import { expect, test, type Page } from '@playwright/test';

import { acceptCookieConsent } from '../helpers/consent';

/**
 * E2E do painel do cliente (Fase 4) com o usuário demo do seed: KPIs,
 * gráfico e indicadores são calculados do banco REAL do tenant (nada
 * mockado — spec §40). O seed NÃO cria conversas nem leads — o painel e
 * a aba Leads exibem os estados vazios honestos (zero conversas, zero
 * leads fictícios); a conversa do detalhe é uma fixture criada e apagada
 * pelo próprio teste. Cobre também as interações: seletor de período,
 * busca com debounce, notificações e navegação.
 */

loadEnvFile({ path: path.resolve(__dirname, '../../../.env') });

const runId = Date.now().toString(36);
const DEMO_EMAIL = 'owner@demo.smartatende.local';
const DEMO_PASSWORD = 'Demo1234';

test.beforeEach(async ({ page }) => {
  // Modal LGPD (z-50) cobriria form/botões num context novo.
  await acceptCookieConsent(page);
});

/** Login do usuário demo (seed) e aterrissagem no painel. */
async function loginDemo(page: Page): Promise<void> {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(DEMO_EMAIL);
  await page.getByLabel('Senha', { exact: true }).fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL('**/painel');
}

test('visão geral mostra KPIs, gráfico e indicadores do tenant demo', async ({ page }) => {
  await loginDemo(page);

  await expect(page.getByRole('heading', { name: 'Olá, Dono 👋' })).toBeVisible();
  await expect(page.getByText('Aqui está o resumo do atendimento da Clínica Demo')).toBeVisible();

  // 4 KPIs reais (Conversas/Leads/Vendas/Receita) com comparativo.
  const kpis = page.locator('section[aria-label="Indicadores do período"]');
  await expect(kpis.getByText('Conversas', { exact: true })).toBeVisible();
  await expect(kpis.getByText('Leads', { exact: true })).toBeVisible();
  await expect(kpis.getByText('Vendas', { exact: true })).toBeVisible();
  await expect(kpis.getByText('Receita', { exact: true })).toBeVisible();
  await expect(kpis.getByText('vs. 30 dias anteriores').first()).toBeVisible();

  // Gráfico vazio honesto (o seed não cria conversas — spec §40).
  await expect(
    page.getByRole('img', { name: 'Gráfico sem conversas no período selecionado' }),
  ).toBeVisible();
  await expect(page.locator('svg[aria-label^="Gráfico de conversas por dia"]')).toHaveCount(0);
  await expect(page.getByText('Sem conversas neste período')).toBeVisible();

  // Indicadores calculados no servidor com captions honestos de zero dados.
  await expect(page.getByText('Taxa de resposta')).toBeVisible();
  await expect(page.getByText('Tempo médio de resposta')).toBeVisible();
  await expect(page.getByText('Satisfação')).toBeVisible();
  await expect(page.getByText('Crescimento mensal')).toBeVisible();
  await expect(page.getByText('Sem conversas nos últimos 30 dias')).toBeVisible();
  await expect(page.getByText('Sem respostas medidas nos últimos 30 dias')).toBeVisible();
  await expect(page.getByText('Sem avaliações ainda')).toBeVisible();
  await expect(page.getByText('Sem base de comparação ainda')).toBeVisible();

  // Conversas recentes vazias (só aparecem conversas reais).
  await expect(page.getByText('Conversas recentes')).toBeVisible();
  await expect(page.getByText('Nenhuma conversa ainda')).toBeVisible();
  await expect(page.locator('a[href^="/painel/conversas/"]')).toHaveCount(0);
});

test('seletor de período 7/30/90 atualiza URL, estado ativo e gráfico', async ({ page }) => {
  await loginDemo(page);

  await page.getByRole('link', { name: '7 dias' }).click();
  await page.waitForURL('**/painel?periodo=7');
  await expect(page.getByRole('link', { name: '7 dias' })).toHaveAttribute('aria-current', 'page');
  // Estado vazio honesto em qualquer período (zero conversas seedadas).
  await expect(
    page.getByRole('img', { name: 'Gráfico sem conversas no período selecionado' }),
  ).toBeVisible();

  await page.getByRole('link', { name: '90 dias' }).click();
  await page.waitForURL('**/painel?periodo=90');
  await expect(page.getByRole('link', { name: '90 dias' })).toHaveAttribute('aria-current', 'page');

  // 30 dias é o padrão: volta à URL limpa.
  await page.getByRole('link', { name: '30 dias' }).click();
  await page.waitForURL('**/painel');
  await expect(page.getByRole('link', { name: '30 dias' })).toHaveAttribute('aria-current', 'page');
});

test('conversa real (fixture do teste) abre o detalhe com mensagens reais', async ({ page }) => {
  await loginDemo(page);

  // O seed não cria conversas — o teste cria uma REAL no banco e a apaga
  // no finally (mesmo padrão de fixture dinâmica dos specs de e-mail).
  const { prisma } = await import('@smartatende/database');
  const demo = await prisma.tenant.findUniqueOrThrow({ where: { slug: 'demo' } });
  const contact = await prisma.contact.findFirstOrThrow({ where: { tenantId: demo.id } });
  // Thread longa de propósito: página rolável para provar o cabeçalho
  // do contato FIXO ao rolar (spec: operador sempre sabe com quem fala).
  const conversation = await prisma.conversation.create({
    data: {
      tenantId: demo.id,
      contactId: contact.id,
      status: 'OPEN',
      lastMessagePreview: `mensagem-e2e-${runId}`,
      messages: {
        create: Array.from({ length: 36 }, (_, index) => ({
          direction: index % 2 === 0 ? 'INBOUND' : 'OUTBOUND',
          body: `Mensagem e2e ${runId} #${index}`,
        })),
      },
    },
  });

  try {
    await page.goto('/painel');
    await page.locator('a[href^="/painel/conversas/"]').first().click();
    await page.waitForURL(/\/painel\/conversas\/[0-9a-f-]{36}$/);

    await expect(page.getByRole('link', { name: 'Voltar para conversas' })).toBeVisible();
    // Mensagens reais do banco aparecem como balões na ordem.
    await expect(
      page.locator('[data-testid="message-bubble"], .rounded-bl-md, .rounded-br-md').first(),
    ).toBeVisible();
    // Composer honesto: sem conexão do WhatsApp, o envio humano pelo
    // painel fica desabilitado com o aviso (spec §40).
    await expect(
      page.getByText(
        'Nenhuma conexão do WhatsApp ativa — sem ela não é possível enviar mensagens pelo painel.',
      ),
    ).toBeVisible();

    // Cabeçalho do contato FIXO ao rolar: rola até o fim da thread e o
    // cartão continua colado sob o header do painel (top-16 = 64px), com
    // o nome à vista — nunca se perde com quem se está falando.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect(page.getByRole('region', { name: 'Contato da conversa' })).toBeInViewport();
    await expect(page.getByRole('heading', { name: contact.name })).toBeVisible();
    const contactBox = await page
      .locator('section[aria-label="Contato da conversa"]')
      .boundingBox();
    expect(contactBox).not.toBeNull();
    // Folga de subpixel: preso aos 64px do header, nunca rolado para fora.
    expect(contactBox!.y).toBeGreaterThanOrEqual(60);
    expect(contactBox!.y).toBeLessThan(70);
  } finally {
    await prisma.message.deleteMany({ where: { conversationId: conversation.id } });
    await prisma.conversation.deleteMany({ where: { id: conversation.id } });
    await prisma.$disconnect();
  }
});

test('busca do header navega para conversas com filtro e estado vazio', async ({ page }) => {
  await loginDemo(page);

  // Escopo `header`: a página /painel/conversas tem um segundo campo de
  // busca com o mesmo aria-label (strict mode quebraria).
  const search = page.locator('header').getByRole('searchbox', { name: 'Buscar conversas' });
  await search.fill('zzzz-inexistente');
  // Debounce de 400ms + navegação suave.
  await page.waitForURL('**/painel/conversas?q=zzzz-inexistente');
  await expect(page.getByText('Nenhuma conversa encontrada')).toBeVisible();
  await expect(search).toHaveValue('zzzz-inexistente');

  // Limpar filtros restaura o estado vazio honesto (zero conversas reais).
  await page.getByRole('link', { name: 'Limpar filtros' }).click();
  await page.waitForURL('**/painel/conversas');
  await expect(page.getByText('Nenhuma conversa encontrada')).toHaveCount(0);
  await expect(page.getByText('Nenhuma conversa ainda')).toBeVisible();
  await expect(page.locator('a[href^="/painel/conversas/"]')).toHaveCount(0);
});

test('sino sem não lidas mostra estado vazio honesto (sem badge)', async ({ page }) => {
  await loginDemo(page);

  // Zero conversas seedadas → aria-label de nenhuma não lida e sem badge.
  const bell = page.getByRole('button', { name: /^Notificações:/ });
  await expect(bell).toHaveAttribute('aria-label', 'Notificações: nenhuma não lida');
  await bell.click();
  await expect(page.getByText('Nenhuma notificação. 🎉')).toBeVisible();
  // Sem itens no popup e sem o link "Ver todas as não lidas" (só existe
  // com não lidas > 0).
  await expect(page.locator('div.max-h-80 a[href^="/painel/conversas/"]')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Ver todas as não lidas' })).toHaveCount(0);
});

test('som de notificação: badge ao vivo e anúncio só quando a contagem aumenta', async ({
  page,
}) => {
  test.slow(); // ciclo de polling de segurança de 15s no pior caso

  // Fixture padrão (tenant demo + contato real): (a) não lida criada ANTES
  // do login — estado inicial do SSR (badge 1, SEM som/anúncio na
  // montagem); (b) criada DEPOIS, sem navegar — o evento publicado no
  // canal Redis do tenant chega pelo SSE do sino e o refetch imediato
  // dispara o MESMO caminho do som (o chime em si não é verificável em
  // Playwright; o anúncio aria-live é a prova do pipeline). Ambas
  // apagadas no finally.
  const { prisma } = await import('@smartatende/database');
  const { Redis } = await import('ioredis');
  const demo = await prisma.tenant.findUniqueOrThrow({ where: { slug: 'demo' } });
  const contact = await prisma.contact.findFirstOrThrow({ where: { tenantId: demo.id } });
  const beforeLogin = await prisma.conversation.create({
    data: {
      tenantId: demo.id,
      contactId: contact.id,
      status: 'UNREAD',
      lastMessagePreview: `nao-lida-inicial-${runId}`,
    },
  });
  let afterLogin: { id: string } | null = null;

  try {
    // Registra a espera ANTES do login: o EventSource abre junto com a
    // montagem do /painel e a resposta chega logo em seguida — registrar
    // depois do login poderia perder o response. A rota agora envia um
    // chunk imediato ("conectado"), então a conexão fecha em ~100ms.
    const streamConnected = page.waitForResponse(
      (response) => response.url().includes('/api/painel/notifications/stream'),
      { timeout: 15_000 },
    );
    await loginDemo(page);

    const bell = page.getByRole('button', { name: /^Notificações:/ });
    // Estado inicial (SSR): badge 1 — e regra do som: NUNCA anuncia/toca
    // na montagem (contagem anterior desconhecida não dispara o chime).
    await expect(bell).toContainText('1');
    await expect(page.getByText(/Nova notificação/)).toHaveCount(0);
    await streamConnected;

    afterLogin = await prisma.conversation.create({
      data: {
        tenantId: demo.id,
        contactId: contact.id,
        status: 'UNREAD',
        lastMessagePreview: `nao-lida-polling-${runId}`,
      },
    });

    // Evento no canal do tenant (como o webhook/worker fazem ao receber
    // mensagem): o SSE do sino refaz o feed NA HORA — bem antes do ciclo
    // de polling de 15s (timeout de 8s discrimina).
    const publisher = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6383');
    await publisher.publish(
      `realtime:tenant:${demo.id}`,
      JSON.stringify({ type: 'message', conversationId: afterLogin.id }),
    );
    await publisher.quit();

    // Badge incrementa ao vivo e o aria-live anuncia (escopo no header —
    // há outros role="status" em formulários e gráfico, strict mode
    // quebraria sem o escopo).
    await expect(bell).toContainText('2', { timeout: 8_000 });
    await expect(bell).toHaveAttribute('aria-label', 'Notificações: 2 não lidas');
    await expect(page.locator('header').getByRole('status')).toContainText('Nova notificação');
  } finally {
    const ids = [beforeLogin.id, ...(afterLogin ? [afterLogin.id] : [])];
    await prisma.message.deleteMany({ where: { conversationId: { in: ids } } });
    await prisma.conversation.deleteMany({ where: { id: { in: ids } } });
    await prisma.$disconnect();
  }
});

test('abrir o sino marca as não lidas como lidas (badge some na hora)', async ({ page }) => {
  // Fixture: conversa não lida criada ANTES do login — o SSR já chega com
  // badge 1. VISUALIZAR as notificações (abrir o sino) dispara o POST que
  // marca todas as UNREAD → OPEN no servidor e aplica a lista fresca — o
  // badge some sem esperar o ciclo de polling de 15s. O dropdown ABERTO
  // congela o conteúdo da abertura (snapshot) para a leitura: sem isso o
  // popup esvaziaria diante do usuário. Fechar e reabrir mostra o estado
  // real (vazio). Apagada no finally.
  const { prisma } = await import('@smartatende/database');
  const demo = await prisma.tenant.findUniqueOrThrow({ where: { slug: 'demo' } });
  const contact = await prisma.contact.findFirstOrThrow({ where: { tenantId: demo.id } });
  const conversation = await prisma.conversation.create({
    data: {
      tenantId: demo.id,
      contactId: contact.id,
      status: 'UNREAD',
      lastMessagePreview: `nao-lida-sino-${runId}`,
    },
  });

  try {
    await loginDemo(page);

    const bell = page.getByRole('button', { name: /^Notificações:/ });
    await expect(bell).toContainText('1');

    await bell.click();

    // Visualizar = ler: o badge some na hora...
    await expect(bell).toHaveAttribute('aria-label', 'Notificações: nenhuma não lida');
    // ...e o dropdown aberto continua mostrando o conteúdo da abertura
    // (a conversa também aparece na listagem da página — escopo no
    // menuitem do sino). 10s: sob carga paralela a hidratação do popup
    // pode atrasar — o snapshot garante que o conteúdo não some.
    await expect(
      page.getByRole('menuitem').filter({ hasText: `nao-lida-sino-${runId}` }),
    ).toBeVisible({ timeout: 10_000 });

    // Fechar e reabrir: o estado real agora é vazio (tudo foi lido).
    await page.keyboard.press('Escape');
    await bell.click();
    await expect(page.getByText('Nenhuma notificação. 🎉')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Ver todas as não lidas' })).toHaveCount(0);
  } finally {
    await prisma.message.deleteMany({ where: { conversationId: conversation.id } });
    await prisma.conversation.deleteMany({ where: { id: conversation.id } });
    await prisma.$disconnect();
  }
});

test('abrir a conversa (ler a mensagem) zera o número do sino na hora', async ({ page }) => {
  // Fixture: conversa UNREAD criada ANTES do login — o SSR já chega com
  // badge 1. Abrir a conversa marca como lida (server action do feed) e o
  // revalidatePath do LAYOUT empurra o RSC fresco — o badge zera na hora,
  // bem antes do ciclo de polling de 15s (o timeout de 10s discrimina).
  // Apagada no finally.
  const { prisma } = await import('@smartatende/database');
  const demo = await prisma.tenant.findUniqueOrThrow({ where: { slug: 'demo' } });
  const contact = await prisma.contact.findFirstOrThrow({ where: { tenantId: demo.id } });
  const conversation = await prisma.conversation.create({
    data: {
      tenantId: demo.id,
      contactId: contact.id,
      status: 'UNREAD',
      lastMessagePreview: `ler-mensagem-${runId}`,
      messages: {
        create: [{ direction: 'INBOUND', body: `Ler e2e ${runId}` }],
      },
    },
  });

  try {
    await loginDemo(page);

    const bell = page.getByRole('button', { name: /^Notificações:/ });
    await expect(bell).toContainText('1');

    // Abrir a conversa = ler a mensagem.
    await page.locator('a[href^="/painel/conversas/"]').first().click();
    await page.waitForURL(/\/painel\/conversas\/[0-9a-f-]{36}$/);

    await expect(bell).toHaveAttribute('aria-label', 'Notificações: nenhuma não lida', {
      timeout: 10_000,
    });
  } finally {
    await prisma.message.deleteMany({ where: { conversationId: conversation.id } });
    await prisma.conversation.deleteMany({ where: { id: conversation.id } });
    await prisma.$disconnect();
  }
});

test('navegação lateral, integrações honestas e logout pelo menu do usuário', async ({ page }) => {
  await loginDemo(page);

  await page.getByRole('link', { name: 'Relatórios' }).click();
  await page.waitForURL('**/painel/relatorios');
  // `level: 2`: o header do painel também tem um h1 "Relatórios" (título
  // derivado da rota) — sem o nível o locator é ambíguo (strict mode).
  await expect(page.getByRole('heading', { name: 'Relatórios', level: 2 })).toBeVisible();
  await expect(page.getByText('Receita total')).toBeVisible();
  // Gráfico vazio honesto (zero conversas seedadas; pagamentos seguem).
  await expect(
    page.getByRole('img', { name: 'Gráfico sem conversas no período selecionado' }),
  ).toBeVisible();

  // Integrações mostram estado real — o card do WhatsApp sempre aparece
  // para o tenant; os cards de SERVIDOR (DeepSeek/Stripe/Resend) são
  // exclusivos do SUPER_ADMIN do SaaS (integracoes/page.tsx: nunca para
  // papéis de tenant — o OWNER da demo não os vê).
  await page.getByRole('link', { name: 'Integrações' }).click();
  await page.waitForURL('**/painel/integracoes');
  await expect(page.getByText('WhatsApp Business API', { exact: true })).toBeVisible();
  await expect(page.getByText('DeepSeek', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Stripe', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Resend (e-mail)', { exact: true })).toHaveCount(0);

  await page.getByRole('link', { name: 'Configurações' }).click();
  await page.waitForURL('**/painel/configuracoes');
  await expect(page.getByText('Plano Starter')).toBeVisible();
  await expect(page.getByText('Meu perfil')).toBeVisible();

  // Sair está dentro do menu do usuário (revalida sessão no servidor).
  await page.getByRole('button', { name: 'Menu do usuário' }).click();
  await page.getByRole('button', { name: 'Sair' }).click();
  await page.waitForURL('/');
  await expect(
    page.getByRole('heading', { name: 'Seu atendimento no WhatsApp, 24 horas por dia, com IA' }),
  ).toBeVisible();
});

test('leads: aba Leads vazia — o seed não cria leads fictícios', async ({ page }) => {
  await loginDemo(page);

  await page.goto('/painel/leads');
  // Escopo no nav de filtro: o link da sidebar tem o mesmo nome "Leads"
  // (strict mode quebraria sem o escopo).
  await page
    .getByRole('navigation', { name: 'Filtrar por tipo de contato' })
    .getByRole('link', { name: 'Leads', exact: true })
    .click();
  await page.waitForURL('**/painel/leads?tipo=LEAD');

  // Contagem honesta + estado vazio com a dica de captura real
  // (decisão: no painel só aparecem leads reais — spec §40).
  await expect(page.getByText('0 contatos capturados pelo seu atendimento.')).toBeVisible();
  await expect(page.getByText('Nenhum contato encontrado')).toBeVisible();
  await expect(
    page.getByText('Contatos capturados pelo WhatsApp aparecem aqui automaticamente.'),
  ).toBeVisible();
});
