#!/usr/bin/env node
/**
 * 组装可直接发布至 npmjs.org 的零依赖独立分发包：
 *   1. dist-npm/arch-workbench-mcp  (`npx arch-workbench-mcp --hub`)
 *   2. dist-npm/arch-workbench-cli  (`npx arch-workbench-cli scan` / `arch validate`)
 *
 * 运行前需先执行 `npm run build:mcp` 与 `npm run build:cli`。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = rootPkg.version;
const licensePath = path.join(ROOT, 'LICENSE');
const mcpBundle = path.join(ROOT, 'dist-mcp', 'arch-mcp-server.mjs');
const cliBundle = path.join(ROOT, 'dist-cli', 'arch-cli.mjs');

if (!fs.existsSync(mcpBundle)) {
  throw new Error('Missing dist-mcp/arch-mcp-server.mjs. Run `npm run build:mcp` first.');
}
if (!fs.existsSync(cliBundle)) {
  throw new Error('Missing dist-cli/arch-cli.mjs. Run `npm run build:cli` first.');
}

const outRoot = path.join(ROOT, 'dist-npm');
fs.rmSync(outRoot, { recursive: true, force: true });

function writePackage({ dirName, pkgJson, bundleSrc, bundleDestName, readme }) {
  const pkgDir = path.join(outRoot, dirName);
  fs.mkdirSync(pkgDir, { recursive: true });
  fs.writeFileSync(
    path.join(pkgDir, 'package.json'),
    `${JSON.stringify(pkgJson, null, 2)}\n`,
    'utf8',
  );
  fs.copyFileSync(bundleSrc, path.join(pkgDir, bundleDestName));
  if (fs.existsSync(licensePath)) {
    fs.copyFileSync(licensePath, path.join(pkgDir, 'LICENSE'));
  }
  fs.writeFileSync(path.join(pkgDir, 'README.md'), `${readme.trim()}\n`, 'utf8');
  return pkgDir;
}

const commonMeta = {
  version,
  type: 'module',
  license: 'Apache-2.0',
  engines: {
    node: '>=18.0.0',
  },
  repository: {
    type: 'git',
    url: 'https://github.com/clover-us/arch-workbench.git',
  },
  homepage: 'https://github.com/clover-us/arch-workbench',
  bugs: 'https://github.com/clover-us/arch-workbench/issues',
  publishConfig: {
    access: 'public',
  },
};

const mcpDir = writePackage({
  dirName: 'arch-workbench-mcp',
  bundleSrc: mcpBundle,
  bundleDestName: 'arch-mcp-server.mjs',
  pkgJson: {
    name: 'arch-workbench-mcp',
    description:
      'Local-first Model Context Protocol (MCP) server for Arch Workbench — expose deterministic .arch/ system topology, ER schemas, blast radius & fitness rules to Claude Code, Cursor, Antigravity & Windsurf.',
    ...commonMeta,
    bin: {
      'arch-workbench-mcp': './arch-mcp-server.mjs',
    },
    files: ['arch-mcp-server.mjs', 'README.md', 'LICENSE'],
    keywords: [
      'mcp',
      'model-context-protocol',
      'architecture-as-code',
      'c4',
      'er-diagram',
      'claude-code',
      'cursor',
      'arch-workbench',
    ],
  },
  readme: `
# arch-workbench-mcp

Zero-dependency local MCP Server for **Arch Workbench** (stdio & Streamable HTTP, 31 tools + 4 built-in prompts + \`arch://\` resources).

## Quick Start

\`\`\`bash
# Multi-project Hub mode (governed by ~/.arch-workbench/mcp-policy.json)
npx arch-workbench-mcp --hub

# Bind directly to a single repository containing .arch/
npx arch-workbench-mcp --workspace /path/to/your-repo

# Strict read-only mode
npx arch-workbench-mcp --workspace /path/to/your-repo --readonly

# Local Streamable HTTP server (127.0.0.1 + Bearer token)
npx arch-workbench-mcp --http --port 38410 --token your-secret-token
\`\`\`

## Claude Code / Cursor / Antigravity Config

\`\`\`json
{
  "mcpServers": {
    "arch-workbench": {
      "command": "npx",
      "args": ["-y", "arch-workbench-mcp", "--hub"]
    }
  }
}
\`\`\`

License: Apache-2.0
`,
});

const cliDir = writePackage({
  dirName: 'arch-workbench-cli',
  bundleSrc: cliBundle,
  bundleDestName: 'arch-cli.mjs',
  pkgJson: {
    name: 'arch-workbench-cli',
    description:
      'Architecture-as-Code CLI for Arch Workbench — scan K8s/Compose/OpenAPI/Protobuf/SQL, validate fitness rules in CI, compute semantic diffs, blast radius & headless SVG/RFC exports.',
    ...commonMeta,
    bin: {
      arch: './arch-cli.mjs',
      'arch-workbench': './arch-cli.mjs',
    },
    files: ['arch-cli.mjs', 'README.md', 'LICENSE'],
    keywords: [
      'architecture-as-code',
      'cli',
      'c4',
      'er-diagram',
      'fitness-functions',
      'architecture-drift',
      'arch-workbench',
    ],
  },
  readme: `
# arch-workbench-cli

Zero-dependency Architecture-as-Code CLI for **Arch Workbench**.

## Quick Start

\`\`\`bash
npx arch-workbench-cli init .
npx arch-workbench-cli scan .
npx arch-workbench-cli validate . --strict
npx arch-workbench-cli brief svc_order .
npx arch-workbench-cli diff . --markdown
npx arch-workbench-cli doc . --out ./docs/arch
\`\`\`

License: Apache-2.0
`,
});

process.stdout.write(
  `Built publishable npm packages (v${version}):\n  - ${mcpDir}\n  - ${cliDir}\n`,
);
