'use client';

import { useActionState, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Badge, Button } from '@smartatende/ui';
import { CheckCircle2, Link2, Loader2, Trash2, UserRound } from 'lucide-react';

import {
  maskBrPhone,
  maskCep,
  maskCnpj,
  maskCpf,
  maskCpfOrCnpj,
  onlyDigits,
} from '@smartatende/validation';

import {
  removeAvatarAction,
  updateProfileAction,
  uploadAvatarAction,
  type AvatarState,
  type ProfileState,
} from '@/app/actions/profile';
import type { ProfileView } from '@/lib/profile-core';

/**
 * Formulário "Meu perfil" (Configurações). Server Actions com validação
 * Zod no servidor (o client só aplica máscaras e envia dígitos puros —
 * o servidor remove máscara de novo, nunca confia). CEP consulta a rota
 * interna /api/cep (proxy da ViaCEP) só quando completo (8 dígitos) e
 * nunca salva nada sozinho — persistir é sempre o botão "Salvar".
 * E-mail é somente leitura de propósito (troca exigiria re-verificação
 * — fluxo que não existe; limitação documentada).
 */

const inputClass =
  'h-10 w-full rounded-lg border border-border bg-input/40 px-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-ring focus:ring-3 focus:ring-ring/30 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20';

function FieldError({ errors }: { errors: string[] | undefined }) {
  if (!errors || errors.length === 0) return null;
  return <p className="text-xs text-destructive">{errors[0]}</p>;
}

function Field({
  id,
  label,
  children,
  className,
}: {
  id: string;
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`flex flex-col gap-1.5 ${className ?? ''}`}>
      <label htmlFor={id} className="text-sm font-medium text-foreground">
        {label}
      </label>
      {children}
    </div>
  );
}

export function ProfileForm({
  profile,
  role,
  googleAvailable,
}: {
  profile: ProfileView;
  role: string;
  googleAvailable: boolean;
}) {
  // ── Campos controlados (máscaras vivem aqui; o banco só vê dígitos) ──
  const [name, setName] = useState(profile.name);
  const [phone, setPhone] = useState(profile.phone ? maskBrPhone(profile.phone) : '');
  const [documentType, setDocumentType] = useState<'CPF' | 'CNPJ' | ''>(profile.documentType ?? '');
  const [document, setDocument] = useState(
    profile.document
      ? profile.documentType === 'CPF'
        ? maskCpf(profile.document)
        : maskCnpj(profile.document)
      : '',
  );
  const [zipCode, setZipCode] = useState(profile.zipCode ? maskCep(profile.zipCode) : '');
  const [address, setAddress] = useState(profile.address ?? '');
  const [addressNumber, setAddressNumber] = useState(profile.addressNumber ?? '');
  const [complement, setComplement] = useState(profile.complement ?? '');
  const [neighborhood, setNeighborhood] = useState(profile.neighborhood ?? '');
  const [city, setCity] = useState(profile.city ?? '');
  const [state, setState] = useState(profile.state ?? '');
  const [country, setCountry] = useState(profile.country ?? '');

  // ── CEP automático: só consulta com 8 dígitos, uma vez por CEP ──
  const [cepLoading, setCepLoading] = useState(false);
  const [cepError, setCepError] = useState<string | null>(null);
  const lastCepRef = useRef<string>('');

  const [profileState, profileAction, profilePending] = useActionState<ProfileState, FormData>(
    updateProfileAction,
    {},
  );
  const [avatarState, avatarAction, avatarPending] = useActionState<AvatarState, FormData>(
    uploadAvatarAction,
    {},
  );
  const [removeState, removeAction, removePending] = useActionState<AvatarState, FormData>(
    removeAvatarAction,
    {},
  );
  const fileInputRef = useRef<HTMLInputElement>(null);

  function handleDocumentType(next: 'CPF' | 'CNPJ' | '') {
    setDocumentType(next);
    const digits = onlyDigits(document);
    if (digits.length === 0) return;
    if (next === 'CPF') setDocument(maskCpf(digits));
    else if (next === 'CNPJ') setDocument(maskCnpj(digits));
    else setDocument(maskCpfOrCnpj(digits));
  }

  function handleDocument(next: string) {
    const digits = onlyDigits(next);
    setDocument(maskCpfOrCnpj(digits));
    // Detecção automática do tipo enquanto o usuário digita (spec §5):
    // 11 → CPF, 14 → CNPJ — só sugere quando nada foi escolhido ainda.
    if (documentType === '' && digits.length === 11) setDocumentType('CPF');
    else if (documentType === '' && digits.length === 14) setDocumentType('CNPJ');
  }

  async function handleZipCode(next: string) {
    const masked = maskCep(next);
    setZipCode(masked);
    setCepError(null);
    const digits = onlyDigits(next);
    if (digits.length !== 8 || lastCepRef.current === digits) return;
    lastCepRef.current = digits;
    setCepLoading(true);
    try {
      const response = await fetch(`/api/cep/${digits}`, { cache: 'no-store' });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { message?: string } | null;
        setCepError(payload?.message ?? 'Não foi possível consultar o CEP agora.');
        return;
      }
      const data = (await response.json()) as {
        address?: string;
        neighborhood?: string;
        city?: string;
        state?: string;
      };
      // Preenche os campos — o usuário pode editar tudo depois; nada é
      // salvo até o "Salvar alterações" (persistir é sempre explícito).
      setAddress(data.address ?? '');
      setNeighborhood(data.neighborhood ?? '');
      setCity(data.city ?? '');
      setState((data.state ?? '').toUpperCase());
    } catch {
      setCepError('Não foi possível consultar o CEP agora.');
    } finally {
      setCepLoading(false);
    }
  }

  const initials = profile.name
    .split(' ')
    .map((part) => part[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();

  const avatarMessage = avatarState.message ?? removeState.message;

  return (
    <div className="space-y-6">
      {/* ── Foto de perfil ── */}
      <div className="flex flex-wrap items-center gap-5">
        <div className="relative">
          {profile.avatarUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- avatar do usuário em public/, sem otimização necessária
            <img
              src={profile.avatarUrl}
              alt="Sua foto de perfil"
              className="size-20 rounded-full object-cover ring-2 ring-primary/30"
            />
          ) : (
            <span className="flex size-20 items-center justify-center rounded-full bg-primary/12 text-xl font-semibold text-primary ring-2 ring-primary/20">
              <span aria-hidden="true">{initials || <UserRound className="size-8" />}</span>
            </span>
          )}
          {avatarPending ? (
            <span className="absolute inset-0 flex items-center justify-center rounded-full bg-black/50">
              <Loader2 className="size-6 animate-spin text-primary" aria-label="Enviando foto…" />
            </span>
          ) : null}
        </div>

        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <form action={avatarAction}>
              <input
                ref={fileInputRef}
                id="avatar-upload"
                type="file"
                name="avatar"
                accept="image/jpeg,image/png,image/webp"
                className="sr-only"
                onChange={(event) => {
                  if (event.target.files && event.target.files.length > 0) {
                    event.target.form?.requestSubmit();
                    event.target.value = ''; // permite reenviar o mesmo arquivo
                  }
                }}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={avatarPending}
                onClick={() => fileInputRef.current?.click()}
              >
                {avatarPending ? (
                  <Loader2
                    className="size-3.5 animate-spin"
                    data-icon="inline-start"
                    aria-hidden="true"
                  />
                ) : (
                  <UserRound className="size-3.5" data-icon="inline-start" aria-hidden="true" />
                )}
                {profile.avatarUrl ? 'Trocar foto' : 'Adicionar foto'}
              </Button>
            </form>
            {profile.avatarUrl ? (
              <form action={removeAction}>
                <Button type="submit" variant="ghost" size="sm" disabled={removePending}>
                  <Trash2
                    className="size-3.5 text-destructive"
                    data-icon="inline-start"
                    aria-hidden="true"
                  />
                  Remover foto
                </Button>
              </form>
            ) : null}
          </div>
          {avatarMessage ? (
            <p
              role={(avatarState.ok ?? removeState.ok) ? 'status' : 'alert'}
              className={
                (avatarState.ok ?? removeState.ok)
                  ? 'flex items-center gap-1.5 text-xs text-primary'
                  : 'text-xs text-destructive'
              }
            >
              {(avatarState.ok ?? removeState.ok) ? (
                <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
              ) : null}
              {avatarMessage}
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">JPG, PNG ou WebP — máx. 2 MB.</p>
          )}
        </div>
      </div>

      {/* ── Dados do perfil ── */}
      <form action={profileAction} className="grid gap-4 sm:grid-cols-2" noValidate>
        <Field id="profile-name" label="Nome">
          <input
            id="profile-name"
            name="name"
            type="text"
            value={name}
            onChange={(event) => setName(event.target.value)}
            autoComplete="name"
            aria-invalid={profileState.errors?.name ? true : undefined}
            className={inputClass}
          />
          <FieldError errors={profileState.errors?.name} />
        </Field>

        <Field id="profile-email" label="E-mail">
          <input
            id="profile-email"
            type="email"
            value={profile.email}
            readOnly
            disabled
            title="Para alterar o e-mail, entre em contato com o suporte."
            className={`${inputClass} cursor-not-allowed opacity-60`}
          />
          <p className="text-xs text-muted-foreground">
            O e-mail é sua credencial de acesso — para alterá-lo, fale com o suporte.
          </p>
        </Field>

        <Field id="profile-phone" label="Telefone">
          <input
            id="profile-phone"
            name="phone"
            type="tel"
            inputMode="tel"
            value={phone}
            onChange={(event) => setPhone(maskBrPhone(event.target.value))}
            placeholder="(11) 99999-9999"
            autoComplete="tel-national"
            aria-invalid={profileState.errors?.phone ? true : undefined}
            className={inputClass}
          />
          <FieldError errors={profileState.errors?.phone} />
        </Field>

        <div className="grid grid-cols-[7rem_1fr] gap-3">
          <Field id="profile-document-type" label="Tipo">
            <select
              id="profile-document-type"
              name="documentType"
              value={documentType}
              onChange={(event) => handleDocumentType(event.target.value as 'CPF' | 'CNPJ' | '')}
              aria-invalid={profileState.errors?.documentType ? true : undefined}
              className={inputClass}
            >
              <option value="">—</option>
              <option value="CPF">CPF</option>
              <option value="CNPJ">CNPJ</option>
            </select>
            <FieldError errors={profileState.errors?.documentType} />
          </Field>
          <Field id="profile-document" label="CPF/CNPJ">
            <input
              id="profile-document"
              name="document"
              type="text"
              inputMode="numeric"
              value={document}
              onChange={(event) => handleDocument(event.target.value)}
              placeholder={documentType === 'CNPJ' ? '00.000.000/0000-00' : '000.000.000-00'}
              autoComplete="off"
              aria-invalid={profileState.errors?.document ? true : undefined}
              className={inputClass}
            />
            <FieldError errors={profileState.errors?.document} />
          </Field>
        </div>

        <Field id="profile-zipcode" label="CEP">
          <div className="relative">
            <input
              id="profile-zipcode"
              name="zipCode"
              type="text"
              inputMode="numeric"
              value={zipCode}
              onChange={(event) => void handleZipCode(event.target.value)}
              placeholder="00000-000"
              autoComplete="postal-code"
              aria-invalid={profileState.errors?.zipCode ? true : undefined}
              className={`${inputClass} pr-9`}
            />
            {cepLoading ? (
              <Loader2
                className="absolute right-3 top-1/2 size-4 -translate-y-1/2 animate-spin text-primary"
                aria-label="Consultando CEP…"
              />
            ) : null}
          </div>
          {cepError ? (
            <p className="text-xs text-destructive" role="alert">
              {cepError}
            </p>
          ) : (
            <FieldError errors={profileState.errors?.zipCode} />
          )}
        </Field>

        <Field id="profile-country" label="País">
          <input
            id="profile-country"
            name="country"
            type="text"
            value={country}
            onChange={(event) => setCountry(event.target.value)}
            placeholder="Brasil"
            autoComplete="country-name"
            aria-invalid={profileState.errors?.country ? true : undefined}
            className={inputClass}
          />
          <FieldError errors={profileState.errors?.country} />
        </Field>

        <Field id="profile-address" label="Endereço" className="sm:col-span-2">
          <input
            id="profile-address"
            name="address"
            type="text"
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            placeholder="Rua, avenida, praça…"
            autoComplete="street-address"
            aria-invalid={profileState.errors?.address ? true : undefined}
            className={inputClass}
          />
          <FieldError errors={profileState.errors?.address} />
        </Field>

        <div className="grid grid-cols-[6rem_1fr] gap-3">
          <Field id="profile-address-number" label="Número">
            <input
              id="profile-address-number"
              name="addressNumber"
              type="text"
              value={addressNumber}
              onChange={(event) => setAddressNumber(event.target.value)}
              autoComplete="off"
              aria-invalid={profileState.errors?.addressNumber ? true : undefined}
              className={inputClass}
            />
            <FieldError errors={profileState.errors?.addressNumber} />
          </Field>
          <Field id="profile-complement" label="Complemento">
            <input
              id="profile-complement"
              name="complement"
              type="text"
              value={complement}
              onChange={(event) => setComplement(event.target.value)}
              placeholder="Apto, sala…"
              autoComplete="off"
              aria-invalid={profileState.errors?.complement ? true : undefined}
              className={inputClass}
            />
            <FieldError errors={profileState.errors?.complement} />
          </Field>
        </div>

        <Field id="profile-neighborhood" label="Bairro">
          <input
            id="profile-neighborhood"
            name="neighborhood"
            type="text"
            value={neighborhood}
            onChange={(event) => setNeighborhood(event.target.value)}
            autoComplete="off"
            aria-invalid={profileState.errors?.neighborhood ? true : undefined}
            className={inputClass}
          />
          <FieldError errors={profileState.errors?.neighborhood} />
        </Field>

        <div className="grid grid-cols-[1fr_6rem] gap-3">
          <Field id="profile-city" label="Cidade">
            <input
              id="profile-city"
              name="city"
              type="text"
              value={city}
              onChange={(event) => setCity(event.target.value)}
              autoComplete="address-level2"
              aria-invalid={profileState.errors?.city ? true : undefined}
              className={inputClass}
            />
            <FieldError errors={profileState.errors?.city} />
          </Field>
          <Field id="profile-state" label="UF">
            <input
              id="profile-state"
              name="state"
              type="text"
              value={state}
              onChange={(event) => setState(event.target.value.toUpperCase().slice(0, 2))}
              placeholder="SP"
              maxLength={2}
              autoComplete="address-level1"
              aria-invalid={profileState.errors?.state ? true : undefined}
              className={inputClass}
            />
            <FieldError errors={profileState.errors?.state} />
          </Field>
        </div>

        <div className="flex flex-wrap items-center gap-4 sm:col-span-2">
          <Button type="submit" disabled={profilePending}>
            {profilePending ? 'Salvando…' : 'Salvar alterações'}
          </Button>
          {profileState.message ? (
            <p role="status" className="flex items-center gap-1.5 text-sm text-primary">
              <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
              {profileState.message}
            </p>
          ) : null}
        </div>
      </form>

      {/* ── Conta Google (vínculo opcional) ── */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-background/40 px-4 py-3">
        <div className="flex items-center gap-2">
          <Link2 className="size-4 text-muted-foreground" aria-hidden="true" />
          <p className="text-sm">
            Conta Google{' '}
            <span className="text-muted-foreground">— entre com um clique na próxima vez.</span>
          </p>
        </div>
        {profile.googleLinked ? (
          <Badge className="bg-primary/15 text-primary ring-1 ring-primary/25">
            <CheckCircle2 data-icon="inline-start" className="size-3" aria-hidden="true" />
            Vinculada
          </Badge>
        ) : googleAvailable ? (
          <Link
            href="/api/auth/google/link"
            className="rounded-lg border border-border bg-input/40 px-3 py-1.5 text-sm font-medium text-foreground outline-none transition-colors hover:bg-input/70 focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            Conectar conta Google
          </Link>
        ) : null}
      </div>

      <p className="text-xs text-muted-foreground">
        Papel na empresa: <Badge>{role}</Badge>
      </p>
    </div>
  );
}
