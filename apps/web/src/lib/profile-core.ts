// ─── Dados do perfil do usuário (server-only) ─────────────────────
// A mutação é SEMPRE pelo userId da sessão — o id nunca vem do client
// (anti-IDOR estrutural). Campos vazios viram null (o banco não guarda
// '' para dados opcionais); documento/telefone/CEP ficam em dígitos
// (a máscara é responsabilidade do client).

import 'server-only';

import { prisma } from '@smartatende/database';
import type { UpdateProfileInput } from '@smartatende/validation';

export type ProfileView = {
  name: string;
  email: string;
  avatarUrl: string | null;
  phone: string | null;
  documentType: 'CPF' | 'CNPJ' | null;
  document: string | null;
  zipCode: string | null;
  address: string | null;
  addressNumber: string | null;
  complement: string | null;
  neighborhood: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  /** Vincular Google usa o googleId — o sub NUNCA sai daqui. */
  googleLinked: boolean;
};

/** Perfil completo do usuário (nunca expõe googleId/sub). */
export async function getProfileView(userId: string): Promise<ProfileView | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      name: true,
      email: true,
      avatarUrl: true,
      phone: true,
      documentType: true,
      document: true,
      zipCode: true,
      address: true,
      addressNumber: true,
      complement: true,
      neighborhood: true,
      city: true,
      state: true,
      country: true,
      googleId: true,
    },
  });
  if (!user) return null;
  // O sub é NUNCA devolvido — nem em runtime (o spread acima o copiaria).
  const { googleId, ...rest } = user;
  return { ...rest, googleLinked: googleId !== null };
}

function emptyToNull(value: string): string | null {
  return value === '' ? null : value;
}

/** Atualiza o perfil (validação Zod já feita na borda da action). */
export async function updateProfile(userId: string, input: UpdateProfileInput): Promise<void> {
  await prisma.user.update({
    where: { id: userId },
    data: {
      name: input.name,
      phone: emptyToNull(input.phone),
      documentType: input.documentType === '' ? null : input.documentType,
      document: emptyToNull(input.document),
      zipCode: emptyToNull(input.zipCode),
      address: emptyToNull(input.address),
      addressNumber: emptyToNull(input.addressNumber),
      complement: emptyToNull(input.complement),
      neighborhood: emptyToNull(input.neighborhood),
      city: emptyToNull(input.city),
      state: emptyToNull(input.state),
      country: emptyToNull(input.country),
    },
  });
}
