// ESLint do app Next: estende a config da raiz (TS base) + regras Next.
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';
import prettier from 'eslint-config-prettier/flat';
import root from '../../eslint.config.mjs';

const config = [
  ...root,
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      // Regras novas do react-hooks v6 (era React Compiler) — flaggam
      // código idiomático; desligadas até adoção do Compiler.
      'react-hooks/refs': 'off',
      'react-hooks/immutability': 'off',
    },
  },
  // Prettier por último: desliga regras de estilo conflitantes do Next.
  prettier,
];

export default config;
