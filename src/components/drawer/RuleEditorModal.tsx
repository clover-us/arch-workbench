import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { evaluateArchitectureRules } from '../../core/engine/fitnessRules';
import { ID_PATTERN } from '../../core/schema/constants';
import type {
  ArchitectureRule,
  ArchitectureRuleKind,
  ArchitectureRuleSeverity,
  EntityKind,
  RelationKind,
  RuleDegreeDirection,
  WorkspaceState,
} from '../../core/schema/types';
import { isImeComposing } from '../../utils/ime';
import { useI18n } from '../../utils/i18n';

interface RuleEditorModalProps {
  open: boolean;
  isDark: boolean;
  workspace: WorkspaceState;
  initialRule: ArchitectureRule | null;
  onSave: (rule: ArchitectureRule) => void;
  onClose: () => void;
}

const ALL_ENTITY_KINDS: readonly EntityKind[] = [
  'external',
  'gateway',
  'service',
  'component',
  'database',
  'cache',
  'queue',
  'table',
  'cache_key',
  'event_schema',
  'domain',
];

const ALL_RELATION_KINDS: readonly RelationKind[] = [
  'sync',
  'async',
  'data_rw',
  'foreign_key',
  'depends',
];

const RULE_KIND_LABELS: Record<ArchitectureRuleKind, string> = {
  forbid_relation: '禁止关系 (forbid_relation)',
  require_fields: '必填字段 (require_fields)',
  forbid_cycle: '禁止依赖环 (forbid_cycle)',
  max_degree: '最大度数上限 (max_degree)',
  require_relation_policy: '通信契约策略 (require_relation_policy)',
};

const RULE_KIND_LABELS_EN: Record<ArchitectureRuleKind, string> = {
  forbid_relation: 'Forbid Relation (forbid_relation)',
  require_fields: 'Require Fields (require_fields)',
  forbid_cycle: 'Forbid Cycle (forbid_cycle)',
  max_degree: 'Max Degree (max_degree)',
  require_relation_policy: 'Relation Policy (require_relation_policy)',
};

function parseCsvList(raw: string): string[] {
  return raw
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

export function RuleEditorModal({
  open,
  isDark,
  workspace,
  initialRule,
  onSave,
  onClose,
}: RuleEditorModalProps) {
  const { t, tr } = useI18n();
  const isEditing = initialRule !== null;

  const [id, setId] = useState(initialRule?.id ?? 'rule_custom_guard');
  const [name, setName] = useState(initialRule?.name ?? '');
  const [description, setDescription] = useState(initialRule?.description ?? '');
  const [severity, setSeverity] = useState<ArchitectureRuleSeverity>(
    initialRule?.severity ?? 'warning',
  );
  const [kind, setKind] = useState<ArchitectureRuleKind>(
    initialRule?.kind ?? 'forbid_relation',
  );
  const [fromKinds, setFromKinds] = useState<EntityKind[]>(
    initialRule?.from?.kinds ?? ['external'],
  );
  const [toKinds, setToKinds] = useState<EntityKind[]>(
    initialRule?.to?.kinds ?? ['database'],
  );
  const [targetKinds, setTargetKinds] = useState<EntityKind[]>(
    initialRule?.target?.kinds ?? ['service'],
  );
  const [scopeKinds, setScopeKinds] = useState<EntityKind[]>(
    initialRule?.scope?.kinds ?? ['service', 'gateway'],
  );
  const [relationKinds, setRelationKinds] = useState<RelationKind[]>(
    initialRule?.relationKinds ?? [],
  );
  const [crossDomainOnly, setCrossDomainOnly] = useState(
    initialRule?.crossDomainOnly === true,
  );
  const [protocolsCsv, setProtocolsCsv] = useState(
    (initialRule?.protocols ?? initialRule?.allowedProtocols ?? []).join(', '),
  );
  const [requiredFieldsCsv, setRequiredFieldsCsv] = useState(
    (initialRule?.requiredFields ?? ['spec.owner', 'spec.sla']).join(', '),
  );
  const [direction, setDirection] = useState<RuleDegreeDirection>(
    initialRule?.direction ?? 'out',
  );
  const [maxDegree, setMaxDegree] = useState<number>(initialRule?.max ?? 6);
  const [requireTimeoutMs, setRequireTimeoutMs] = useState(
    initialRule?.requireTimeoutMs === true,
  );
  const [maxTimeoutMs, setMaxTimeoutMs] = useState<string>(
    initialRule?.maxTimeoutMs !== undefined ? String(initialRule.maxTimeoutMs) : '',
  );
  const [requireLabel, setRequireLabel] = useState(initialRule?.requireLabel === true);
  const [suggestion, setSuggestion] = useState(initialRule?.suggestion ?? '');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (isImeComposing(e)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  const draftRule = useMemo<ArchitectureRule>(() => {
    const base: ArchitectureRule = {
      id: id.trim(),
      name: name.trim() || id.trim(),
      severity,
      kind,
    };
    if (description.trim() !== '') base.description = description.trim();
    if (suggestion.trim() !== '') base.suggestion = suggestion.trim();
    if (initialRule?.enabled === false) base.enabled = false;

    if (kind === 'forbid_relation') {
      if (fromKinds.length > 0) base.from = { kinds: [...fromKinds] };
      if (toKinds.length > 0) base.to = { kinds: [...toKinds] };
      if (relationKinds.length > 0) base.relationKinds = [...relationKinds];
      if (crossDomainOnly) base.crossDomainOnly = true;
      const protos = parseCsvList(protocolsCsv);
      if (protos.length > 0) base.protocols = protos;
    } else if (kind === 'require_fields') {
      if (targetKinds.length > 0) base.target = { kinds: [...targetKinds] };
      base.requiredFields = parseCsvList(requiredFieldsCsv);
    } else if (kind === 'forbid_cycle') {
      if (scopeKinds.length > 0) base.scope = { kinds: [...scopeKinds] };
      if (relationKinds.length > 0) base.relationKinds = [...relationKinds];
    } else if (kind === 'max_degree') {
      if (targetKinds.length > 0) base.target = { kinds: [...targetKinds] };
      base.direction = direction;
      base.max = Math.max(1, Math.round(maxDegree));
    } else if (kind === 'require_relation_policy') {
      if (fromKinds.length > 0) base.from = { kinds: [...fromKinds] };
      if (toKinds.length > 0) base.to = { kinds: [...toKinds] };
      if (relationKinds.length > 0) base.allowedRelationKinds = [...relationKinds];
      const allowedP = parseCsvList(protocolsCsv);
      if (allowedP.length > 0) base.allowedProtocols = allowedP;
      if (crossDomainOnly) base.crossDomainOnly = true;
      if (requireTimeoutMs) base.requireTimeoutMs = true;
      const parsedTimeout = Number.parseInt(maxTimeoutMs.trim(), 10);
      if (Number.isFinite(parsedTimeout) && parsedTimeout > 0) {
        base.maxTimeoutMs = parsedTimeout;
      }
      if (requireLabel) base.requireLabel = true;
    }
    return base;
  }, [
    crossDomainOnly,
    description,
    direction,
    fromKinds,
    id,
    initialRule?.enabled,
    kind,
    maxDegree,
    maxTimeoutMs,
    name,
    protocolsCsv,
    relationKinds,
    requireLabel,
    requireTimeoutMs,
    requiredFieldsCsv,
    scopeKinds,
    severity,
    suggestion,
    targetKinds,
    toKinds,
  ]);

  // 实时沙盒预演：不改写工作区，立刻显示当前模型命中几条违规
  const previewReport = useMemo(() => {
    if (!ID_PATTERN.test(draftRule.id)) return null;
    const previewWs: WorkspaceState = {
      ...workspace,
      rules: [{ ...draftRule, enabled: true }],
    };
    return evaluateArchitectureRules(previewWs);
  }, [draftRule, workspace]);

  if (!open) return null;

  const toggleChip = <T extends string>(
    list: readonly T[],
    item: T,
    setter: (next: T[]) => void,
  ): void => {
    setter(list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);
  };

  const handleSubmit = (): void => {
    const cleanId = id.trim();
    if (!ID_PATTERN.test(cleanId)) {
      setErrorMsg(
        tr(
          '规则 ID 需为 snake_case（小写字母开头，2–64 位字母/数字/下划线，如 rule_no_ext_db）。',
          'Rule ID must be snake_case (lowercase start, 2–64 chars: letters, digits, underscores, e.g. rule_no_ext_db).',
        ),
      );
      return;
    }
    if (name.trim() === '') {
      setErrorMsg(tr('请填写可读的规则名称。', 'Please enter a readable rule name.'));
      return;
    }
    if (kind === 'require_fields' && parseCsvList(requiredFieldsCsv).length === 0) {
      setErrorMsg(
        tr(
          'require_fields 规则至少需要指定一个必填字段路径（如 spec.owner）。',
          'A require_fields rule requires at least one field path (e.g. spec.owner).',
        ),
      );
      return;
    }
    setErrorMsg(null);
    onSave(draftRule);
  };

  const borderClass = isDark ? 'border-white/[0.08]' : 'border-slate-200';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';
  const modalBg = isDark
    ? 'border-white/[0.1] bg-[#111320] text-slate-100'
    : 'border-slate-200 bg-white text-slate-900';
  const inputClass = `w-full rounded-xl border px-3 py-1.5 text-xs outline-none ${borderClass} ${
    isDark ? 'bg-[#090A12] text-slate-100' : 'bg-slate-50 text-slate-900'
  }`;

  const renderEntityKindChips = (
    label: string,
    selected: readonly EntityKind[],
    setter: (next: EntityKind[]) => void,
  ) => (
    <div>
      <div className={`mb-1.5 text-[11px] font-medium ${mutedText}`}>{label}</div>
      <div className="flex flex-wrap gap-1.5">
        {ALL_ENTITY_KINDS.map((k) => {
          const active = selected.includes(k);
          return (
            <button
              key={k}
              type="button"
              onClick={() => toggleChip(selected, k, setter)}
              className={`rounded-lg border px-2 py-0.5 font-mono text-[10.5px] transition ${
                active
                  ? 'border-violet-500/60 bg-violet-500/20 text-violet-300'
                  : `${borderClass} ${mutedText} hover:border-slate-500`
              }`}
            >
              {k}
            </button>
          );
        })}
      </div>
    </div>
  );

  const modalNode = (
    <div
      data-testid="rule-editor-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4 backdrop-blur-sm"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className={`flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border shadow-2xl ${modalBg}`}>
        <div className={`flex items-center justify-between border-b px-5 py-3.5 ${borderClass}`}>
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-violet-400" />
            <span className="text-sm font-semibold">
              {isEditing ? t('rules.editRule') : t('rules.newRule')} · .arch/rules.yaml
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 opacity-60 hover:opacity-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="scroll-stable flex-1 space-y-3.5 overflow-y-auto p-5 text-xs">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className={`mb-1 block text-[11px] font-medium ${mutedText}`}>
                {tr('规则 ID（snake_case）', 'Rule ID (snake_case)')}
              </label>
              <input
                type="text"
                value={id}
                disabled={isEditing}
                onChange={(e) => setId(e.target.value)}
                placeholder="rule_no_external_to_db"
                className={`${inputClass} font-mono disabled:opacity-55`}
              />
            </div>
            <div>
              <label className={`mb-1 block text-[11px] font-medium ${mutedText}`}>
                {tr('规则名称', 'Rule Name')}
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={tr('例如：禁止外部系统直连数据库', 'e.g. Forbid external systems accessing DB directly')}
                className={inputClass}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className={`mb-1 block text-[11px] font-medium ${mutedText}`}>
                {tr('规则类型', 'Rule Kind')}
              </label>
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as ArchitectureRuleKind)}
                className={inputClass}
              >
                {(Object.keys(RULE_KIND_LABELS) as ArchitectureRuleKind[]).map((k) => (
                  <option key={k} value={k}>
                    {tr(RULE_KIND_LABELS[k], RULE_KIND_LABELS_EN[k])}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={`mb-1 block text-[11px] font-medium ${mutedText}`}>
                {tr(
                  '违规级别（Error 会阻断 CI `arch validate`）',
                  'Severity (Error fails CI `arch validate`)',
                )}
              </label>
              <div className="grid grid-cols-2 gap-2">
                {(['error', 'warning'] as const).map((sev) => (
                  <button
                    key={sev}
                    type="button"
                    onClick={() => setSeverity(sev)}
                    className={`rounded-xl border py-1.5 font-mono text-[11px] font-semibold uppercase transition ${
                      severity === sev
                        ? sev === 'error'
                          ? 'border-rose-500/60 bg-rose-500/20 text-rose-300'
                          : 'border-amber-500/60 bg-amber-500/20 text-amber-300'
                        : `${borderClass} ${mutedText}`
                    }`}
                  >
                    {sev}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {(kind === 'forbid_relation' || kind === 'require_relation_policy') && (
            <div className="space-y-3">
              {renderEntityKindChips(
                tr('源端实体类型 (from.kinds，留空表示不限)', 'Source Entity Kinds (from.kinds, empty = any)'),
                fromKinds,
                setFromKinds,
              )}
              {renderEntityKindChips(
                tr('目标端实体类型 (to.kinds，留空表示不限)', 'Target Entity Kinds (to.kinds, empty = any)'),
                toKinds,
                setToKinds,
              )}
              <div>
                <div className={`mb-1.5 text-[11px] font-medium ${mutedText}`}>
                  {kind === 'forbid_relation'
                    ? tr('限制的关系类型（留空表示全部）', 'Restricted Relation Kinds (empty = all)')
                    : tr('允许的关系类型白名单', 'Allowed Relation Kinds')}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {ALL_RELATION_KINDS.map((rk) => {
                    const active = relationKinds.includes(rk);
                    return (
                      <button
                        key={rk}
                        type="button"
                        onClick={() => toggleChip(relationKinds, rk, setRelationKinds)}
                        className={`rounded-lg border px-2 py-0.5 font-mono text-[10.5px] transition ${
                          active
                            ? 'border-sky-500/60 bg-sky-500/20 text-sky-300'
                            : `${borderClass} ${mutedText}`
                        }`}
                      >
                        {rk}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className={`mb-1 block text-[11px] font-medium ${mutedText}`}>
                    {kind === 'forbid_relation'
                      ? tr('禁止的协议（逗号分隔，可选）', 'Forbidden Protocols (comma-separated, optional)')
                      : tr('允许的协议白名单（逗号分隔，可选）', 'Allowed Protocols (comma-separated, optional)')}
                  </label>
                  <input
                    type="text"
                    value={protocolsCsv}
                    onChange={(e) => setProtocolsCsv(e.target.value)}
                    placeholder="gRPC, REST, Kafka"
                    className={`${inputClass} font-mono`}
                  />
                </div>
                <div className="flex items-end pb-1.5">
                  <label className="inline-flex cursor-pointer items-center gap-2 text-[11.5px]">
                    <input
                      type="checkbox"
                      checked={crossDomainOnly}
                      onChange={(e) => setCrossDomainOnly(e.target.checked)}
                      className="accent-violet-500"
                    />
                    <span>{tr('仅检查跨顶层业务域（crossDomainOnly）', 'Cross-domain only (crossDomainOnly)')}</span>
                  </label>
                </div>
              </div>
              {kind === 'require_relation_policy' && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <label className="inline-flex cursor-pointer items-center gap-2 text-[11px]">
                    <input
                      type="checkbox"
                      checked={requireTimeoutMs}
                      onChange={(e) => setRequireTimeoutMs(e.target.checked)}
                      className="accent-violet-500"
                    />
                    <span>{tr('要求声明 timeoutMs', 'Require timeoutMs')}</span>
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-2 text-[11px]">
                    <input
                      type="checkbox"
                      checked={requireLabel}
                      onChange={(e) => setRequireLabel(e.target.checked)}
                      className="accent-violet-500"
                    />
                    <span>{tr('要求非空标签', 'Require non-empty label')}</span>
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={maxTimeoutMs}
                    onChange={(e) => setMaxTimeoutMs(e.target.value)}
                    placeholder={tr('最大 timeoutMs（可选）', 'Max timeoutMs (optional)')}
                    className={`${inputClass} font-mono`}
                  />
                </div>
              )}
            </div>
          )}

          {kind === 'require_fields' && (
            <div className="space-y-3">
              {renderEntityKindChips(
                tr('适用实体类型 (target.kinds)', 'Target Entity Kinds (target.kinds)'),
                targetKinds,
                setTargetKinds,
              )}
              <div>
                <label className={`mb-1 block text-[11px] font-medium ${mutedText}`}>
                  {tr(
                    '必填字段路径（逗号分隔，如 summary, tech, spec.owner, spec.sla, spec.ttl）',
                    'Required Field Paths (comma-separated, e.g. summary, tech, spec.owner, spec.sla, spec.ttl)',
                  )}
                </label>
                <input
                  type="text"
                  value={requiredFieldsCsv}
                  onChange={(e) => setRequiredFieldsCsv(e.target.value)}
                  className={`${inputClass} font-mono`}
                />
              </div>
            </div>
          )}

          {kind === 'forbid_cycle' && (
            <div className="space-y-3">
              {renderEntityKindChips(
                tr('环检测范围 (scope.kinds)', 'Cycle Scope (scope.kinds)'),
                scopeKinds,
                setScopeKinds,
              )}
              <div>
                <div className={`mb-1.5 text-[11px] font-medium ${mutedText}`}>
                  {tr('纳入环检测的关系类型（留空表示全部）', 'Relation Kinds in Cycle Check (empty = all)')}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {ALL_RELATION_KINDS.map((rk) => {
                    const active = relationKinds.includes(rk);
                    return (
                      <button
                        key={rk}
                        type="button"
                        onClick={() => toggleChip(relationKinds, rk, setRelationKinds)}
                        className={`rounded-lg border px-2 py-0.5 font-mono text-[10.5px] transition ${
                          active
                            ? 'border-sky-500/60 bg-sky-500/20 text-sky-300'
                            : `${borderClass} ${mutedText}`
                        }`}
                      >
                        {rk}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {kind === 'max_degree' && (
            <div className="space-y-3">
              {renderEntityKindChips(
                tr('适用实体类型 (target.kinds)', 'Target Entity Kinds (target.kinds)'),
                targetKinds,
                setTargetKinds,
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={`mb-1 block text-[11px] font-medium ${mutedText}`}>
                    {tr('度数统计方向', 'Degree Direction')}
                  </label>
                  <select
                    value={direction}
                    onChange={(e) => setDirection(e.target.value as RuleDegreeDirection)}
                    className={inputClass}
                  >
                    <option value="out">{tr('出度 (out)', 'Out-degree (out)')}</option>
                    <option value="in">{tr('入度 (in)', 'In-degree (in)')}</option>
                    <option value="total">{tr('总度数 (total)', 'Total degree (total)')}</option>
                  </select>
                </div>
                <div>
                  <label className={`mb-1 block text-[11px] font-medium ${mutedText}`}>
                    {tr('最大允许关系数', 'Max Allowed Relations')}
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={maxDegree}
                    onChange={(e) => setMaxDegree(Number.parseInt(e.target.value, 10) || 1)}
                    className={`${inputClass} font-mono`}
                  />
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className={`mb-1 block text-[11px] font-medium ${mutedText}`}>
                {tr('规则背景说明（可选）', 'Description (optional)')}
              </label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={tr('解释为何设立该治理约束', 'Explain why this governance constraint exists')}
                className={inputClass}
              />
            </div>
            <div>
              <label className={`mb-1 block text-[11px] font-medium ${mutedText}`}>
                {tr('违规修复建议（可选）', 'Fix Suggestion (optional)')}
              </label>
              <input
                type="text"
                value={suggestion}
                onChange={(e) => setSuggestion(e.target.value)}
                placeholder={tr('例如：请通过 API Gateway 转发请求', 'e.g. Route requests through API Gateway')}
                className={inputClass}
              />
            </div>
          </div>

          {/* 实时试运行预演 */}
          {previewReport !== null && (
            <div
              className={`flex items-center justify-between rounded-xl border px-3.5 py-2 text-[11px] ${
                previewReport.violations.length === 0
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
                  : 'border-amber-500/35 bg-amber-500/10 text-amber-300'
              }`}
            >
              <span className="inline-flex items-center gap-1.5">
                {previewReport.violations.length === 0 ? (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                ) : (
                  <ShieldAlert className="h-3.5 w-3.5" />
                )}
                <span>
                  {previewReport.violations.length === 0
                    ? tr(
                        '当前模型实时试跑：0 条违规（立即通过）',
                        'Live dry-run on current model: 0 violations (passing)',
                      )
                    : tr(
                        `当前模型实时试跑：命中 ${previewReport.violations.length} 条违规`,
                        `Live dry-run on current model: ${previewReport.violations.length} violations matched`,
                      )}
                </span>
              </span>
            </div>
          )}

          {errorMsg !== null && (
            <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-400">
              {errorMsg}
            </div>
          )}
        </div>

        <div className={`flex items-center justify-end gap-2 border-t px-5 py-3 ${borderClass}`}>
          <button
            type="button"
            onClick={onClose}
            className={`rounded-xl border px-3.5 py-1.5 text-xs font-medium ${borderClass} ${mutedText}`}
          >
            {tr('取消', 'Cancel')}
          </button>
          <button
            type="button"
            data-testid="rule-editor-save-btn"
            onClick={handleSubmit}
            className="rounded-xl bg-gradient-to-r from-violet-600 to-indigo-500 px-4 py-1.5 text-xs font-semibold text-white shadow-sm hover:brightness-110"
          >
            {t('rules.saveRule')}
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalNode, document.body) : modalNode;
}
