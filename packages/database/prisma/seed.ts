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

  console.log('Seed concluído: 3 planos, tenant "demo" e usuário OWNER criados.');
}

main()
  .catch((error: unknown) => {
    console.error('Falha no seed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
