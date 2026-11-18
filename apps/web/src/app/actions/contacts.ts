'use server';

import { revalidatePath } from 'next/cache';
import { parse } from 'csv-parse/sync';
import { extractText } from 'unpdf';
import { prisma } from '@smartatende/database';
import {
  contactCreateSchema,
  contactProfileSchema,
  contactUpdateSchema,
  type ContactFieldsInput,
  type ContactUpdateInput,
} from '@smartatende/validation';

import { getCurrentUser } from '@/lib/auth';
import { generateContactProfile, normalizeContactPhone } from '@/lib/contacts';
import { transitionContactStage } from '@/lib/commercial/stages';

/**
 * Server Actions do CRM de contatos (Fase 9). Tenant SEMPRE da sessão —
 * o client nunca informa escopo (anti-IDOR). Telefone único por tenant
 * (P2002 → mensagem amigável, nunca erro cru). Imports diretos com
 * relatório por linha (telefone único torna o re-import idempotente).
 */

export type ImportReport = {
  created: number;
  skipped: number;
  errors: Array<{ line: number; reason: string }>;
};

export type ContactFormState = {
  errors?: Record<string, string[]>;
  message?: string;
  /** true = mensagem de sucesso (o form escolhe o tom do banner). */
  ok?: boolean;
  report?: ImportReport;
};

const GENERIC_ERROR = 'Não foi possível salvar. Tente novamente em instantes.';
const PHONE_TAKEN = 'Já existe um contato com este telefone.';

function isUniqueError(error: unknown): boolean {
  return (error as { code?: string }).code === 'P2002';
}

/** Campos do formulário (name/email/phone/type/notes) validados + telefone normalizado. */
type ParseResult<T> = { ok: true; data: T } | { ok: false; state: ContactFormState };
function parseContactFields(
  formData: FormData,
  schema: typeof contactUpdateSchema,
): ParseResult<ContactUpdateInput>;
function parseContactFields(
  formData: FormData,
  schema: typeof contactCreateSchema,
): ParseResult<ContactFieldsInput>;
function parseContactFields(
  formData: FormData,
  schema: typeof contactCreateSchema | typeof contactUpdateSchema,
): ParseResult<ContactFieldsInput | ContactUpdateInput> {
  const parsed = schema.safeParse({
    name: formData.get('name'),
    email: formData.get('email'),
    phone: formData.get('phone'),
    type: formData.get('type'),
    notes: formData.get('notes') || undefined,
    ...(schema === contactUpdateSchema ? { contactId: formData.get('contactId') } : {}),
  });
  if (!parsed.success) {
    return { ok: false, state: { errors: parsed.error.flatten().fieldErrors } };
  }
  return { ok: true, data: parsed.data };
}

/** Telefone normalizado para o formato do banco (só dígitos); vazio → null. */
function resolvePhone(
  raw: string,
): { ok: true; phone: string | null } | { ok: false; error: string } {
  if (raw === '') return { ok: true, phone: null };
  const digits = normalizeContactPhone(raw);
  if (digits.length < 10 || digits.length > 13) {
    return { ok: false, error: 'Telefone inválido — use DDD + número (ex.: (11) 99999-8888).' };
  }
  return { ok: true, phone: digits };
}

export async function createContactAction(
  _prevState: ContactFormState,
  formData: FormData,
): Promise<ContactFormState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };

  const parsed = parseContactFields(formData, contactCreateSchema);
  if (!parsed.ok) return parsed.state;

  const resolved = resolvePhone(parsed.data.phone);
  if (!resolved.ok) return { errors: { phone: [resolved.error] } };

  try {
    const contact = await prisma.contact.create({
      data: {
        tenantId: user.tenant.id,
        name: parsed.data.name,
        email: parsed.data.email === '' ? null : parsed.data.email,
        phone: resolved.phone,
        type: parsed.data.type,
        source: 'MANUAL',
        notes: parsed.data.notes ?? null,
      },
    });
    await prisma.auditLog.create({
      data: {
        action: 'contact.created',
        userId: user.id,
        tenantId: user.tenant.id,
        metadata: { contactId: contact.id },
      },
    });
  } catch (error) {
    if (isUniqueError(error)) return { errors: { phone: [PHONE_TAKEN] } };
    throw error;
  }

  revalidatePath('/painel/leads');
  return { ok: true, message: 'Contato adicionado.' };
}

export async function updateContactAction(
  _prevState: ContactFormState,
  formData: FormData,
): Promise<ContactFormState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };

  const parsed = parseContactFields(formData, contactUpdateSchema);
  if (!parsed.ok) return parsed.state;

  // Posse revalidada no servidor (nunca confiar no id do client).
  const existing = await prisma.contact.findFirst({
    where: { id: parsed.data.contactId, tenantId: user.tenant.id },
    select: { id: true },
  });
  if (!existing) return { message: 'Contato não encontrado.' };

  const resolved = resolvePhone(parsed.data.phone);
  if (!resolved.ok) return { errors: { phone: [resolved.error] } };

  try {
    await prisma.contact.update({
      where: { id: existing.id },
      data: {
        name: parsed.data.name,
        email: parsed.data.email === '' ? null : parsed.data.email,
        phone: resolved.phone,
        type: parsed.data.type,
        notes: parsed.data.notes ?? null,
      },
    });
    // Sincroniza a etapa comercial com o tipo editado manualmente
    // (Inteligência Comercial): virar Cliente na mão promove a etapa;
    // voltar a Lead rebaixa CLIENTE → INTERESTED (auditado no histórico).
    if (parsed.data.type === 'CLIENT') {
      await transitionContactStage({
        tenantId: user.tenant.id,
        contactId: existing.id,
        toStage: 'CLIENT',
        reason: 'manual:type_changed',
        actor: user.id,
      });
    } else {
      const current = await prisma.contact.findUnique({
        where: { id: existing.id },
        select: { commercialStage: true },
      });
      if (current?.commercialStage === 'CLIENT') {
        await transitionContactStage({
          tenantId: user.tenant.id,
          contactId: existing.id,
          toStage: 'INTERESTED',
          reason: 'manual:type_changed',
          actor: user.id,
        });
      }
    }
    await prisma.auditLog.create({
      data: {
        action: 'contact.updated',
        userId: user.id,
        tenantId: user.tenant.id,
        metadata: { contactId: existing.id },
      },
    });
  } catch (error) {
    if (isUniqueError(error)) return { errors: { phone: [PHONE_TAKEN] } };
    throw error;
  }

  revalidatePath('/painel/leads');
  revalidatePath(`/painel/leads/${existing.id}`);
  return { ok: true, message: 'Contato atualizado.' };
}

export async function generateContactProfileAction(
  _prevState: ContactFormState,
  formData: FormData,
): Promise<ContactFormState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };

  const parsed = contactProfileSchema.safeParse({ contactId: formData.get('contactId') });
  if (!parsed.success) return { message: 'Contato inválido.' };

  const existing = await prisma.contact.findFirst({
    where: { id: parsed.data.contactId, tenantId: user.tenant.id },
    select: { id: true },
  });
  if (!existing) return { message: 'Contato não encontrado.' };

  try {
    await generateContactProfile(user.tenant.id, existing.id);
  } catch (error) {
    if (error instanceof Error) return { message: error.message };
    console.error('[contacts] falha na geração de perfil:', error);
    return { message: GENERIC_ERROR };
  }

  await prisma.auditLog.create({
    data: {
      action: 'contact.profile_generated',
      userId: user.id,
      tenantId: user.tenant.id,
      metadata: { contactId: existing.id },
    },
  });
  revalidatePath(`/painel/leads/${existing.id}`);
  return { ok: true, message: 'Perfil gerado com IA.' };
}

// ─── Importação ───────────────────────────────────────────────────

const CSV_MAX_BYTES = 5 * 1024 * 1024;
const PDF_MAX_BYTES = 10 * 1024 * 1024;
const IMPORT_MAX_ROWS = 1000;

/** Cabeçalho sem case/acento ("Telefone" → "telefone"). */
function normalizeHeader(value: string): string {
  return value.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[\s-]/g, '');
}

const NAME_HEADERS = new Set(['nome', 'name', 'cliente']);
const PHONE_HEADERS = new Set(['telefone', 'phone', 'whatsapp', 'celular', 'fone']);
const EMAIL_HEADERS = new Set(['email', 'mail']);

type ParsedContact = { name: string; phone: string; email: string; type: 'LEAD' | 'CLIENT' };

/** Linha crua do CSV → contato (ou null quando sem telefone válido). */
function rowToContact(
  row: Record<string, string>,
  headers: string[],
  lineNumber: number,
): { contact: ParsedContact | null; error?: string } {
  const get = (candidates: Set<string>): string => {
    const header = headers.find((item) => candidates.has(item));
    return header ? (row[header] ?? '').trim() : '';
  };
  const name = get(NAME_HEADERS).slice(0, 120);
  const rawPhone = get(PHONE_HEADERS);
  const email = get(EMAIL_HEADERS).toLowerCase().slice(0, 254);
  const type = get(new Set(['tipo', 'type'])).toLowerCase();

  if (name === '') return { contact: null, error: `linha ${lineNumber}: sem nome` };
  const digits = normalizeContactPhone(rawPhone);
  if (digits.length < 10 || digits.length > 13) {
    return { contact: null, error: `linha ${lineNumber}: telefone inválido ("${rawPhone}")` };
  }
  return {
    contact: {
      name,
      phone: digits,
      email,
      type: type === 'cliente' || type === 'client' ? 'CLIENT' : 'LEAD',
    },
  };
}

/** Insere contatos já deduplicados; telefones existentes são pulados. */
async function persistImportedContacts(
  tenantId: string,
  contacts: ParsedContact[],
): Promise<{ created: number; skipped: number }> {
  const phones = contacts.map((contact) => contact.phone);
  const existing = await prisma.contact.findMany({
    where: { tenantId, phone: { in: phones } },
    select: { phone: true },
  });
  const taken = new Set(existing.map((contact) => contact.phone));

  const fresh = contacts.filter((contact) => !taken.has(contact.phone));
  if (fresh.length > 0) {
    await prisma.contact.createMany({
      data: fresh.map((contact) => ({ tenantId, ...contact, source: 'IMPORT' })),
    });
  }
  return { created: fresh.length, skipped: contacts.length - fresh.length };
}

export async function importContactsCsvAction(
  _prevState: ContactFormState,
  formData: FormData,
): Promise<ContactFormState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };

  const file = formData.get('file');
  if (!(file instanceof File) || file.size === 0) return { message: 'Envie um arquivo CSV.' };
  if (file.size > CSV_MAX_BYTES) return { message: 'Arquivo CSV muito grande (máximo 5MB).' };

  let rows: Array<Record<string, string>>;
  let headers: string[];
  try {
    const text = await file.text();
    const parsed = parse(text, {
      bom: true,
      skip_empty_lines: true,
      relax_column_count: true,
    }) as unknown as string[][];
    const headerRow = parsed[0];
    if (parsed.length < 2 || headerRow === undefined) {
      return { message: 'O CSV precisa de cabeçalho + pelo menos uma linha.' };
    }
    headers = headerRow.map(normalizeHeader);
    const data = parsed.slice(1, IMPORT_MAX_ROWS + 1);
    rows = data.map((row) => {
      const record: Record<string, string> = {};
      headers.forEach((header, index) => {
        record[header] = row[index] ?? '';
      });
      return record;
    });
    if (parsed.length - 1 > IMPORT_MAX_ROWS) {
      return { message: `Arquivo com mais de ${IMPORT_MAX_ROWS} linhas — importe em lotes.` };
    }
  } catch {
    return { message: 'Não foi possível ler o CSV. Confira o formato do arquivo.' };
  }

  if (!headers.some((header) => PHONE_HEADERS.has(header))) {
    return {
      message:
        'Coluna de telefone não encontrada — use cabeçalhos como "telefone", "phone" ou "whatsapp".',
    };
  }

  const report: ImportReport = { created: 0, skipped: 0, errors: [] };
  const parsedContacts: ParsedContact[] = [];
  const seen = new Set<string>();
  rows.forEach((row, index) => {
    const lineNumber = index + 2; // 1 = cabeçalho
    const { contact, error } = rowToContact(row, headers, lineNumber);
    if (error) {
      report.errors.push({ line: lineNumber, reason: error });
      return;
    }
    if (!contact) return;
    if (seen.has(contact.phone)) {
      report.errors.push({
        line: lineNumber,
        reason: `telefone duplicado no arquivo ("${contact.phone}")`,
      });
      return;
    }
    seen.add(contact.phone);
    parsedContacts.push(contact);
  });

  const persisted = await persistImportedContacts(user.tenant.id, parsedContacts);
  report.created = persisted.created;
  report.skipped = persisted.skipped;

  await prisma.auditLog.create({
    data: {
      action: 'contact.import_csv',
      userId: user.id,
      tenantId: user.tenant.id,
      metadata: { created: persisted.created, skipped: persisted.skipped },
    },
  });
  revalidatePath('/painel/leads');
  return { ok: true, report, message: 'Importação concluída.' };
}

// Extração heurística do PDF (best-effort — rotulado como tal na UI).
const PHONE_RE =
  /(?:(?:\+|00)?55[\s.-]?)?(?:\(?0?[1-9]{2}\)?[\s.-]?)?(?:9?[0-9]{4}[\s.-]?[0-9]{4})/g;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

export async function importContactsPdfAction(
  _prevState: ContactFormState,
  formData: FormData,
): Promise<ContactFormState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };

  const file = formData.get('file');
  if (!(file instanceof File) || file.size === 0) return { message: 'Envie um arquivo PDF.' };
  if (file.size > PDF_MAX_BYTES) return { message: 'Arquivo PDF muito grande (máximo 10MB).' };

  const buffer = Buffer.from(await file.arrayBuffer());
  if (buffer.subarray(0, 4).toString('latin1') !== '%PDF') {
    return { message: 'O arquivo não é um PDF válido.' };
  }

  let text: string;
  try {
    const result = await extractText(new Uint8Array(buffer), { mergePages: true });
    text = result.text;
  } catch {
    return {
      message: 'Não foi possível extrair texto do PDF. Envie um PDF com texto (não escaneado).',
    };
  }

  // Contatos = blocos de texto com telefone e/ou e-mail; o nome é a
  // linha imediatamente anterior ao primeiro match do bloco.
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const found = new Map<string, ParsedContact>();
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? '';
    const phones = line.match(PHONE_RE) ?? [];
    const emails = line.match(EMAIL_RE) ?? [];
    if (phones.length === 0 && emails.length === 0) continue;

    const phone = normalizeContactPhone(phones[0] ?? '');
    const email = (emails[0] ?? '').toLowerCase();
    if (phone.length < 10 || phone.length > 13) continue;

    // Nome: linha anterior sem dígitos em excesso (heurística).
    const candidate = index > 0 ? (lines[index - 1] ?? '') : '';
    const name =
      candidate.length > 0 && candidate.length <= 80 && !/\d{4,}/.test(candidate)
        ? candidate
        : `Contato ${found.size + 1}`;
    if (!found.has(phone))
      found.set(phone, { name: name.slice(0, 120), phone, email, type: 'LEAD' });
  }

  if (found.size === 0) {
    return {
      message: 'Nenhum telefone encontrado no PDF. Confira se o arquivo contém contatos em texto.',
    };
  }

  const persisted = await persistImportedContacts(user.tenant.id, [...found.values()]);
  await prisma.auditLog.create({
    data: {
      action: 'contact.import_pdf',
      userId: user.id,
      tenantId: user.tenant.id,
      metadata: { created: persisted.created, skipped: persisted.skipped },
    },
  });
  revalidatePath('/painel/leads');
  return {
    ok: true,
    report: { created: persisted.created, skipped: persisted.skipped, errors: [] },
    message: 'Importação concluída.',
  };
}
