import { loadEnvFile } from '@atendeia/config';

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

const DEMO_CONTACTS = [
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
  'Juliana Moraes',
  'Marcos Teixeira',
  'Vanessa Pinto',
  'Eduardo Ramos',
  'Isabela Freitas',
  'Gustavo Nogueira',
  'Larissa Melo',
  'Otávio Ribeiro',
  'Sabrina Farias',
  'Henrique Viana',
  'Tatiane Barros',
  'André Sales',
] as const;

const INBOUND_TEXTS = [
  'Olá, gostaria de marcar uma consulta para esta semana.',
  'Bom dia! Qual o horário de funcionamento?',
  'Ainda tenho aquela receita pendente, pode verificar?',
  'Quanto custa a consulta de dermatologia?',
  'Preciso remarcar minha consulta de amanhã.',
  'Obrigado! Pode confirmar meu horário?',
  'Boa tarde, quero fazer um check-up geral.',
  'O resultado do exame já saiu?',
  'Posso pagar por pix?',
  'Vou precisar de um atestado para o trabalho.',
  'Tem atendimento no sábado?',
  'Meu plano cobre a consulta com especialista?',
] as const;

const OUTBOUND_TEXTS = [
  'Olá! Claro, temos horários amanhã às 9h e 14h. Qual prefere?',
  'Bom dia! Funcionamos de segunda a sexta, das 8h às 18h.',
  'Verifiquei aqui: a receita já foi emitida, pode retirar na recepção.',
  'A consulta de dermatologia custa R$ 250,00.',
  'Remarcado com sucesso! Você receberá a confirmação por aqui.',
  'Seu horário está confirmado. Até logo!',
  'Podemos agendar seu check-up ainda esta semana. Já te envio as opções.',
  'O exame saiu! Estou enviando o resultado por aqui em instantes.',
  'Aceitamos pix! Basta usar a chave da clínica: pagamento@clinica.demo.',
  'Atestado emitido e disponível na recepção. Qualquer coisa, é só chamar!',
  'No momento não atendemos aos sábados, mas tenho vagas na sexta à tarde.',
  'Sim, seu plano cobre especialistas com coparticipação de 20%.',
] as const;

const PAYMENT_AMOUNTS_CENTS = [9900, 14900, 19900, 24900, 29900, 39900, 49900] as const;
const PAYMENT_METHODS = ['pix', 'cartao', 'boleto'] as const;

/**
 * Dados de demonstração do painel (Fase 4) — SOMENTE no tenant "demo".
 * Contatos, conversas, mensagens, avaliações e pagamentos 100% fictícios,
 * determinísticos e espalhados nos últimos ~120 dias. Nunca toca outros
 * tenants; é ignorado se o tenant demo já possui contatos.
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

  let conversationsCreated = 0;
  let unreadCreated = 0;

  for (let i = 0; i < DEMO_CONTACTS.length; i++) {
    const isClient = i < 16;
    const createdDaysAgo = isClient
      ? 60 + rand() * 60
      : i % 2 === 0
        ? 5 + rand() * 20
        : 35 + rand() * 20;
    const createdAt = new Date(now - createdDaysAgo * DAY_MS);
    const phone = `+55119${String(70000000 + i * 1317).padStart(8, '0')}`;

    const contact = await prisma.contact.create({
      data: {
        tenantId,
        name: DEMO_CONTACTS[i]!,
        phone,
        type: isClient ? 'CLIENT' : 'LEAD',
        createdAt,
      },
    });

    if (isClient && i % 3 !== 0) {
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
      }
    }

    const conversationCount = isClient ? 2 + Math.floor(rand() * 3) : 1 + Math.floor(rand() * 2);
    for (let c = 0; c < conversationCount; c++) {
      const makeUnread = i % 7 === 0 && c === conversationCount - 1;
      // 60% da atividade nos últimos 30 dias, o resto no período anterior
      // (garante comparativo real de crescimento no painel).
      let lastActivityDaysAgo: number;
      if (makeUnread) {
        lastActivityDaysAgo = (0.5 + rand() * 1.5) / 24;
      } else if (rand() < 0.6) {
        lastActivityDaysAgo = rand() * 30;
      } else {
        lastActivityDaysAgo = 30 + rand() * Math.max(0, createdDaysAgo - 30);
      }

      // Conversa não lida termina com inbound: sequência ímpar de mensagens.
      let messageCount = 2 + Math.floor(rand() * 9);
      if (makeUnread && messageCount % 2 === 0) messageCount += 1;

      const spacingMinutes = 1 + rand() * 8;
      const lastActivity = new Date(now - lastActivityDaysAgo * DAY_MS);
      const firstMessageAt = new Date(
        lastActivity.getTime() - (messageCount - 1) * spacingMinutes * 60_000,
      );
      const status = makeUnread ? 'UNREAD' : c % 3 === 2 ? 'RESOLVED' : 'OPEN';
      const rating = !makeUnread && rand() < 0.65 ? pick([3, 4, 5, 4, 5, 5] as const) : null;

      const messages: Array<{
        direction: 'INBOUND' | 'OUTBOUND';
        body: string;
        createdAt: Date;
      }> = [];
      for (let m = 0; m < messageCount; m++) {
        const direction = m % 2 === 0 ? ('INBOUND' as const) : ('OUTBOUND' as const);
        messages.push({
          direction,
          body: direction === 'INBOUND' ? pick(INBOUND_TEXTS) : pick(OUTBOUND_TEXTS),
          createdAt: new Date(firstMessageAt.getTime() + m * spacingMinutes * 60_000),
        });
      }

      const lastMessage = messages[messages.length - 1]!;
      await prisma.conversation.create({
        data: {
          tenantId,
          contactId: contact.id,
          status,
          rating,
          lastMessagePreview: lastMessage.body,
          lastMessageAt: lastMessage.createdAt,
          createdAt: firstMessageAt,
          messages: { create: messages },
        },
      });

      conversationsCreated += 1;
      if (makeUnread) unreadCreated += 1;
    }
  }

  console.log(
    `Seed de demonstração: ${DEMO_CONTACTS.length} contatos, ${conversationsCreated} conversas (${unreadCreated} não lidas) criados no tenant demo.`,
  );
}

const PLANS = [
  {
    code: 'STARTER',
    name: 'Starter',
    priceCents: 9900,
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
    priceCents: 19900,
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
    priceCents: 39900,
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
    await prisma.plan.upsert({
      where: { code: plan.code },
      update: { priceCents: plan.priceCents, limits: plan.limits },
      create: { ...plan },
    });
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
    where: { email: 'owner@demo.atendeia.local' },
    // Senha fixa de DEV para login local: Demo1234 (dados 100% fictícios).
    update: { passwordHash: await hashPassword('Demo1234') },
    create: {
      email: 'owner@demo.atendeia.local',
      name: 'Dono da Demo',
      passwordHash: await hashPassword('Demo1234'),
    },
  });

  await prisma.userTenant.upsert({
    where: { userId_tenantId: { userId: demoUser.id, tenantId: demoTenant.id } },
    update: {},
    create: { userId: demoUser.id, tenantId: demoTenant.id, role: 'OWNER' },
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

  // Agente de IA padrão da Clínica Demo (spec §9) — usado pelo chat /painel/ia.
  await prisma.aIAgent.upsert({
    where: { id: '00000000-0000-4000-8000-000000000001' },
    update: {},
    create: {
      id: '00000000-0000-4000-8000-000000000001',
      tenantId: demoTenant.id,
      name: 'AtendeIA da Clínica Demo',
      personality: 'recepcionista experiente de clínica odontológica',
      tone: 'acolhedora, clara e objetiva',
      language: 'pt-BR',
      objective:
        'Tirar dúvidas sobre tratamentos, explicar como funciona o agendamento e confirmar as informações de contato da clínica antes de encaminhar para a recepção humana.',
      active: true,
    },
  });

  await seedDemoDashboardData(demoTenant.id);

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
