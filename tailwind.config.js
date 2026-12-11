/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx,ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: 'rgb(var(--ink-rgb) / <alpha-value>)',
        panel: 'rgb(var(--panel-rgb) / <alpha-value>)',
        panelSoft: 'rgb(var(--panel-soft-rgb) / <alpha-value>)',
        acid: 'rgb(var(--acid-rgb) / <alpha-value>)',
        lime: 'rgb(var(--lime-rgb) / <alpha-value>)',
        mint: 'rgb(var(--mint-rgb) / <alpha-value>)',
      },
      fontFamily: {
        sans: ['Manrope', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        display: ['Unbounded', 'Manrope', 'ui-sans-serif', 'system-ui', 'sans-serif'],
      },
      boxShadow: {
        acid: '0 0 44px rgb(var(--acid-rgb) / 0.22)',
        lime: '0 0 40px rgb(var(--lime-rgb) / 0.16)',
        panel: '0 24px 80px rgba(0, 0, 0, 0.42)',
      },
      backgroundImage: {
        'grid-faint':
          'linear-gradient(rgb(var(--acid-rgb) / 0.035) 1px, transparent 1px), linear-gradient(90deg, rgb(var(--acid-rgb) / 0.035) 1px, transparent 1px)',
      },
    },
  },
  plugins: [],
}
