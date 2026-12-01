import type React from 'react';
import {
  AlertTriangle,
  Box,
  Cog,
  Cpu,
  Database,
  Globe,
  HardDrive,
  Hash,
  KeyRound,
  LayoutGrid,
  Link2,
  ListOrdered,
  Lock,
  Plug,
  Radio,
  ScrollText,
  Send,
  Server,
  Shield,
  Table2,
  Zap,
} from 'lucide-react';
import type { EntityKind } from '../../../core/schema/types';
import type { ContextualPresetItem } from '../palettePresets';

export const DND_ENTITY_KIND_MIME = 'application/x-arch-entity-kind';
export const DND_EXISTING_ENTITY_MIME = 'application/x-arch-existing-entity';
export const DND_COMPONENT_PRESET_MIME = 'application/x-arch-component-preset';

export interface LeftNavPaneProps {
  query: string;
  isDark: boolean;
  borderClass: string;
  mutedText: string;
  inputClass: string;
}

export function renderKindIcon(kind: EntityKind): React.ReactNode {
  const cls = 'h-4 w-4 shrink-0';
  switch (kind) {
    case 'gateway':
      return <Shield className={cls} />;
    case 'service':
      return <Server className={cls} />;
    case 'component':
      return <Box className={cls} />;
    case 'database':
      return <Database className={cls} />;
    case 'cache':
      return <Zap className={cls} />;
    case 'queue':
      return <Radio className={cls} />;
    case 'table':
      return <Table2 className={cls} />;
    case 'cache_key':
      return <KeyRound className={cls} />;
    case 'event_schema':
      return <Send className={cls} />;
    case 'domain':
      return <LayoutGrid className={cls} />;
    case 'external':
      return <Globe className={cls} />;
  }
}

export function renderPresetIcon(preset: ContextualPresetItem): React.ReactNode {
  const cls = 'h-4 w-4 shrink-0';
  switch (preset.id) {
    case 'preset_handler':
      return <Plug className={cls} />;
    case 'preset_domain':
      return <Cpu className={cls} />;
    case 'preset_worker':
      return <Cog className={cls} />;
    case 'preset_repo':
      return <HardDrive className={cls} />;
    case 'preset_er_entity':
      return <Table2 className={cls} />;
    case 'preset_er_junction':
      return <Link2 className={cls} />;
    case 'preset_er_log':
      return <ScrollText className={cls} />;
    case 'preset_cache_string':
      return <KeyRound className={cls} />;
    case 'preset_cache_hash':
      return <Hash className={cls} />;
    case 'preset_cache_zset':
      return <ListOrdered className={cls} />;
    case 'preset_cache_lock':
      return <Lock className={cls} />;
    case 'preset_event_domain':
      return <Radio className={cls} />;
    case 'preset_event_command':
      return <Send className={cls} />;
    case 'preset_event_dlq':
      return <AlertTriangle className={cls} />;
    default:
      return renderKindIcon(preset.kind);
  }
}
