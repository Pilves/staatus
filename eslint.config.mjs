import nextCoreWebVitals from 'eslint-config-next/core-web-vitals';
import nextTypescript from 'eslint-config-next/typescript';

// `eslint .` walks the whole repository, and flat config does not ignore
// dot-directories on its own, so generated output is excluded by hand.
const config = [
  { ignores: ['.next/**', 'out/**', 'dist/**', 'coverage/**', 'next-env.d.ts'] },
  ...nextCoreWebVitals,
  ...nextTypescript,
  // Two compiler-era rules that `eslint-config-next` turns on are held at
  // `warn`: `react-hooks/refs` fires on a ref reached through a prop object
  // (`<p ref={form.feedback}>`, the shared `useFormSubmit` shape), and
  // `set-state-in-effect` on the reset-when-the-prop-changes effect in the
  // accent, logo and module forms. The hits read so far were the rules being
  // conservative, not defects.
  {
    rules: {
      'react-hooks/refs': 'warn',
      'react-hooks/set-state-in-effect': 'warn',
    },
  },
];

export default config;
