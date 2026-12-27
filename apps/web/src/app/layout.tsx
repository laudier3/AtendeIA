import type { Metadata, Viewport } from 'next';
import { Geist, Geist_Mono } from 'next/font/google';
import './globals.css';
import { CookieConsent } from '@/components/legal/cookie-consent';
import { PwaRegister } from '@/components/shared/pwa-register';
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
  // PWA instalável (Seção 5): manifest + ícones; no celular o painel abre
  // em tela cheia como aplicativo, sem loja de aplicativos.
  manifest: '/manifest.webmanifest',
  icons: { apple: '/icons/apple-touch-icon.png' },
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'SmartAtende',
  },
};

export const viewport: Viewport = {
  // Padrão inicial claro (o ThemeSync reajusta para '#060a14' após a
  // hidratação quando o cookie salvo diz "dark").
  themeColor: '#f4f4f1',
};

export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    <html
      lang="pt-BR"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <head>
        {/* Tema ANTES do paint: lê o cookie não-httpOnly e ajusta a classe
            do <html>. O layout permanece estático (ler cookies() no servidor
            tornaria toda rota dinâmica) — o padrão CLARO fica como render
            SSR default (sem classe `dark`) e o script adiciona a classe
            quando o cookie salvo diz "dark"; o suppressHydrationWarning
            cobre a divergência nesse caso (doc:
            preventing-flash-before-hydration). */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              '(function(){try{var m=document.cookie.match(/(?:^|; )smartatende_theme=([^;]*)/);var t=m?decodeURIComponent(m[1]):"";document.documentElement.classList.toggle("dark",t==="dark")}catch(e){}})()',
          }}
        />
      </head>
      <body className="min-h-full flex flex-col">
        <ThemeSync />
        {children}
        <CookieConsent />
        {/* PWA: registra o service worker só em produção (offline básico). */}
        <PwaRegister />
      </body>
    </html>
  );
}
