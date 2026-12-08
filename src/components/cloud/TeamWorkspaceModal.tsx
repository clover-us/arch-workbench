import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  KeyRound,
  Plus,
  RefreshCw,
  Shield,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import type { CloudOrgRole } from '../../core/storage/cloudContract';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import { useI18n } from '../../utils/i18n';

export function TeamWorkspaceModal() {
  const cloud = useWorkspaceStore((s) => s.cloud);
  const theme = useWorkspaceStore((s) => s.theme);
  const closeTeamModal = useWorkspaceStore((s) => s.closeTeamModal);
  const selectTeamOrg = useWorkspaceStore((s) => s.selectTeamOrg);
  const createCloudOrg = useWorkspaceStore((s) => s.createCloudOrg);
  const createCloudOrgInvite = useWorkspaceStore((s) => s.createCloudOrgInvite);
  const revokeCloudOrgInvite = useWorkspaceStore((s) => s.revokeCloudOrgInvite);
  const acceptCloudOrgInvite = useWorkspaceStore((s) => s.acceptCloudOrgInvite);
  const updateCloudOrgMemberRole = useWorkspaceStore((s) => s.updateCloudOrgMemberRole);
  const removeCloudOrgMember = useWorkspaceStore((s) => s.removeCloudOrgMember);
  const { tr } = useI18n();

  const [newOrgName, setNewOrgName] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [inviteRole, setInviteRole] = useState<'editor' | 'viewer'>('editor');
  const [inviteEmail, setInviteEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeTeamModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [closeTeamModal]);

  const isDark = theme === 'dark';
  const borderClass = isDark ? 'border-white/[0.1]' : 'border-slate-200';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';
  const inputClass = isDark
    ? 'border-white/[0.1] bg-white/[0.04] text-slate-100 placeholder:text-slate-500'
    : 'border-slate-300 bg-white text-slate-900 placeholder:text-slate-400';

  const activeOrg = cloud.orgs.find((o) => o.id === cloud.activeTeamOrgId) ?? null;
  const isOwner = activeOrg?.role === 'owner';

  const roleLabel = (role: CloudOrgRole): string => {
    if (role === 'owner') return tr('管理员', 'Owner');
    if (role === 'editor') return tr('编辑者', 'Editor');
    return tr('只读成员', 'Viewer');
  };

  const handleCopy = async (id: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleCreateOrg = async () => {
    if (newOrgName.trim().length < 2) {
      setError(tr('团队名称至少需要 2 个字符', 'Team name must be at least 2 characters'));
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const created = await createCloudOrg(newOrgName.trim());
      if (created !== null) {
        setNewOrgName('');
        setNotice(tr(`已创建团队「${created.name}」`, `Created team "${created.name}"`));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleJoinOrg = async () => {
    if (joinCode.trim() === '') return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const joined = await acceptCloudOrgInvite(joinCode.trim());
      if (joined !== null) {
        setJoinCode('');
        setNotice(
          tr(
            `已加入团队「${joined.name}」（角色：${roleLabel(joined.role)}）`,
            `Joined "${joined.name}" as ${roleLabel(joined.role)}`,
          ),
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateInvite = async () => {
    if (activeOrg === null) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const inv = await createCloudOrgInvite({
        orgId: activeOrg.id,
        role: inviteRole,
        email: inviteEmail.trim() !== '' ? inviteEmail.trim() : null,
        maxUses: 10,
        expiresInDays: 7,
      });
      if (inv !== null) {
        setInviteEmail('');
        await handleCopy(inv.id, inv.code);
        setNotice(tr('邀请码已生成并复制到剪贴板', 'Invite code created and copied to clipboard'));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRoleChange = async (userId: string, nextRole: CloudOrgRole) => {
    if (activeOrg === null) return;
    setError(null);
    setNotice(null);
    try {
      await updateCloudOrgMemberRole(activeOrg.id, userId, nextRole);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRemoveMember = async (userId: string) => {
    if (activeOrg === null) return;
    setError(null);
    setNotice(null);
    try {
      await removeCloudOrgMember(activeOrg.id, userId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeTeamModal();
      }}
    >
      <div
        data-testid="team-workspace-modal"
        className={`flex max-h-[86vh] w-full max-w-[780px] flex-col overflow-hidden rounded-2xl border shadow-2xl ${
          isDark
            ? 'border-white/[0.12] bg-[#0f1624] text-slate-100'
            : 'border-slate-200 bg-white text-slate-900'
        }`}
      >
        {/* Header */}
        <div className={`flex items-center justify-between border-b px-5 py-3.5 ${borderClass}`}>
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-500/15 text-indigo-400">
              <Users className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-[14px] font-semibold">
                {tr('团队空间与角色权限 (RBAC)', 'Team Workspaces & RBAC')}
              </h2>
              <p className={`text-[11px] ${mutedText}`}>
                {tr(
                  '创建团队共享架构图谱，通过邀请码分配编辑者或只读评审权限',
                  'Collaborate in shared team spaces with invite codes and role-based permissions',
                )}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={closeTeamModal}
            aria-label={tr('关闭', 'Close')}
            className={`rounded-lg p-1.5 transition-colors ${
              isDark ? 'text-slate-400 hover:bg-white/[0.08] hover:text-white' : 'text-slate-500 hover:bg-slate-100'
            }`}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {(error !== null || notice !== null) && (
          <div className="px-5 pt-3">
            {error !== null && (
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-400">
                {error}
              </div>
            )}
            {notice !== null && (
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[12px] text-emerald-400">
                {notice}
              </div>
            )}
          </div>
        )}

        {/* Body split: left orgs + create/join, right org members + invites */}
        <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden md:grid-cols-[250px_1fr]">
          {/* Left column */}
          <div className={`flex flex-col gap-4 overflow-y-auto border-b p-4 md:border-r md:border-b-0 ${borderClass}`}>
            <div>
              <div className={`mb-2 text-[11px] font-medium uppercase tracking-wider ${mutedText}`}>
                {tr('我的团队空间', 'My Teams')} ({cloud.orgs.length})
              </div>
              <div className="space-y-1.5">
                {cloud.orgs.length === 0 ? (
                  <div className={`rounded-lg border border-dashed p-3 text-[12px] ${borderClass} ${mutedText}`}>
                    {tr('暂未加入任何团队空间', 'No team workspaces yet')}
                  </div>
                ) : (
                  cloud.orgs.map((org) => {
                    const selected = org.id === cloud.activeTeamOrgId;
                    return (
                      <button
                        key={org.id}
                        type="button"
                        data-testid={`team-org-item-${org.id}`}
                        onClick={() => void selectTeamOrg(org.id)}
                        className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left transition-colors ${
                          selected
                            ? 'border-indigo-500/50 bg-indigo-500/15 text-indigo-300'
                            : isDark
                              ? 'border-white/[0.06] bg-white/[0.02] hover:bg-white/[0.06]'
                              : 'border-slate-200 bg-slate-50 hover:bg-slate-100'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="truncate text-[12.5px] font-medium">{org.name}</div>
                          <div className={`text-[10.5px] ${mutedText}`}>
                            {org.memberCount} {tr('人', 'members')} · {org.projectCount}{' '}
                            {tr('项目', 'projects')}
                          </div>
                        </div>
                        <span className="ml-2 shrink-0 rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-medium text-indigo-400">
                          {roleLabel(org.role)}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* Create team */}
            <div className={`border-t pt-3.5 ${borderClass}`}>
              <div className={`mb-1.5 text-[11px] font-medium ${mutedText}`}>
                {tr('新建团队空间', 'Create Team')}
              </div>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  data-testid="team-create-name-input"
                  value={newOrgName}
                  onChange={(e) => setNewOrgName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleCreateOrg();
                  }}
                  placeholder={tr('例如：核心交易架构组', 'e.g. Core Platform')}
                  className={`min-w-0 flex-1 rounded-lg border px-2.5 py-1.5 text-[12px] outline-none focus:border-indigo-500 ${inputClass}`}
                />
                <button
                  type="button"
                  data-testid="team-create-submit-btn"
                  disabled={busy || newOrgName.trim().length < 2}
                  onClick={() => void handleCreateOrg()}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-[12px] font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {tr('创建', 'New')}
                </button>
              </div>
            </div>

            {/* Join by invite code */}
            <div className={`border-t pt-3.5 ${borderClass}`}>
              <div className={`mb-1.5 flex items-center gap-1 text-[11px] font-medium ${mutedText}`}>
                <KeyRound className="h-3 w-3" />
                {tr('使用邀请码加入', 'Join via Invite Code')}
              </div>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  data-testid="team-join-code-input"
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleJoinOrg();
                  }}
                  placeholder="aw_inv_..."
                  className={`min-w-0 flex-1 rounded-lg border px-2.5 py-1.5 font-mono text-[11.5px] outline-none focus:border-indigo-500 ${inputClass}`}
                />
                <button
                  type="button"
                  data-testid="team-join-submit-btn"
                  disabled={busy || joinCode.trim() === ''}
                  onClick={() => void handleJoinOrg()}
                  className={`shrink-0 rounded-lg border px-2.5 py-1.5 text-[12px] font-medium transition-colors disabled:opacity-40 ${
                    isDark
                      ? 'border-white/[0.12] bg-white/[0.06] hover:bg-white/[0.12]'
                      : 'border-slate-300 bg-slate-100 hover:bg-slate-200'
                  }`}
                >
                  {tr('加入', 'Join')}
                </button>
              </div>
            </div>
          </div>

          {/* Right column: Selected Org Details */}
          <div className="flex flex-col gap-4 overflow-y-auto p-5">
            {activeOrg === null ? (
              <div className={`flex flex-1 flex-col items-center justify-center py-12 text-center ${mutedText}`}>
                <Users className="mb-2 h-8 w-8 opacity-40" />
                <div className="text-[13px] font-medium">
                  {tr('选择或创建一个团队空间', 'Select or create a team workspace')}
                </div>
                <p className="mt-1 max-w-xs text-[11.5px] opacity-80">
                  {tr(
                    '团队内的云端架构图谱将根据成员角色自动控制推送、回滚、分享与评审权限。',
                    'Team cloud projects enforce push, rollback, share, and review permissions by role.',
                  )}
                </p>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-[15px] font-semibold">{activeOrg.name}</h3>
                      <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10.5px] font-medium text-indigo-400">
                        {roleLabel(activeOrg.role)}
                      </span>
                    </div>
                    <div className={`font-mono text-[11px] ${mutedText}`}>{activeOrg.slug}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void selectTeamOrg(activeOrg.id)}
                    title={tr('刷新成员与邀请', 'Refresh')}
                    className={`rounded-lg border p-1.5 transition-colors ${borderClass} ${mutedText} hover:text-indigo-400`}
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${cloud.loadingTeamDetails ? 'animate-spin' : ''}`} />
                  </button>
                </div>

                {/* Members */}
                <div>
                  <div className={`mb-2 flex items-center gap-1.5 text-[11.5px] font-semibold ${mutedText}`}>
                    <Shield className="h-3.5 w-3.5" />
                    {tr('团队成员', 'Members')} ({cloud.activeOrgMembers.length})
                  </div>
                  <div className="space-y-1.5">
                    {cloud.activeOrgMembers.map((m) => {
                      const isSelf = m.userId === cloud.user?.id;
                      return (
                        <div
                          key={m.userId}
                          className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 ${borderClass}`}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 text-[12.5px] font-medium">
                              <span className="truncate">{m.displayName}</span>
                              {isSelf && (
                                <span className={`text-[10px] ${mutedText}`}>
                                  ({tr('我', 'You')})
                                </span>
                              )}
                            </div>
                            <div className={`truncate text-[11px] ${mutedText}`}>{m.email}</div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            {isOwner ? (
                              <select
                                aria-label={tr('成员角色', 'Member role')}
                                value={m.role}
                                onChange={(e) =>
                                  void handleRoleChange(m.userId, e.target.value as CloudOrgRole)
                                }
                                className={`rounded-md border px-2 py-1 text-[11.5px] outline-none ${inputClass}`}
                              >
                                <option value="owner">{tr('管理员', 'Owner')}</option>
                                <option value="editor">{tr('编辑者', 'Editor')}</option>
                                <option value="viewer">{tr('只读成员', 'Viewer')}</option>
                              </select>
                            ) : (
                              <span className={`rounded px-2 py-0.5 text-[11px] ${mutedText}`}>
                                {roleLabel(m.role)}
                              </span>
                            )}
                            {(isOwner || isSelf) && (
                              <button
                                type="button"
                                onClick={() => void handleRemoveMember(m.userId)}
                                title={isSelf ? tr('退出团队', 'Leave team') : tr('移除成员', 'Remove member')}
                                className="rounded-md p-1 text-slate-400 hover:bg-rose-500/15 hover:text-rose-400"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Invites (Owner only) */}
                {isOwner && (
                  <div className={`border-t pt-4 ${borderClass}`}>
                    <div className={`mb-2 flex items-center gap-1.5 text-[11.5px] font-semibold ${mutedText}`}>
                      <UserPlus className="h-3.5 w-3.5" />
                      {tr('生成团队邀请码', 'Team Invite Codes')}
                    </div>
                    <div className="mb-3 flex flex-wrap items-center gap-2">
                      <select
                        data-testid="team-invite-role-select"
                        aria-label={tr('邀请角色', 'Invite role')}
                        value={inviteRole}
                        onChange={(e) => setInviteRole(e.target.value as 'editor' | 'viewer')}
                        className={`rounded-lg border px-2.5 py-1.5 text-[12px] outline-none ${inputClass}`}
                      >
                        <option value="editor">{tr('编辑者（可推送/回滚/分享）', 'Editor (Push/Rollback/Share)')}</option>
                        <option value="viewer">{tr('只读成员（仅查看与评论）', 'Viewer (Read & Comment)')}</option>
                      </select>
                      <input
                        type="email"
                        value={inviteEmail}
                        onChange={(e) => setInviteEmail(e.target.value)}
                        placeholder={tr('限定邮箱（可选）', 'Restrict email (optional)')}
                        className={`min-w-[160px] flex-1 rounded-lg border px-2.5 py-1.5 text-[12px] outline-none focus:border-indigo-500 ${inputClass}`}
                      />
                      <button
                        type="button"
                        data-testid="team-create-invite-btn"
                        disabled={busy}
                        onClick={() => void handleCreateInvite()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        {tr('生成邀请码', 'Create Invite')}
                      </button>
                    </div>

                    <div className="space-y-1.5">
                      {cloud.activeOrgInvites.length === 0 ? (
                        <div className={`text-[11.5px] ${mutedText}`}>
                          {tr('暂无邀请码，点击上方按钮生成一个 7 天有效的邀请码。', 'No invite codes yet.')}
                        </div>
                      ) : (
                        cloud.activeOrgInvites.map((inv) => {
                          const revoked = inv.revokedAt !== null;
                          return (
                            <div
                              key={inv.id}
                              className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-[11.5px] ${borderClass} ${
                                revoked ? 'opacity-50' : ''
                              }`}
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <code className="truncate font-mono text-[11.5px] text-indigo-400">
                                    {inv.code}
                                  </code>
                                  <span className="rounded bg-slate-500/15 px-1.5 py-0.5 text-[10px]">
                                    {roleLabel(inv.role)}
                                  </span>
                                  {revoked && (
                                    <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] text-rose-400">
                                      {tr('已撤销', 'Revoked')}
                                    </span>
                                  )}
                                </div>
                                <div className={`mt-0.5 text-[10.5px] ${mutedText}`}>
                                  {tr('已使用', 'Used')} {inv.usedCount}/{inv.maxUses}
                                  {inv.email !== null ? ` · ${inv.email}` : ''}
                                </div>
                              </div>
                              {!revoked && (
                                <div className="flex shrink-0 items-center gap-1">
                                  <button
                                    type="button"
                                    data-testid={`team-copy-invite-${inv.id}`}
                                    onClick={() => void handleCopy(inv.id, inv.code)}
                                    title={tr('复制邀请码', 'Copy invite code')}
                                    className="rounded-md p-1.5 text-slate-400 hover:bg-indigo-500/15 hover:text-indigo-400"
                                  >
                                    {copiedId === inv.id ? (
                                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                                    ) : (
                                      <Copy className="h-3.5 w-3.5" />
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void revokeCloudOrgInvite(activeOrg.id, inv.id)}
                                    title={tr('撤销邀请码', 'Revoke invite')}
                                    className="rounded-md p-1.5 text-slate-400 hover:bg-rose-500/15 hover:text-rose-400"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
