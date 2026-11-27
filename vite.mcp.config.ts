import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    outDir: 'dist-mcp',
    emptyOutDir: true,
    copyPublicDir: false,
    target: 'node20',
    ssr: 'src/mcp/stdioServer.ts',
    rollupOptions: {
      external: [/^node:/],
      output: {
        format: 'es',
        entryFileNames: 'arch-mcp-server.mjs',
      },
    },
  },
  ssr: {
    // 将 js-yaml 与内核依赖全部打入单文件，确保任何外部 MCP 客户端直接 `node dist-mcp/arch-mcp-server.mjs` 即可运行
    noExternal: true,
  },
});
