import { loadEnvFile } from '@smartatende/config';

/**
 * Seed de desenvolvimento: planos, empresa demo e usuário owner.
 * Dados 100% fictícios — nunca usar dados reais.
 *
 * O client (singleton) lê DATABASE_URL no import — por isso o `.env` é
 * carregado ANTES, e o import é dinâmico (ordem garantida).
 */

loadEnvFile();
const { prisma, hashPassword } = await import('../src/index');

const DAY_MS = 24 * 60 * 60 * 1000;

/** PRNG determinístico (mulberry32) — reexecuções geram os mesmos dados. */
function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DEMO_CLIENTS = [
  'Mariana Silva',
  'Carlos Souza',
  'Fernanda Lima',
  'João Pereira',
  'Beatriz Costa',
  'Ricardo Almeida',
  'Luciana Rocha',
  'Paulo Nascimento',
  'Camila Duarte',
  'Thiago Ferreira',
  'Renata Martins',
  'Diego Barbosa',
  'Aline Castro',
  'Bruno Cardoso',
  'Patrícia Gomes',
  'Felipe Araújo',
] as const;

const PAYMENT_AMOUNTS_CENTS = [9900, 14900, 19900, 24900, 29900, 39900, 49900] as const;
const PAYMENT_METHODS = ['pix', 'cartao', 'boleto'] as const;

/**
 * Dados de demonstração do painel (Fase 4) — SOMENTE no tenant "demo".
 * Clientes e pagamentos 100% fictícios, determinísticos e espalhados nos
 * últimos ~120 dias (alimentam Vendas/Receita do demo). Leads e conversas
 * NÃO são criados — leads e conversas só aparecem no painel quando forem
 * reais. Nunca toca outros tenants; é ignorado se o tenant demo já possui
 * contatos.
 */
async function seedDemoDashboardData(tenantId: string): Promise<void> {
  const existing = await prisma.contact.count({ where: { tenantId } });
  if (existing > 0) {
    console.log(`Seed de demonstração ignorado: tenant demo já possui ${existing} contatos.`);
    return;
  }

  const rand = mulberry32(20260901);
  const now = Date.now();
  const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;

  let paymentsCreated = 0;

  for (let i = 0; i < DEMO_CLIENTS.length; i++) {
    const createdDaysAgo = 60 + rand() * 60;
    const createdAt = new Date(now - createdDaysAgo * DAY_MS);
    const phone = `+55119${String(70000000 + i * 1317).padStart(8, '0')}`;

    const contact = await prisma.contact.create({
      data: {
        tenantId,
        name: DEMO_CLIENTS[i]!,
        phone,
        type: 'CLIENT',
        createdAt,
      },
    });

    if (i % 3 !== 0) {
      const paymentCount = 1 + Math.floor(rand() * 2);
      for (let p = 0; p < paymentCount; p++) {
        const paidAt = new Date(now - (5 + rand() * 113) * DAY_MS);
        await prisma.payment.create({
          data: {
            tenantId,
            contactId: contact.id,
            amountCents: pick(PAYMENT_AMOUNTS_CENTS),
            status: 'PAID',
            method: pick(PAYMENT_METHODS),
            paidAt,
            createdAt: paidAt,
          },
        });
        paymentsCreated += 1;
      }
    }
  }

  console.log(
    `Seed de demonstração: ${DEMO_CLIENTS.length} clientes e ${paymentsCreated} pagamentos criados no tenant demo (sem leads fictícios e sem conversas — leads e conversas só aparecem quando forem reais).`,
  );
}

/**
 * Conhecimento do agente do tenant demo (Fase 6) — serviços, FAQ, horário,
 * itens de conhecimento e um comando custom, para exercitar as tools da IA
 * no atendimento do WhatsApp. Idempotente por contagem de serviços; o
 * horário só é gravado se ainda estiver vazio (nunca sobrescreve edição
 * manual). Dados 100% fictícios.
 */
async function seedDemoAgentKnowledge(tenantId: string): Promise<void> {
  const existing = await prisma.service.count({ where: { tenantId } });
  if (existing > 0) {
    console.log('Seed de conhecimento do agente ignorado: tenant demo já possui serviços.');
    return;
  }

  await prisma.tenant.updateMany({
    where: { id: tenantId, workingHours: null },
    data: { workingHours: 'Segunda a sexta, 8h às 18h. Sábado, 8h às 12h.' },
  });

  const services = [
    {
      name: 'Avaliação inicial',
      description: 'Primeira consulta com exame clínico e plano de tratamento.',
      priceCents: 12000,
      durationMinutes: 30,
      sortOrder: 0,
    },
    {
      name: 'Limpeza (profilaxia)',
      description: 'Remoção de tártaro e placa com orientação de higiene.',
      priceCents: 15000,
      durationMinutes: 40,
      sortOrder: 1,
    },
    {
      name: 'Clareamento dental',
      description: 'Sessão de clareamento em consultório.',
      priceCents: 45000,
      durationMinutes: 60,
      sortOrder: 2,
    },
    {
      name: 'Restauração em resina',
      description: 'Restauração estética de cárie em uma face.',
      priceCents: 18000,
      durationMinutes: 45,
      sortOrder: 3,
    },
  ] as const;
  for (const service of services) {
    await prisma.service.create({ data: { tenantId, ...service } });
  }

  const faqs = [
    {
      question: 'Quais formas de pagamento vocês aceitam?',
      answer: 'Aceitamos Pix, cartão de crédito em até 3x e dinheiro.',
      sortOrder: 0,
    },
    {
      question: 'Preciso de indicação para agendar?',
      answer: 'Não. Você pode agendar direto pelo WhatsApp, sem encaminhamento.',
      sortOrder: 1,
    },
    {
      question: 'O que fazer se eu precisar remarcar?',
      answer: 'Avise com pelo menos 4 horas de antecedência para remarcar sem custo.',
      sortOrder: 2,
    },
  ] as const;
  for (const faq of faqs) {
    await prisma.faqItem.create({ data: { tenantId, ...faq } });
  }

  const knowledgeItems = [
    {
      kind: 'POLICY',
      title: 'Política de remarcação',
      content:
        'Remarcações com menos de 4 horas de antecedência podem gerar taxa de R$ 30. Faltas sem aviso cobram 50% do valor do procedimento.',
      sortOrder: 0,
    },
    {
      kind: 'INFO',
      title: 'Endereço e contato',
      content: 'Rua das Flores, 123 — Centro. Telefone de contato: (11) 99999-0000.',
      sortOrder: 1,
    },
  ] as const;
  for (const item of knowledgeItems) {
    await prisma.agentKnowledgeItem.create({ data: { tenantId, ...item } });
  }

  // Comando custom do tenant — sobrepõe built-in de mesmo nome e aparece
  // no /menu composto em runtime.
  await prisma.agentCommand.create({
    data: {
      tenantId,
      name: 'endereco',
      description: 'Endereço e como chegar',
      response:
        'Estamos na Rua das Flores, 123 — Centro. Atendemos de segunda a sexta, das 8h às 18h, e sábado das 8h às 12h.',
      sortOrder: 0,
    },
  });

  console.log(
    'Seed de conhecimento do agente: serviços, FAQ, horário, conhecimento e comando custom criados no tenant demo.',
  );
}

const PLANS = [
  {
    code: 'STARTER',
    name: 'Starter',
    priceCents: 4900,
    currency: 'BRL',
    limits: {
      users: 2,
      whatsappNumbers: 1,
      professionals: 2,
      messagesPerMonth: 2000,
      campaignsPerMonth: 1,
    },
  },
  {
    code: 'PRO',
    name: 'Pro',
    priceCents: 9900,
    currency: 'BRL',
    limits: {
      users: 5,
      whatsappNumbers: 2,
      professionals: 5,
      messagesPerMonth: 10000,
      campaignsPerMonth: 5,
    },
  },
  {
    code: 'BUSINESS',
    name: 'Business',
    priceCents: 19900,
    currency: 'BRL',
    limits: {
      users: 15,
      whatsappNumbers: 5,
      professionals: 15,
      messagesPerMonth: 50000,
      campaignsPerMonth: 20,
    },
  },
] as const;

async function main(): Promise<void> {
  for (const plan of PLANS) {
    // Preços da Stripe são IMUTÁVEIS: quando o valor muda, esquece o
    // stripePriceId — o próximo checkout cria um Price novo via
    // ensurePriceForPlan (assinaturas existentes seguem no preço antigo).
    const existing = await prisma.plan.findUnique({
      where: { code: plan.code },
      select: { priceCents: true },
    });
    const priceChanged = existing !== null && existing.priceCents !== plan.priceCents;
    await prisma.plan.upsert({
      where: { code: plan.code },
      update: {
        priceCents: plan.priceCents,
        limits: plan.limits,
        ...(priceChanged ? { stripePriceId: null } : {}),
      },
      create: { ...plan },
    });
  }

  // Configurações do programa de afiliados (singleton id 1) — defaults da
  // spec: R$ 50 por conversão elegível, janela de atribuição de 30 dias e
  // saque mínimo de R$ 50. O admin edita em /admin/settings.
  await prisma.affiliateSettings.upsert({ where: { id: 1 }, update: {}, create: { id: 1 } });

  // Produção: o seed cria SÓ dados estruturais (planos + configurações).
  // NUNCA dados demo — usuários com senha fixa (Demo1234), afiliado demo e
  // assinatura fictícia não podem existir fora de dev. O primeiro usuário
  // real entra pelo /registrar.
  if (process.env.NODE_ENV === 'production') {
    console.log('Seed de produção: planos e configurações criados (sem dados demo).');
    return;
  }

  const demoTenant = await prisma.tenant.upsert({
    where: { slug: 'demo' },
    update: {},
    create: {
      slug: 'demo',
      name: 'Clínica Demo',
      plan: { connect: { code: 'STARTER' } },
    },
  });

  const demoUser = await prisma.user.upsert({
    where: { email: 'owner@demo.smartatende.local' },
    // Senha fixa de DEV para login local: Demo1234 (dados 100% fictícios).
    // emailVerifiedAt preenchido: o demo entra mesmo com o gate de
    // confirmação de e-mail ativo (Fase 8 — mailer configurado).
    update: { passwordHash: await hashPassword('Demo1234'), emailVerifiedAt: new Date() },
    create: {
      email: 'owner@demo.smartatende.local',
      name: 'Dono da Demo',
      passwordHash: await hashPassword('Demo1234'),
      emailVerifiedAt: new Date(),
    },
  });

  await prisma.userTenant.upsert({
    where: { userId_tenantId: { userId: demoUser.id, tenantId: demoTenant.id } },
    update: {},
    create: { userId: demoUser.id, tenantId: demoTenant.id, role: 'OWNER' },
  });

  // Usuário SUPER_ADMIN de desenvolvimento — /admin só abre para o papel
  // GLOBAL (papéis de tenant, mesmo OWNER, nunca dão acesso administrativo).
  const adminUser = await prisma.user.upsert({
    where: { email: 'admin@demo.smartatende.local' },
    update: {
      passwordHash: await hashPassword('Demo1234'),
      emailVerifiedAt: new Date(),
      globalRole: 'SUPER_ADMIN',
    },
    create: {
      email: 'admin@demo.smartatende.local',
      name: 'Admin do SaaS',
      passwordHash: await hashPassword('Demo1234'),
      emailVerifiedAt: new Date(),
      globalRole: 'SUPER_ADMIN',
    },
  });

  // A sessão (SessionUser) EXIGE vínculo com um tenant — sem isso o
  // getCurrentUser devolve null e o login do admin "volta" para /entrar.
  // Vínculo com a demo como ADMIN (o super admin administra a demo, mas
  // não é o dono dela); o redirect do login o leva direto ao /admin.
  await prisma.userTenant.upsert({
    where: { userId_tenantId: { userId: adminUser.id, tenantId: demoTenant.id } },
    update: {},
    create: { userId: adminUser.id, tenantId: demoTenant.id, role: 'ADMIN' },
  });

  // Afiliado de demonstração: o OWNER da demo com código fixo (SÓ dev — em
  // produção o código nasce aleatório via nanoid no cadastro do afiliado).
  await prisma.affiliate.upsert({
    where: { userId: demoUser.id },
    update: {},
    create: { userId: demoUser.id, code: 'demoafiliado01' },
  });

  // Assinatura de demonstração (fictícia como todo o seed): existe para
  // exercitar o fluxo "com plano assinado" (WhatsApp e chat de IA) em dev.
  // stripeCustomerId/stripeSubscriptionId ficam NULL de propósito — não há
  // objetos reais na Stripe e não se inventam IDs; o gate consulta só status.
  const starterPlan = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  await prisma.subscription.upsert({
    where: { tenantId: demoTenant.id },
    update: {},
    create: {
      tenantId: demoTenant.id,
      planId: starterPlan.id,
      status: 'ACTIVE',
      currentPeriodStart: new Date(),
      currentPeriodEnd: new Date(Date.now() + 30 * DAY_MS),
    },
  });

  // Tenant dedicado do e2e de campanhas (tests/e2e/specs/campaigns.spec.ts).
  // O spec cria contatos/campanhas/sites REAIS e o resíduo quebraria os
  // specs que assumem a demo vazia (dashboard: "0 contatos"; email:
  // "Nenhuma campanha enviada") — além de correr em worker paralelo.
  // Isolado aqui, o spec polui só a própria casa. STARTER de propósito:
  // o spec exercita a cota 1/mês (agenda → cancela → agenda → cancela).
  const campaignsE2ETenant = await prisma.tenant.upsert({
    where: { slug: 'campanhas-e2e' },
    update: {},
    create: {
      slug: 'campanhas-e2e',
      name: 'Campanhas E2E',
      plan: { connect: { code: 'STARTER' } },
    },
  });

  const campaignsE2EUser = await prisma.user.upsert({
    where: { email: 'owner@campanhas-e2e.smartatende.local' },
    update: { passwordHash: await hashPassword('Demo1234'), emailVerifiedAt: new Date() },
    create: {
      email: 'owner@campanhas-e2e.smartatende.local',
      name: 'Dono das Campanhas E2E',
      passwordHash: await hashPassword('Demo1234'),
      emailVerifiedAt: new Date(),
    },
  });

  await prisma.userTenant.upsert({
    where: {
      userId_tenantId: { userId: campaignsE2EUser.id, tenantId: campaignsE2ETenant.id },
    },
    update: {},
    create: { userId: campaignsE2EUser.id, tenantId: campaignsE2ETenant.id, role: 'OWNER' },
  });

  await prisma.subscription.upsert({
    where: { tenantId: campaignsE2ETenant.id },
    update: {},
    create: {
      tenantId: campaignsE2ETenant.id,
      planId: starterPlan.id,
      status: 'ACTIVE',
      currentPeriodStart: new Date(),
      currentPeriodEnd: new Date(Date.now() + 30 * DAY_MS),
    },
  });

  // Agente de IA padrão da Clínica Demo (spec §9) — usado pelo chat /painel/ia.
  await prisma.aIAgent.upsert({
    where: { id: '00000000-0000-4000-8000-000000000001' },
    update: {},
    create: {
      id: '00000000-0000-4000-8000-000000000001',
      tenantId: demoTenant.id,
      name: 'smartatende da Clínica Demo',
      personality: 'recepcionista experiente de clínica odontológica',
      tone: 'acolhedora, clara e objetiva',
      language: 'pt-BR',
      objective:
        'Tirar dúvidas sobre tratamentos, explicar como funciona o agendamento e confirmar as informações de contato da clínica antes de encaminhar para a recepção humana.',
      active: true,
    },
  });

  await seedDemoDashboardData(demoTenant.id);
  await seedDemoAgentKnowledge(demoTenant.id);

  console.log('Seed concluído: planos, tenant "demo", usuário OWNER e dados de demonstração.');
}

main()
  .catch((error: unknown) => {
    console.error('Falha no seed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
