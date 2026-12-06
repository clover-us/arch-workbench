import { useMemo, useState } from 'react';
import {
  ArrowRight,
  Bot,
  Check,
  Copy,
  FileCode2,
  FolderCheck,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import type {
  AiBriefDepth,
  AiBriefDirection,
  AiReloadNotifyMode,
} from '../../utils/appPreferences';
import { loadMcpPolicySynced, saveMcpPolicySynced } from '../../utils/mcpPolicyStorage';
import { isTauriDesktopRuntime, TauriNativeFsTransport } from '../../utils/tauriBridge';

type GuideTargetFile =
  | 'CLAUDE.md'
  | 'AGENTS.md'
  | '.cursor/rules/arch-workbench.mdc'
  | '.archignore';

interface AiCollabTabProps {
  isDark: boolean;
  cardBg: string;
  borderClass: string;
  mutedText: string;
  segWrap: string;
  segActive: string;
  segIdle: string;
  renderToggle: (checked: boolean, onToggle: () => void, label: string) => JSX.Element;
  onJumpToMcp: () => void;
}

function buildGuideSnippet(
  target: GuideTargetFile,
  options: {
    workspaceName: string;
    maxDepth: AiBriefDepth;
    direction: AiBriefDirection;
    includeRules: boolean;
    includeAdrs: boolean;
  },
): string {
  if (target === '.archignore') {
    return [
      '# Arch Workbench 仓库资产扫描排除规则（每行一个目录前缀或 glob）',
      'dist/',
      'build/',
      'coverage/',
      'node_modules/',
      'testdata/',
      'fixtures/',
      '**/*.mock.yaml',
      '**/*.test.sql',
    ].join('\n');
  }

  const ruleLine = options.includeRules
    ? '- 变更完成后必须调用 `arch_check_rules` 与 `arch_validate_and_drift`，确保零 Hard Error 且不违反 `.arch/rules.yaml`。'
    : '- 变更完成后调用 `arch_validate_and_drift` 验证契约完整性。';
  const adrLine = options.includeAdrs
    ? '- 如本次改动涉及重大架构权衡、协议切换或表结构演进，请使用 `arch_upsert_adr`（先 `dryRun: true` 预览）记录 ADR。'
    : '';

  const coreGuide = [
    '<!-- arch-workbench:ai-guide:start -->',
    `## Arch Workbench 架构协作规范（${options.workspaceName}）`,
    '',
    '本仓库使用 `.arch/` 作为系统架构与多模型数据契约的单一事实来源（SSOT），`model/*.yaml` 与 `views/*.view.yaml` 物理隔离。',
    '',
    '### 修改业务代码或数据结构前（强制）',
    `1. 先调用 MCP 工具 \`arch_pre_change_brief\`（建议参数：\`maxDepth: ${options.maxDepth}\`, \`direction: "${options.direction}"\`）拉取目标实体的接口/列契约、影响面（Blast Radius）、关联链路与治理约束。`,
    '2. 若涉及数据库表、缓存键或事件契约，先调用 `arch_get_data_models` 检查外键与跨存储血缘，切勿静默修改敏感（PII）字段语义。',
    '3. 若需更新架构模型，优先使用 `dryRun: true` 预览 Diff 后再提交，绝不手改既有 `Entity.id`。',
    '',
    '### 变更完成后',
    ruleLine,
    ...(adrLine !== '' ? [adrLine] : []),
    '<!-- arch-workbench:ai-guide:end -->',
  ].join('\n');

  if (target === '.cursor/rules/arch-workbench.mdc') {
    return [
      '---',
      'description: Arch Workbench architecture context and MCP workflow rules',
      'globs: ["**/*"]',
      'alwaysApply: true',
      '---',
      '',
      coreGuide,
    ].join('\n');
  }

  return coreGuide;
}

export function AiCollabTab({
  isDark,
  cardBg,
  borderClass,
  mutedText,
  segWrap,
  segActive,
  segIdle,
  renderToggle,
  onJumpToMcp,
}: AiCollabTabProps) {
  const appPreferences = useWorkspaceStore((s) => s.appPreferences);
  const updateAppPreferences = useWorkspaceStore((s) => s.updateAppPreferences);
  const workspaceName = useWorkspaceStore((s) => s.workspace.config.name);
  const nativeRootDir = useWorkspaceStore((s) => s.nativeRootDir);
  const projects = useWorkspaceStore((s) => s.projects);

  const [guideTarget, setGuideTarget] = useState<GuideTargetFile>('CLAUDE.md');
  const [copied, setCopied] = useState(false);
  const [writing, setWriting] = useState(false);
  const [writeMessage, setWriteMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const isDesktop = isTauriDesktopRuntime();
  const hasLocalRepo = nativeRootDir !== null && nativeRootDir.trim() !== '';

  const guideText = useMemo(
    () =>
      buildGuideSnippet(guideTarget, {
        workspaceName,
        maxDepth: appPreferences.aiBriefMaxDepth,
        direction: appPreferences.aiBriefDirection,
        includeRules: appPreferences.aiBriefIncludeRules,
        includeAdrs: appPreferences.aiBriefIncludeAdrs,
      }),
    [
      appPreferences.aiBriefDirection,
      appPreferences.aiBriefIncludeAdrs,
      appPreferences.aiBriefIncludeRules,
      appPreferences.aiBriefMaxDepth,
      guideTarget,
      workspaceName,
    ],
  );

  const handleCopyGuide = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(guideText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const handleWriteToRepo = async (): Promise<void> => {
    if (!isDesktop || !hasLocalRepo || nativeRootDir === null) return;
    setWriting(true);
    setWriteMessage(null);
    try {
      const savedPath = await new TauriNativeFsTransport().writeRepoAiFile({
        repoRoot: nativeRootDir,
        relativePath: guideTarget,
        content: guideText,
        appendIfExists: guideTarget === 'CLAUDE.md' || guideTarget === 'AGENTS.md',
      });
      setWriteMessage({ ok: true, text: `已写入 ${savedPath}` });
    } catch (err) {
      setWriteMessage({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setWriting(false);
    }
  };

  const handleToggleMaskSensitive = async (): Promise<void> => {
    const nextVal = !appPreferences.aiMaskSensitiveFields;
    updateAppPreferences({ aiMaskSensitiveFields: nextVal });
    try {
      const currentPolicy = await loadMcpPolicySynced(projects);
      await saveMcpPolicySynced({
        ...currentPolicy,
        runtime: {
          ...currentPolicy.runtime,
          maskSensitiveFields: nextVal,
        },
      });
    } catch {
      // 忽略后台策略同步异常
    }
  };

  return (
    <div className="space-y-4">
      {/* 顶部引导横幅：明确 AI 协作与 MCP Server 的职责边界 */}
      <div
        className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-4 ${
          isDark
            ? 'border-violet-500/25 bg-violet-500/[0.07]'
            : 'border-violet-200 bg-violet-50/70'
        }`}
      >
        <div className="flex min-w-0 items-start gap-2.5">
          <Bot className="mt-0.5 h-4 w-4 shrink-0 text-violet-400" />
          <div className="min-w-0">
            <div className="font-semibold">AI 编程协作工作流偏好</div>
            <div className={`mt-0.5 text-[11px] leading-relaxed ${mutedText}`}>
              配置 AI 助手阅读架构简报、写入指令文件与保护敏感字段的协作策略。如需安装/卸载服务端、开关工具或管控项目权限，请前往「MCP Server」。
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={onJumpToMcp}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-violet-500/35 bg-violet-500/15 px-3 py-1.5 text-[11px] font-medium text-violet-400 transition hover:bg-violet-500/25"
        >
          <span>前往 MCP Server</span>
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* 1. AI 协作指令文件生成器 */}
      <div className={`rounded-2xl border p-4 ${cardBg}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-semibold">
            <FileCode2 className="h-3.5 w-3.5 text-sky-400" />
            <span>仓库 AI 架构协作指令模板</span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleCopyGuide()}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${borderClass} ${
                isDark ? 'hover:bg-white/[0.06]' : 'hover:bg-white'
              }`}
            >
              {copied ? (
                <>
                  <Check className="h-3 w-3 text-emerald-400" />
                  <span className="text-emerald-400">已复制</span>
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" />
                  <span>复制内容</span>
                </>
              )}
            </button>
            <button
              type="button"
              disabled={!isDesktop || !hasLocalRepo || writing}
              onClick={() => void handleWriteToRepo()}
              className="inline-flex items-center gap-1 rounded-lg bg-gradient-to-r from-violet-600 to-indigo-500 px-2.5 py-1 text-[11px] font-medium text-white shadow-sm transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45"
              title={
                !isDesktop
                  ? '仅桌面端支持直接写入本地代码仓库'
                  : !hasLocalRepo
                    ? '请先打开一个本地磁盘仓库项目'
                    : `安全写入到当前仓库的 ${guideTarget}`
              }
            >
              <FolderCheck className="h-3 w-3" />
              <span>{writing ? '写入中…' : '写入当前仓库'}</span>
            </button>
          </div>
        </div>

        <p className={`mt-1 text-[11px] ${mutedText}`}>
          将架构约束写入仓库引导文件，让 Claude Code、Cursor 等代理在改代码前自动先读架构简报并跑规则校验（重复写入会自动替换托管段落）。
        </p>

        <div className={`mt-3 inline-flex flex-wrap items-center gap-0.5 rounded-xl border p-0.5 ${segWrap}`}>
          {(
            [
              { id: 'CLAUDE.md', label: 'CLAUDE.md' },
              { id: 'AGENTS.md', label: 'AGENTS.md' },
              { id: '.cursor/rules/arch-workbench.mdc', label: 'Cursor Rule (.mdc)' },
              { id: '.archignore', label: '.archignore' },
            ] as ReadonlyArray<{ id: GuideTargetFile; label: string }>
          ).map(({ id, label }) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setGuideTarget(id);
                setWriteMessage(null);
              }}
              className={`rounded-lg px-2.5 py-1 font-mono text-[10.5px] font-medium transition ${
                guideTarget === id ? segActive : segIdle
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <pre
          className={`mt-3 max-h-44 overflow-auto rounded-xl border p-3 font-mono text-[10.5px] leading-relaxed ${borderClass} ${
            isDark ? 'bg-[#090910] text-slate-300' : 'bg-white text-slate-700'
          }`}
        >
          {guideText}
        </pre>

        {writeMessage !== null && (
          <div
            className={`mt-2 text-[11px] ${
              writeMessage.ok ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            {writeMessage.text}
          </div>
        )}
      </div>

      {/* 2. 变更前简报（Pre-Change Brief）默认策略 */}
      <div className={`divide-y rounded-2xl border ${cardBg} ${isDark ? 'divide-white/[0.06]' : 'divide-slate-200/80'}`}>
        <div className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div>
            <div className="flex items-center gap-1.5 font-semibold">
              <Sparkles className="h-3.5 w-3.5 text-amber-400" />
              <span>变更前简报默认影响面跳数</span>
            </div>
            <div className={`mt-0.5 text-[11px] ${mutedText}`}>
              控制生成 AI 指令与简报时 Blast Radius 的默认依赖传播深度（1–5 跳）
            </div>
          </div>
          <div className={`inline-flex items-center gap-0.5 rounded-xl border p-0.5 ${segWrap}`}>
            {([1, 2, 3, 4, 5] as const).map((depth) => (
              <button
                key={depth}
                type="button"
                onClick={() => updateAppPreferences({ aiBriefMaxDepth: depth })}
                className={`rounded-lg px-2.5 py-1 font-mono text-[11px] font-medium transition ${
                  appPreferences.aiBriefMaxDepth === depth ? segActive : segIdle
                }`}
              >
                {depth} 跳
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div>
            <div className="font-semibold">默认传播分析方向</div>
            <div className={`mt-0.5 text-[11px] ${mutedText}`}>
              决定变更简报优先排查上游调用方、下游依赖还是双向拓扑
            </div>
          </div>
          <div className={`inline-flex items-center gap-0.5 rounded-xl border p-0.5 ${segWrap}`}>
            {(
              [
                { id: 'both', label: '双向' },
                { id: 'upstream', label: '仅上游' },
                { id: 'downstream', label: '仅下游' },
              ] as ReadonlyArray<{ id: AiBriefDirection; label: string }>
            ).map(({ id, label }) => (
              <button
                key={id}
                type="button"
                onClick={() => updateAppPreferences({ aiBriefDirection: id })}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                  appPreferences.aiBriefDirection === id ? segActive : segIdle
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between gap-4 p-4">
          <div>
            <div className="font-semibold">简报默认附带架构治理规则校验</div>
            <div className={`mt-0.5 text-[11px] ${mutedText}`}>
              要求 AI 在修改代码后同步执行 `.arch/rules.yaml` 架构适应度检查
            </div>
          </div>
          {renderToggle(
            appPreferences.aiBriefIncludeRules,
            () => updateAppPreferences({ aiBriefIncludeRules: !appPreferences.aiBriefIncludeRules }),
            '简报附带架构治理规则',
          )}
        </div>

        <div className="flex items-center justify-between gap-4 p-4">
          <div>
            <div className="font-semibold">简报默认附带 ADR 决策引导</div>
            <div className={`mt-0.5 text-[11px] ${mutedText}`}>
              提醒 AI 查阅关联历史 ADR，并在发生重大结构演进时草拟新决策记录
            </div>
          </div>
          {renderToggle(
            appPreferences.aiBriefIncludeAdrs,
            () => updateAppPreferences({ aiBriefIncludeAdrs: !appPreferences.aiBriefIncludeAdrs }),
            '简报附带 ADR 引导',
          )}
        </div>
      </div>

      {/* 3. 协同提醒与隐私脱敏 */}
      <div className={`divide-y rounded-2xl border ${cardBg} ${isDark ? 'divide-white/[0.06]' : 'divide-slate-200/80'}`}>
        <div className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div>
            <div className="font-semibold">外部 AI 写回热重载提醒</div>
            <div className={`mt-0.5 text-[11px] ${mutedText}`}>
              当外部 AI 代理更新 `.arch/` 触发桌面端文件监听热重载时的提示方式
            </div>
          </div>
          <div className={`inline-flex items-center gap-0.5 rounded-xl border p-0.5 ${segWrap}`}>
            {(
              [
                { id: 'toast', label: '轻提示 Toast' },
                { id: 'statusbar', label: '仅状态栏' },
                { id: 'silent', label: '静默同步' },
              ] as ReadonlyArray<{ id: AiReloadNotifyMode; label: string }>
            ).map(({ id, label }) => (
              <button
                key={id}
                type="button"
                onClick={() => updateAppPreferences({ aiExternalReloadNotify: id })}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                  appPreferences.aiExternalReloadNotify === id ? segActive : segIdle
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between gap-4 p-4">
          <div>
            <div className="flex items-center gap-1.5 font-semibold">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
              <span>敏感字段（PII）默认值自动遮蔽</span>
            </div>
            <div className={`mt-0.5 text-[11px] ${mutedText}`}>
              向外部 AI 返回标注了 <code className="font-mono">sensitive: true</code> 的表列时自动将默认值脱敏为 <code className="font-mono">[REDACTED_PII]</code>（同步至 MCP 运行策略）
            </div>
          </div>
          {renderToggle(
            appPreferences.aiMaskSensitiveFields,
            () => void handleToggleMaskSensitive(),
            '敏感字段自动遮蔽',
          )}
        </div>
      </div>
    </div>
  );
}
