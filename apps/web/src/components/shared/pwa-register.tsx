'use client';

import { useEffect } from 'react';

/**
 * Registra o service worker do PWA APENAS em produção (em dev atrapalharia
 * o HMR) e apenas com HTTPS (requisito do navegador). O SW cacheia os
 * assets estáticos e responde com uma página de aviso quando não há
 * internet — offline básico e honesto, sem prometer mais do que isso.
 */
export function PwaRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production') return;
    if (!('serviceWorker' in navigator)) return;
    if (window.location.protocol !== 'https:' && window.location.hostname !== 'localhost') return;

    const registration = navigator.serviceWorker.register('/sw.js', { scope: '/' });
    registration.catch(() => {
      // Registro pode falhar (modo anônimo, política do navegador) — o app
      // continua funcionando normalmente sem offline.
    });
  }, []);

  return null;
}
