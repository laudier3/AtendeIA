import { describe, expect, it, vi } from 'vitest';

import {
  claimToken,
  generateEmailToken,
  hashToken,
  isExpired,
  type TokenDelegate,
} from '@/lib/email/tokens';

const FUTURE = new Date(Date.now() + 60_000);
const PAST = new Date(Date.now() - 60_000);

function makeDelegate(
  row: {
    userId: string;
    usedAt: Date | null;
    expiresAt: Date;
  } | null,
): TokenDelegate {
  return {
    findUnique: vi.fn().mockResolvedValue(row),
    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
  };
}

describe('hashToken', () => {
  it('gera sha256 hex determinístico (mesmo esquema das sessões)', () => {
    expect(hashToken('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});

describe('generateEmailToken', () => {
  it('gera tokens url-safe e únicos', () => {
    const a = generateEmailToken();
    const b = generateEmailToken();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toContain('/');
    expect(a).not.toContain('+');
  });
});

describe('isExpired', () => {
  it('compara agora >= expiresAt', () => {
    expect(isExpired(PAST)).toBe(true);
    expect(isExpired(FUTURE)).toBe(false);
    const now = new Date();
    expect(isExpired(new Date(now.getTime()), now)).toBe(true);
  });
});

describe('claimToken', () => {
  it('consome token válido e devolve o userId', async () => {
    const delegate = makeDelegate({ userId: 'user-1', usedAt: null, expiresAt: FUTURE });
    await expect(claimToken(delegate, 'hash-x')).resolves.toBe('user-1');
    const update = delegate.updateMany as ReturnType<typeof vi.fn>;
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0]![0]).toMatchObject({
      where: { tokenHash: 'hash-x', usedAt: null },
      data: { usedAt: expect.any(Date) },
    });
  });

  it('devolve null para token inexistente, expirado ou já usado', async () => {
    await expect(claimToken(makeDelegate(null), 'hash-x')).resolves.toBeNull();

    await expect(
      claimToken(makeDelegate({ userId: 'u', usedAt: null, expiresAt: PAST }), 'hash-x'),
    ).resolves.toBeNull();

    await expect(
      claimToken(makeDelegate({ userId: 'u', usedAt: PAST, expiresAt: FUTURE }), 'hash-x'),
    ).resolves.toBeNull();
  });

  it('devolve null quando perde a corrida do updateMany (count 0)', async () => {
    const delegate = makeDelegate({ userId: 'u', usedAt: null, expiresAt: FUTURE });
    (delegate.updateMany as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0 });
    await expect(claimToken(delegate, 'hash-x')).resolves.toBeNull();
  });

  it('não tenta updateMany quando o token já não serve', async () => {
    const delegate = makeDelegate(null);
    await claimToken(delegate, 'hash-x');
    expect(delegate.updateMany).not.toHaveBeenCalled();
  });
});
