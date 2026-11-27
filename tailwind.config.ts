import type { Config } from 'tailwindcss';

const config: Config = {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          'Inter',
          '-apple-system',
          'BlinkMacSystemFont',
          'Segoe UI',
          'PingFang SC',
          'Microsoft YaHei UI',
          'Microsoft YaHei',
          'sans-serif',
        ],
        mono: [
          'JetBrains Mono',
          'Cascadia Code',
          'Fira Code',
          'Consolas',
          'SFMono-Regular',
          'ui-monospace',
          'Microsoft YaHei UI',
          'monospace',
        ],
      },
      colors: {
        canvas: {
          dark: '#0B0F17',
          light: '#F8FAFC',
        },
        card: {
          dark: '#111827',
          light: '#FFFFFF',
        },
      },
    },
  },
  plugins: [],
};

export default config;
