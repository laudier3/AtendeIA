import { expect, test } from '@playwright/test';

test('GET /api/health responde ok com headers de segurança', async ({ request }) => {
  const response = await request.get('/api/health');
  expect(response.ok()).toBeTruthy();

  const body = await response.json();
  expect(body).toMatchObject({ status: 'ok', service: 'smartatende-web' });

  const headers = response.headers();
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['x-frame-options']).toBe('DENY');
  expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
  expect(headers['content-security-policy']).toContain("default-src 'self'");
});

test('GET /api/ready confere banco e redis reais', async ({ request }) => {
  const response = await request.get('/api/ready');
  expect(response.ok()).toBeTruthy();

  const body = await response.json();
  expect(body.status).toBe('ok');
  expect(body.checks).toMatchObject({ database: true, redis: true });
});
