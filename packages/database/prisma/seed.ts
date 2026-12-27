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

/**
 * Configuração obrigatória da empresa COMPLETA para os tenants de dev/e2e
 * (demo, agenda-e2e, campanhas-e2e): sem ela o modal de configuração abre
 * sozinho em TODO login do painel e o backdrop/aria-hidden do dialog
 * quebra os specs (nenhum clique/role funciona). Idempotente e não
 * destrutiva: cria cada pré-requisito (1 serviço ativo, 1 janela de
 * agenda, 1 FAQ ativa) SÓ quando o tenant não tem nenhum, e nunca
 * sobrescreve edição manual (`update: {}`) — tenant novo registrado pelo
 * /registrar continua nascendo NOT_CONFIGURED, como manda a spec.
 */
async function seedE2ECompanyConfig(
  tenantId: string,
  userId: string,
  identity: { segment: string; description: string },
): Promise<void> {
  const [services, windows, faqs] = await Promise.all([
    prisma.service.count({ where: { tenantId, active: true } }),
    prisma.availabilityWindow.count({ where: { tenantId } }),
    prisma.faqItem.count({ where: { tenantId, active: true } }),
  ]);
  if (services === 0) {
    await prisma.service.create({
      data: { tenantId, name: 'Consulta (seed do e2e)', durationMinutes: 30, sortOrder: 0 },
    });
  }
  if (windows === 0) {
    await prisma.availabilityWindow.create({
      data: { tenantId, dayOfWeek: 1, startMinutes: 480, endMinutes: 1080 },
    });
  }
  if (faqs === 0) {
    await prisma.faqItem.create({
      data: {
        tenantId,
        question: 'Quais são os horários de atendimento?',
        answer: 'Segunda a sexta, das 8h às 18h.',
        sortOrder: 0,
      },
    });
  }
  await prisma.companyConfig.upsert({
    where: { tenantId },
    update: {},
    create: {
      tenantId,
      status: 'COMPLETE',
      completedAt: new Date(),
      segment: identity.segment,
      description: identity.description,
      updatedById: userId,
    },
  });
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

/**
 * FAQ do suporte do SaaS (chat de tira-dúvidas do painel) — dado estrutural
 * do produto, criado em dev E em produção. Idempotente por pergunta: nunca
 * sobrescreve edição feita pelo admin em /admin/faq (o texto inicial espelha
 * a página /painel/ajuda, com as respostas atualizadas para o estado real
 * do produto — a IA de suporte responde SÓ com o que está aqui).
 */
const SUPPORT_FAQ = [
  {
    question: 'Como o painel calcula os números da visão geral?',
    answer:
      'Tudo é calculado no servidor a partir das conversas, mensagens, contatos e pagamentos da SUA empresa no banco de dados. Os comparativos usam os 30 dias atuais contra os 30 dias anteriores.',
  },
  {
    question: 'Como respondo as conversas dos meus clientes?',
    answer:
      'Quando o WhatsApp está conectado, a IA responde automaticamente. Você também pode responder manualmente pela própria conversa no painel, e sua mensagem sai do mesmo número pelo qual o cliente escreveu.',
  },
  {
    question: 'O que significa cada status de conversa?',
    answer:
      'Em andamento: a conversa está aberta. Não lido: o cliente enviou uma mensagem que ainda não foi lida. Resolvido: a conversa foi encerrada com sucesso.',
  },
  {
    question: 'Onde configuro o WhatsApp e a IA?',
    answer:
      'Na página Integrações você vê o estado real de cada conexão do WhatsApp. As chaves de acesso são definidas no servidor (arquivo .env) — por segurança elas nunca aparecem no navegador.',
  },
  {
    question: 'Os dados de outros clientes da plataforma aparecem para mim?',
    answer:
      'Não. Cada empresa vê apenas os próprios dados — o isolamento é aplicado no servidor em toda consulta, não apenas na interface.',
  },
  {
    question: 'Como funciona o teste grátis?',
    answer:
      'Os planos incluem um teste grátis de 7 dias: o plano é liberado na hora, o cartão é cadastrado sem cobrança imediata e a primeira cobrança só acontece no fim do teste. Cancelando dentro dos 7 dias, você não paga nada.',
  },
  {
    question: 'Quais formas de pagamento são aceitas?',
    answer:
      'O pagamento da assinatura é feito com cartão de crédito pelo checkout seguro da Stripe. Você pode salvar o cartão na página de planos para as próximas cobranças.',
  },
  {
    question: 'Como funciona o programa de afiliados?',
    answer:
      'O programa paga R$ 20 por indicação que assina um plano elegível. O saque pode ser solicitado a partir de R$ 50 em comissões confirmadas.',
  },
  {
    question: 'Como cancelo minha assinatura?',
    answer:
      'Em Configurações você pode cancelar a assinatura. O cancelamento vale para o fim do período pago: o acesso continua até lá e você pode desfazer o cancelamento a qualquer momento antes disso.',
  },
  {
    question: 'Como conecto o WhatsApp da minha empresa?',
    answer:
      'Na página Integrações do painel, você conecta o número do WhatsApp da sua empresa. Depois da verificação, a IA começa a atender os seus clientes por aquele número.',
  },
  {
    question: 'Como funciona o catálogo de serviços e produtos?',
    answer:
      'O catálogo fica na aba Agenda > Serviços. Serviços agendáveis aparecem no link de agendamento e na IA; produtos não entram na agenda. Os preços são informados em reais e a IA responde sempre com o valor exato do catálogo.',
  },
  {
    question: 'Como compartilho o link de agendamento com meus clientes?',
    answer:
      'Na aba Agenda > Visão geral fica o seu link público (smartatende.com/agendar/suaempresa) com QR Code pronto para imprimir. O cliente escolhe serviço, profissional, dia e horário e confirma pelo celular, sem baixar nada. Você também pode colocar o link na bio do Instagram e no Google Meu Negócio.',
  },
  {
    question: 'O que o cliente vê quando não há horário disponível?',
    answer:
      'A página e a IA explicam o motivo exato: serviço sem profissional vinculado, profissional sem grade naquele dia, antecedência mínima, dia bloqueado (feriado) etc. Assim o cliente entende e volta em outra data.',
  },
  {
    question: 'O teste grátis pede cartão?',
    answer:
      'Sim: o teste de 7 dias é iniciado no checkout da Stripe, onde você cadastra o cartão sem cobrança imediata. A primeira mensalidade só é cobrada após os 7 dias. Se cancelar dentro do período, você não paga nada.',
  },
  {
    question: 'Quanto custam as mensagens do WhatsApp?',
    answer:
      'A cota de mensagens por mês faz parte do seu plano. Além dela, a Meta cobra à parte por conversa iniciada, conforme a tabela oficial de preços da Meta — esse valor não passa pelo smartatende.',
  },
  {
    question: 'O smartatende aceita Pix?',
    answer:
      'O pagamento da assinatura é feito com cartão pela Stripe. Pix para pedidos e para o sinal do agendamento está em implantação e será anunciado quando estiver disponível — o painel nunca confirma um pagamento sem o retorno do provedor.',
  },
  {
    question: 'O smartatende integra com Google Agenda?',
    answer:
      'A integração com Google Agenda está em implantação. Hoje a agenda do painel é a fonte única dos horários, com fuso de Brasília, e o link público já reflete os horários da sua grade.',
  },
  {
    question: 'Quais outras integrações o smartatende tem?',
    answer:
      'Hoje: WhatsApp oficial (Meta) e conectores de WhatsApp não oficial suportados pela infraestrutura da plataforma. Integrações com Nuvemshop e Shopify estão em desenvolvimento.',
  },
] as const;

/**
 * Seed da FAQ de suporte — idempotente por pergunta (edição do admin nunca
 * é sobrescrita; reexecutar só preenche itens que não existem).
 */
async function seedSupportFaq(): Promise<void> {
  let created = 0;
  for (const [index, item] of SUPPORT_FAQ.entries()) {
    const existing = await prisma.supportFaqItem.findFirst({
      where: { question: item.question },
      select: { id: true },
    });
    if (existing) continue;
    await prisma.supportFaqItem.create({ data: { ...item, sortOrder: index } });
    created += 1;
  }
  if (created > 0) {
    console.log(
      `Seed de FAQ de suporte: ${created} pergunta(s) criada(s) (as demais já existiam).`,
    );
  }
}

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

  // FAQ do suporte do SaaS — idempotente, roda em dev E produção (o chat de
  // suporte do painel responde só com o que existe nesta tabela).
  await seedSupportFaq();

  // Produção: o seed cria SÓ dados estruturais (planos, configurações e a
  // FAQ de suporte). NUNCA dados demo — usuários com senha fixa (Demo1234),
  // afiliado demo e assinatura fictícia não podem existir fora de dev. O
  // primeiro usuário real entra pelo /registrar.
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

  // Tenant dedicado ao e2e da inteligência comercial (nov/2026): o spec
  // cria contatos/qualificações/follow-ups REAIS — resíduo não pode
  // contaminar a demo nem o tenant de campanhas (workers em paralelo).
  const comercialE2ETenant = await prisma.tenant.upsert({
    where: { slug: 'comercial-e2e' },
    update: {},
    create: {
      slug: 'comercial-e2e',
      name: 'Comercial E2E',
      plan: { connect: { code: 'STARTER' } },
    },
  });

  const comercialE2EUser = await prisma.user.upsert({
    where: { email: 'owner@comercial-e2e.smartatende.local' },
    update: { passwordHash: await hashPassword('Demo1234'), emailVerifiedAt: new Date() },
    create: {
      email: 'owner@comercial-e2e.smartatende.local',
      name: 'Dono do Comercial E2E',
      passwordHash: await hashPassword('Demo1234'),
      emailVerifiedAt: new Date(),
    },
  });

  await prisma.userTenant.upsert({
    where: {
      userId_tenantId: { userId: comercialE2EUser.id, tenantId: comercialE2ETenant.id },
    },
    update: {},
    create: { userId: comercialE2EUser.id, tenantId: comercialE2ETenant.id, role: 'OWNER' },
  });

  await prisma.subscription.upsert({
    where: { tenantId: comercialE2ETenant.id },
    update: {},
    create: {
      tenantId: comercialE2ETenant.id,
      planId: starterPlan.id,
      status: 'ACTIVE',
      currentPeriodStart: new Date(),
      currentPeriodEnd: new Date(Date.now() + 30 * DAY_MS),
    },
  });

  // CompanyConfig COMPLETE: o modal da empresa só auto-abre em
  // NOT_CONFIGURED e deixaria o painel inerte (Base UI) para o spec —
  // o caminho do modal tem cobertura própria (settings.spec).
  await prisma.companyConfig.upsert({
    where: { tenantId: comercialE2ETenant.id },
    update: {},
    create: {
      tenantId: comercialE2ETenant.id,
      status: 'COMPLETE',
      segment: 'Testes',
      completedAt: new Date(),
    },
  });

  // Tenant dedicado ao e2e da agenda com profissionais (Feature 5): o spec
  // cria profissionais/bloqueios/agendamentos REAIS e o resíduo não pode
  // contaminar a demo — o STARTER dá limite de 2 profissionais ativos.
  const agendaE2ETenant = await prisma.tenant.upsert({
    where: { slug: 'agenda-e2e' },
    update: {},
    create: {
      slug: 'agenda-e2e',
      name: 'Agenda E2E',
      plan: { connect: { code: 'STARTER' } },
    },
  });

  const agendaE2EUser = await prisma.user.upsert({
    where: { email: 'owner@agenda-e2e.smartatende.local' },
    update: { passwordHash: await hashPassword('Demo1234'), emailVerifiedAt: new Date() },
    create: {
      email: 'owner@agenda-e2e.smartatende.local',
      name: 'Dono da Agenda E2E',
      passwordHash: await hashPassword('Demo1234'),
      emailVerifiedAt: new Date(),
    },
  });

  await prisma.userTenant.upsert({
    where: {
      userId_tenantId: { userId: agendaE2EUser.id, tenantId: agendaE2ETenant.id },
    },
    update: {},
    create: { userId: agendaE2EUser.id, tenantId: agendaE2ETenant.id, role: 'OWNER' },
  });

  await prisma.subscription.upsert({
    where: { tenantId: agendaE2ETenant.id },
    update: {},
    create: {
      tenantId: agendaE2ETenant.id,
      planId: starterPlan.id,
      status: 'ACTIVE',
      currentPeriodStart: new Date(),
      currentPeriodEnd: new Date(Date.now() + 30 * DAY_MS),
    },
  });

  // Configuração obrigatória COMPLETA dos tenants dedicados de e2e (o
  // modal nunca abre sozinho neles — ver seedE2ECompanyConfig). Os specs
  // limpam SÓ itens com prefixo próprio, então estes pré-requisitos
  // mínimos sobrevivem aos beforeEach.
  await seedE2ECompanyConfig(campaignsE2ETenant.id, campaignsE2EUser.id, {
    segment: 'Agência de marketing',
    description: 'Tenant dedicado ao e2e de campanhas de WhatsApp.',
  });
  await seedE2ECompanyConfig(agendaE2ETenant.id, agendaE2EUser.id, {
    segment: 'Odontologia',
    description: 'Tenant dedicado ao e2e da agenda com profissionais.',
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
  await seedE2ECompanyConfig(demoTenant.id, demoUser.id, {
    segment: 'Odontologia',
    description: 'Clínica odontológica fictícia do ambiente de desenvolvimento.',
  });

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
