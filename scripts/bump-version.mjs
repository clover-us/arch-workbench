#!/usr/bin/env node
/**
 * Arch Workbench · 单源版本号同步与一致性校验脚本
 * 用法：
 *   node scripts/bump-version.mjs --check        # 校验全部文件与 package.json 版本一致
 *   node scripts/bump-version.mjs 0.10.0         # 将全部版本号同步更新为 0.10.0
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function readUtf8(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function writeUtf8(relPath, content) {
  fs.writeFileSync(path.join(ROOT, relPath), content, 'utf8');
}

/**
 * 所有受管版本号位置定义（单源以 package.json 为准）
 */
const TARGETS = [
  {
    file: 'package.json',
    extract: (txt) => txt.match(/"version":\s*"([^"]+)"/)?.[1] ?? null,
    replace: (txt, next) => txt.replace(/("version":\s*")[^"]+(")/, `$1${next}$2`),
  },
  {
    // package-lock.json 的根版本与 packages[""] 版本必须同时与 package.json 一致，
    // 否则 `npm ci` 会因 lock 与包清单不匹配而拒绝安装。
    file: 'package-lock.json',
    extract: (txt) => {
      const root = txt.match(/"version":\s*"([^"]+)"/)?.[1] ?? null;
      const self = txt.match(/"packages":\s*\{\s*"":\s*\{[^}]*?"version":\s*"([^"]+)"/s)?.[1] ?? null;
      return root !== null && root === self ? root : null;
    },
    replace: (txt, next) =>
      txt
        .replace(/("version":\s*")[^"]+(")/, `$1${next}$2`)
        .replace(
          /("packages":\s*\{\s*"":\s*\{[^}]*?"version":\s*")[^"]+(")/s,
          `$1${next}$2`,
        ),
  },
  {
    file: 'src/cli/archCli.ts',
    extract: (txt) => txt.match(/const CLI_VERSION = '([^']+)'/)?.[1] ?? null,
    replace: (txt, next) => txt.replace(/(const CLI_VERSION = ')[^']+(')/, `$1${next}$2`),
  },
  {
    file: 'src/core/mcp/protocol.ts',
    extract: (txt) => txt.match(/export const MCP_SERVER_VERSION = '([^']+)'/)?.[1] ?? null,
    replace: (txt, next) =>
      txt.replace(/(export const MCP_SERVER_VERSION = ')[^']+(')/, `$1${next}$2`),
  },
  {
    file: 'src/utils/updateChecker.ts',
    extract: (txt) => txt.match(/export const APP_VERSION = '([^']+)'/)?.[1] ?? null,
    replace: (txt, next) => txt.replace(/(export const APP_VERSION = ')[^']+(')/, `$1${next}$2`),
  },
  {
    file: 'src-tauri/Cargo.toml',
    extract: (txt) => txt.match(/^version = "([^"]+)"/m)?.[1] ?? null,
    replace: (txt, next) => txt.replace(/^(version = ")[^"]+(")/m, `$1${next}$2`),
  },
  {
    file: 'src-tauri/tauri.conf.json',
    extract: (txt) => txt.match(/"version":\s*"([^"]+)"/)?.[1] ?? null,
    replace: (txt, next) => txt.replace(/("version":\s*")[^"]+(")/, `$1${next}$2`),
  },
  {
    file: 'src-installer/Cargo.toml',
    extract: (txt) => txt.match(/^version = "([^"]+)"/m)?.[1] ?? null,
    replace: (txt, next) => txt.replace(/^(version = ")[^"]+(")/m, `$1${next}$2`),
  },
  {
    file: 'src-installer/tauri.conf.json',
    extract: (txt) => txt.match(/"version":\s*"([^"]+)"/)?.[1] ?? null,
    replace: (txt, next) => txt.replace(/("version":\s*")[^"]+(")/, `$1${next}$2`),
  },
  {
    file: 'src-installer/ui/index.html',
    extract: (txt) => txt.match(/id="titlebar-label"[^>]*>[^<]*v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/)?.[1] ?? null,
    replace: (txt, next) =>
      txt.replace(
        /(id="titlebar-label"[^>]*>[^<]*v)\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/,
        `$1${next}`,
      ),
  },
  {
    file: 'README.md',
    extract: (txt) => txt.match(/^# Arch Workbench · 研构 \(v([^)]+)\)/m)?.[1] ?? null,
    replace: (txt, next) =>
      txt
        .replace(/^(# Arch Workbench · 研构 \(v)[^)]+(\))/m, `$1${next}$2`)
        .replace(/(Arch\.Workbench_)\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(_x64-setup\.exe)/g, `$1${next}$2`)
        .replace(/(Arch\.Workbench_)\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(_x64_en-US\.msi)/g, `$1${next}$2`),
  },
];

function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    console.log('Usage:');
    console.log('  node scripts/bump-version.mjs --check');
    console.log('  node scripts/bump-version.mjs <x.y.z>');
    process.exit(0);
  }

  if (args.includes('--check')) {
    const pkgVersion = JSON.parse(readUtf8('package.json')).version;
    const mismatches = [];
    for (const target of TARGETS) {
      const content = readUtf8(target.file);
      const actual = target.extract(content);
      if (actual !== pkgVersion) {
        mismatches.push({ file: target.file, expected: pkgVersion, actual });
      }
    }
    if (mismatches.length > 0) {
      console.error(`Version check FAILED (expected ${pkgVersion} from package.json):`);
      for (const m of mismatches) {
        console.error(`  - ${m.file}: found ${m.actual ?? '<missing>'}`);
      }
      process.exit(1);
    }
    console.log(`Version check PASSED: all ${TARGETS.length} managed files match v${pkgVersion}.`);
    process.exit(0);
  }

  const nextVersion = args[0].replace(/^v/, '');
  if (!SEMVER_RE.test(nextVersion)) {
    console.error(`Invalid semver version: "${args[0]}" (expected x.y.z)`);
    process.exit(1);
  }

  let updatedCount = 0;
  for (const target of TARGETS) {
    const before = readUtf8(target.file);
    const after = target.replace(before, nextVersion);
    if (target.extract(after) !== nextVersion) {
      console.error(`Failed to update version in ${target.file} — pattern mismatch.`);
      process.exit(1);
    }
    if (after !== before) {
      writeUtf8(target.file, after);
      updatedCount += 1;
      console.log(`  updated ${target.file} -> ${nextVersion}`);
    } else {
      console.log(`  unchanged ${target.file} (${nextVersion})`);
    }
  }
  console.log(`Done. Synced ${TARGETS.length} managed files (${updatedCount} changed) to v${nextVersion}.`);
  console.log('Reminder: if Rust Cargo.toml changed, run cargo check to refresh Cargo.lock if needed.');
}

main();
