import type { Metadata, Viewport } from 'next';
import { Geist, Geist_Mono } from 'next/font/google';
import './globals.css';
import { CookieConsent } from '@/components/legal/cookie-consent';
import { ThemeSync } from '@/components/shared/theme-sync';

const geistSans = Geist({
  variable: '--font-geist-sans',
  subsets: ['latin'],
});

const geistMono = Geist_Mono({
  variable: '--font-geist-mono',
  subsets: ['latin'],
});

export const metadata: Metadata = {
  title: 'smartatende — Atendimento IA no WhatsApp',
  description:
    'Atendimento automatizado por IA no WhatsApp para clínicas, salões e pequenas empresas. Agendamentos, respostas e recuperação de clientes 24 horas por dia.',
};

export const viewport: Viewport = {
  themeColor: '#060a14',
};

export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    <html
      lang="pt-BR"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased dark`}
      suppressHydrationWarning
    >
      <head>
        {/* Tema ANTES do paint: lê o cookie não-httpOnly e ajusta a classe
            do <html>. O layout permanece estático (ler cookies() no servidor
            tornaria toda rota dinâmica) — a classe dark fica como render
            SSR default e o suppressHydrationWarning cobre a divergência
            quando o cookie diz "light" (doc: preventing-flash-before-hydration). */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              '(function(){try{var m=document.cookie.match(/(?:^|; )smartatende_theme=([^;]*)/);var t=m?decodeURIComponent(m[1]):"";document.documentElement.classList.toggle("dark",t!=="light")}catch(e){}})()',
          }}
        />
      </head>
      <body className="min-h-full flex flex-col">
        <ThemeSync />
        {children}
        <CookieConsent />
      </body>
    </html>
  );
}
