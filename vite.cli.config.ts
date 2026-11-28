import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    outDir: 'dist-cli',
    emptyOutDir: true,
    copyPublicDir: false,
    target: 'node20',
    ssr: 'src/cli/archCli.ts',
    rollupOptions: {
      external: [/^node:/],
      output: {
        format: 'es',
        entryFileNames: 'arch-cli.mjs',
      },
    },
  },
  ssr: {
    // 零外部 npm 依赖打包为单文件 CLI，可直接 `node dist-cli/arch-cli.mjs <cmd>` 在任意 CI 环境运行
    noExternal: true,
  },
});
