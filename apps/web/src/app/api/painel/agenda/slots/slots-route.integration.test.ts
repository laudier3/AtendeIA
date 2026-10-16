/**
 * GET /api/painel/agenda/slots — banco REAL (Redis incluso para o rate
 * limit), sem rede. Sessão mockada por tenant; prova: 401 sem sessão,
 * validação de parâmetros, slots do próprio tenant com QUEM atende,
 * filtro por profissional e anti-IDOR (serviço/profissional de outro
 * tenant → 400, nunca dados).
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres + Redis).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const authMock = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock('@/lib/auth', () => authMock);

import { NextRequest } from 'next/server';
import { prisma } from '@smartatende/database';
import { GET } from '@/app/api/painel/agenda/slots/route';

const runId = randomUUID().slice(0, 8);
const tenantIds: string[] = [];

let tenantA = '';
let tenantB = '';
let serviceAId = '';
let serviceBId = '';
let professionalAId = '';
let professionalBId = '';

// 2030-01-07 é segunda-feira — data futura fixa.
const MONDAY = '2030-01-07';

function sessionFixture(tenantId: string) {
  return {
    id: `user-${runId}`,
    name: 'User Teste',
    email: `slots-${runId}@teste.local`,
    tenant: {
      id: tenantId,
      slug: `slots-route-${runId}`,
      name: 'Slots Route Tenant',
      role: 'OWNER',
      plan: { code: 'STARTER', name: 'Starter', priceCents: 9900, limits: {} },
    },
  };
}

function getRequest(search: string): NextRequest {
  return new NextRequest(`http://localhost/api/painel/agenda/slots${search}`);
}

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });

  const a = await prisma.tenant.create({
    data: { slug: `slots-route-a-${runId}`, name: 'Slots Route A', planId: starter.id },
  });
  tenantA = a.id;
  tenantIds.push(a.id);
  const b = await prisma.tenant.create({
    data: { slug: `slots-route-b-${runId}`, name: 'Slots Route B', planId: starter.id },
  });
  tenantB = b.id;
  tenantIds.push(b.id);

  const professionalA = await prisma.professional.create({
    data: { tenantId: tenantA, name: 'Dra. Rota A', role: 'Dentista' },
  });
  professionalAId = professionalA.id;
  const professionalB = await prisma.professional.create({
    data: { tenantId: tenantB, name: 'Dra. Rota B', role: 'Dentista' },
  });
  professionalBId = professionalB.id;

  await prisma.availabilityWindow.createMany({
    data: [
      {
        tenantId: tenantA,
        professionalId: professionalA.id,
        dayOfWeek: 1,
        startMinutes: 480,
        endMinutes: 600,
      },
      {
        tenantId: tenantB,
        professionalId: professionalB.id,
        dayOfWeek: 1,
        startMinutes: 480,
        endMinutes: 540,
      },
    ],
  });

  const serviceA = await prisma.service.create({
    data: { tenantId: tenantA, name: 'Rota Serviço A' },
  });
  serviceAId = serviceA.id;
  const serviceB = await prisma.service.create({
    data: { tenantId: tenantB, name: 'Rota Serviço B' },
  });
  serviceBId = serviceB.id;
});

beforeEach(() => {
  authMock.getCurrentUser.mockReset();
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
  await prisma.$disconnect();
});

describe('GET /api/painel/agenda/slots', () => {
  it('sem sessão → 401', async () => {
    authMock.getCurrentUser.mockResolvedValue(null);
    expect((await GET(getRequest(`?date=${MONDAY}`))).status).toBe(401);
  });

  it('parâmetros inválidos → 400 (data impossível ou sem data)', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantA));
    expect((await GET(getRequest(''))).status).toBe(400);
    expect((await GET(getRequest('?date=2026-02-30'))).status).toBe(400);
  });

  it('devolve os slots da data com QUEM atende em cada um (próprio tenant)', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantA));
    const response = await GET(getRequest(`?date=${MONDAY}`));
    expect(response.status).toBe(200);
    const json = (await response.json()) as {
      date: string;
      slots: { time: string; professionals: { id: string; name: string }[] }[];
    };
    expect(json.date).toBe(MONDAY);
    expect(json.slots.map((slot) => slot.time)).toContain('08:00');
    const eight = json.slots.find((slot) => slot.time === '08:00');
    expect(eight?.professionals).toEqual([{ id: professionalAId, name: 'Dra. Rota A' }]);
    // Profissional do B nunca aparece na resposta do A.
    for (const slot of json.slots) {
      for (const professional of slot.professionals) {
        expect(professional.id).not.toBe(professionalBId);
      }
    }
  });

  it('professionalId do próprio tenant restringe os slots a ele', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantA));
    const response = await GET(getRequest(`?date=${MONDAY}&professionalId=${professionalAId}`));
    expect(response.status).toBe(200);
    const json = (await response.json()) as { slots: { time: string }[] };
    // Janela da Dra. Rota A: 08:00–10:00 → último slot 09:30.
    expect(json.slots.map((slot) => slot.time)).toContain('09:30');
    expect(json.slots.map((slot) => slot.time)).not.toContain('10:00');
  });

  it('anti-IDOR: profissional de OUTRO tenant → 400, sem vazar dados', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantA));
    const response = await GET(getRequest(`?date=${MONDAY}&professionalId=${professionalBId}`));
    expect(response.status).toBe(400);
    const json = (await response.json()) as { error: string; slots?: unknown };
    expect(json.error).toBe('Profissional inválido.');
    expect(json.slots).toBeUndefined();
  });

  it('anti-IDOR: serviço de OUTRO tenant → 400', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantA));
    const response = await GET(getRequest(`?date=${MONDAY}&serviceId=${serviceBId}`));
    expect(response.status).toBe(400);
  });

  it('serviceId do próprio tenant filtra (serviço sem vínculo no profissional não restringe)', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantA));
    const response = await GET(getRequest(`?date=${MONDAY}&serviceId=${serviceAId}`));
    expect(response.status).toBe(200);
    const json = (await response.json()) as { slots: { time: string }[] };
    // Dra. Rota A não tem serviços vinculados → atende tudo (mesma regra
    // do agendamento: vínculo só restringe quando existe).
    expect(json.slots.length).toBeGreaterThan(0);
  });
});
