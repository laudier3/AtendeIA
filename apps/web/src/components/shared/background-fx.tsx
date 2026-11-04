import { TechGlobe } from '@/components/shared/tech-globe';

/** Fundo fixo compartilhado: grade sutil + brilhos verdes/azuis (decorativo).
 * O globo tecnológico entra como camada extra do MESMO fundo — não mexe em
 * nada acima do -z-10 (conteúdo, header, formulários seguem intocados). */
export function BackgroundFx() {
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
      <div className="absolute inset-0 bg-grid [mask-image:radial-gradient(ellipse_70%_60%_at_50%_0%,black,transparent)]" />
      <div className="absolute -top-40 left-1/2 h-130 w-200 -translate-x-1/2 rounded-full bg-primary/12 blur-[120px]" />
      <div className="absolute -left-40 top-1/3 h-100 w-100 rounded-full bg-sky-500/8 blur-[100px]" />
      <div className="absolute -bottom-32 -right-32 h-120 w-120 rounded-full bg-primary/8 blur-[120px]" />
      <TechGlobe />
    </div>
  );
}
