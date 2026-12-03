import { describe, expect, it } from 'vitest';
import {
  generateSequenceMermaid,
  generateViewMermaid,
} from '../core/engine/mermaidExporter';
import { generateArchitectureRfcBundle } from '../core/engine/rfcExporter';
import {
  generateSequenceSvg,
  generateStandaloneSvg,
  sanitizeExportFilename,
} from '../core/engine/svgExporter';
import type { WorkspaceState } from '../core/schema/types';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import {
  buildExportImageFilename,
  formatExportTimestamp,
} from '../utils/exportDownload';

describe('导出工作台内核能力验证（透明底 / 去水印 / 选区裁剪 / Mermaid / RFC）', () => {
  it('sanitizeExportFilename & buildExportImageFilename：保留中英文可读名并支持手绘标识与时间戳后缀', () => {
    expect(sanitizeExportFilename('L1 系统上下文 / 核心域: v1?*')).toBe('L1-系统上下文-核心域-v1');
    expect(sanitizeExportFilename('   ...   ', 'fallback_name')).toBe('fallback_name');
    expect(sanitizeExportFilename('异步对账与库存确认')).toBe('异步对账与库存确认');

    const fixedDate = new Date(2026, 11, 3, 17, 15, 9);
    const ts = formatExportTimestamp(fixedDate);
    expect(ts).toBe('20261203-171509');
    expect(
      buildExportImageFilename({
        baseName: 'L1-系统上下文',
        themeLabel: 'light',
        format: 'png',
        scale: 2,
        styleMode: 'engineering',
        timestamp: ts,
      }),
    ).toBe('L1-系统上下文-light@2x-20261203-171509.png');
    expect(
      buildExportImageFilename({
        baseName: 'L1-系统上下文',
        themeLabel: 'light',
        format: 'png',
        scale: 2,
        styleMode: 'sketch',
        timestamp: ts,
      }),
    ).toBe('L1-系统上下文-light-sketch@2x-20261203-171509.png');
    expect(
      buildExportImageFilename({
        baseName: 'L1-系统上下文',
        themeLabel: 'dark',
        format: 'svg',
        styleMode: 'sketch',
      }),
    ).toBe('L1-系统上下文-dark-sketch.svg');
  });

  it('generateStandaloneSvg：支持透明背景、关闭右下角标、手绘风、自由批注与选区裁剪', () => {
    const ws = useWorkspaceStore.getState().workspace;
    const archView = Object.values(ws.views).find((v) => v.kind === 'architecture');
    expect(archView).toBeDefined();

    const solidDefault = generateStandaloneSvg(ws, archView!.id, 'dark');
    expect(solidDefault.svg).toContain('fill="#0B0F17"');
    expect(solidDefault.svg).toContain('export-grid-');
    expect(solidDefault.svg).toContain(archView!.name);

    const cleanTransparent = generateStandaloneSvg(ws, archView!.id, 'dark', {
      background: 'transparent',
      includeFooter: false,
      styleMode: 'sketch',
      freehandStrokes: [
        {
          id: 'stroke_1',
          color: '#38BDF8',
          width: 3,
          points: [
            { x: 100, y: 100 },
            { x: 260, y: 180 },
          ],
        },
      ],
    });
    expect(cleanTransparent.svg).not.toContain('export-grid-');
    expect(cleanTransparent.svg).not.toContain(`· ${archView!.name} · dark`);
    expect(cleanTransparent.svg).toContain('Segoe Print');
    // 纯矢量手绘路径：严禁输出易被裁剪或外部阅读器丢弃的 feDisplacementMap / <filter> / <clipPath>
    expect(cleanTransparent.svg).not.toContain('feDisplacementMap');
    expect(cleanTransparent.svg).not.toContain('<filter ');
    expect(cleanTransparent.svg).not.toContain('<clipPath ');
    expect(cleanTransparent.svg).toContain('stroke-opacity="0.48"');
    expect(cleanTransparent.svg).toContain('stroke="#38BDF8"');
    expect(cleanTransparent.height).toBeLessThanOrEqual(solidDefault.height);

    // 亮色手绘草图风应具备暖米色纸张底色、纯矢量手绘贝塞尔路径、精确圆弧色条与无引号单字体属性（兼容 QtSvg/Direct2D/浏览器）
    const sketchLight = generateStandaloneSvg(ws, archView!.id, 'light', {
      styleMode: 'sketch',
    });
    expect(sketchLight.svg).toContain('fill="#FBF8F1"');
    expect(sketchLight.svg).toContain('fill="#FFFEFA"');
    expect(sketchLight.svg).toContain('font-family="Segoe Print"');
    expect(sketchLight.svg).toContain('@supports (font-family: cursive)');
    expect(sketchLight.svg).toContain('rotate(-1.4)');
    expect(sketchLight.svg).not.toContain('<filter ');
    expect(sketchLight.svg).not.toContain('<clipPath ');
    expect(sketchLight.svg).not.toContain('!important');
    expect(sketchLight.svg).not.toContain('rgba(');
    expect(sketchLight.svg).not.toContain('dominant-baseline=');
    expect(solidDefault.svg).toContain('font-family="Segoe UI"');
    expect(solidDefault.svg).toContain('font-family="Consolas"');
    expect(solidDefault.svg).not.toContain('<clipPath ');
    expect(solidDefault.svg).not.toContain('rgba(');
    expect(solidDefault.svg).not.toContain('dominant-baseline=');

    // 选区裁剪：仅保留单个选中节点时包围盒显著缩小
    const firstNodeId = Object.keys(archView!.nodes)[0];
    expect(firstNodeId).toBeDefined();
    const cropped = generateStandaloneSvg(ws, archView!.id, 'light', {
      selectedEntityIds: [firstNodeId!],
      includeFooter: false,
    });
    expect(cropped.width).toBeLessThan(solidDefault.width);
  });

  it('generateSequenceSvg：支持透明底、隐藏角标、业务域泳道开关、域标签与副文案导出，且严格兼容 SVG 1.1', () => {
    const ws = useWorkspaceStore.getState().workspace;
    const flow = Object.values(ws.model.flows)[0];
    expect(flow).toBeDefined();

    const noLanes = generateSequenceSvg(ws, flow!.id, 'dark', {
      background: 'transparent',
      includeFooter: false,
      includeDomainLanes: false,
      styleMode: 'sketch',
    });
    expect(noLanes.svg).not.toContain('export-grid-seq-');
    expect(noLanes.svg).not.toContain('(Sequence) · dark');
    expect(noLanes.svg).toContain('font-family="Segoe Print"');
    expect(noLanes.svg).not.toContain('<clipPath');
    expect(noLanes.svg).not.toContain('<filter');
    expect(noLanes.svg).not.toContain('rgba(');
    expect(noLanes.svg).not.toContain('dominant-baseline=');

    const withLanes = generateSequenceSvg(ws, flow!.id, 'light', {
      background: 'solid',
      includeFooter: true,
      includeDomainLanes: true,
      styleMode: 'engineering',
    });
    expect(withLanes.svg).toContain('(Sequence) · light');
    expect(withLanes.svg).toContain('font-family="Segoe UI"');
    expect(withLanes.svg).toContain('font-family="Consolas"');
    expect(withLanes.svg).not.toContain('<clipPath');
    expect(withLanes.svg).not.toContain('rgba(');
  });

  it('跨视图导出（L2 业务域边界 + L3 组件边界 + ER 数据表模型）：1:1 保留边界桩、组件角色与严格 SVG 1.1 规范', () => {
    const baseWs = useWorkspaceStore.getState().workspace;
    const ws: WorkspaceState = {
      ...baseWs,
      model: {
        ...baseWs.model,
        entities: {
          ...baseWs.model.entities,
          cmp_order_handler: {
            id: 'cmp_order_handler',
            kind: 'component' as const,
            name: 'Order gRPC Handler',
            parentId: 'svc_order',
            spec: { responsibility: '接收下单 gRPC 请求并校验参数' },
          },
          cmp_order_repo: {
            id: 'cmp_order_repo',
            kind: 'component' as const,
            name: 'Order Repository',
            parentId: 'svc_order',
            spec: { responsibility: '持久化订单与明细仓储' },
          },
        },
      },
      views: {
        ...baseWs.views,
        view_l2_boundary_test: {
          schemaVersion: '0.2' as const,
          id: 'view_l2_boundary_test',
          name: 'L2 交易域边界视图',
          kind: 'architecture' as const,
          rootEntityId: 'dom_trade',
          nodes: {
            svc_order: { x: 240, y: 120 },
            svc_payment: { x: 560, y: 120 },
          },
        },
        view_l3_order_test: {
          schemaVersion: '0.2' as const,
          id: 'view_l3_order_test',
          name: 'L3 订单服务内部',
          kind: 'architecture' as const,
          rootEntityId: 'svc_order',
          nodes: {
            cmp_order_handler: { x: 240, y: 120 },
            cmp_order_repo: { x: 540, y: 120 },
          },
        },
      },
    };

    const l2Sketch = generateStandaloneSvg(ws, 'view_l2_boundary_test', 'light', {
      styleMode: 'sketch',
      includeGrid: false,
      includeFooter: false,
    });
    expect(l2Sketch.svg).toContain('L2 业务域边界');
    expect(l2Sketch.svg).toContain('上游调用');
    expect(l2Sketch.svg).toContain('font-family="Segoe Print"');
    expect(l2Sketch.svg).not.toContain('<clipPath');
    expect(l2Sketch.svg).not.toContain('<filter');
    expect(l2Sketch.svg).not.toContain('rgba(');
    expect(l2Sketch.svg).not.toContain('dominant-baseline=');

    const l3Eng = generateStandaloneSvg(ws, 'view_l3_order_test', 'light', {
      styleMode: 'engineering',
      includeGrid: false,
      includeFooter: false,
    });
    expect(l3Eng.svg).toContain('L3 内部组件边界');
    expect(l3Eng.svg).toContain('COMPONENT · HANDLER');
    expect(l3Eng.svg).toContain('COMPONENT · REPO');
    expect(l3Eng.svg).toContain('接收下单 gRPC 请求');
    expect(l3Eng.svg).not.toContain('<clipPath');
    expect(l3Eng.svg).not.toContain('rgba(');

    const l3Mmd = generateViewMermaid(ws, 'view_l3_order_test');
    expect(l3Mmd.code).toContain('subgraph svc_order["Order Service"]');

    const erView = Object.values(ws.views).find((v) => v.kind === 'er');
    expect(erView).toBeDefined();

    const erEng = generateStandaloneSvg(ws, erView!.id, 'light', {
      styleMode: 'engineering',
      includeGrid: false,
      includeFooter: false,
    });
    expect(erEng.svg).toContain('font-family="Consolas"');
    expect(erEng.svg).toContain('PK');
    expect(erEng.svg).not.toContain('<clipPath');
    expect(erEng.svg).not.toContain('rgba(');
    expect(erEng.svg).not.toContain('dominant-baseline=');

    const erSketch = generateStandaloneSvg(ws, erView!.id, 'dark', {
      styleMode: 'sketch',
      includeGrid: false,
      includeFooter: false,
    });
    expect(erSketch.svg).toContain('font-family="Segoe Print"');
    expect(erSketch.svg).not.toContain('<clipPath');
    expect(erSketch.svg).not.toContain('<filter');
    expect(erSketch.svg).not.toContain('rgba(');
  });

  it('mermaidExporter：分别确定性生成架构 flowchart、ER erDiagram 与时序 sequenceDiagram', () => {
    const ws = useWorkspaceStore.getState().workspace;
    const archView = Object.values(ws.views).find((v) => v.kind === 'architecture');
    const erView = Object.values(ws.views).find((v) => v.kind === 'er');
    const flow = Object.values(ws.model.flows)[0];

    expect(archView).toBeDefined();
    const archMmd = generateViewMermaid(ws, archView!.id, { direction: 'TD' });
    expect(archMmd.diagramType).toBe('flowchart');
    expect(archMmd.code).toContain('flowchart TD');

    if (erView !== undefined) {
      const erMmd = generateViewMermaid(ws, erView.id);
      expect(['erDiagram', 'flowchart']).toContain(erMmd.diagramType);
      expect(erMmd.code.length).toBeGreaterThan(20);
    }

    expect(flow).toBeDefined();
    const seqMmd = generateSequenceMermaid(ws, flow!.id);
    expect(seqMmd.diagramType).toBe('sequenceDiagram');
    expect(seqMmd.code).toContain('sequenceDiagram');
    expect(seqMmd.code).toContain('participant ');
  });

  it('rfcExporter：svgMode=mermaid 输出单文件零裂图 Markdown（内嵌 Mermaid 代码块）', () => {
    const ws = useWorkspaceStore.getState().workspace;
    const bundle = generateArchitectureRfcBundle(ws, {
      theme: 'light',
      svgMode: 'mermaid',
    });
    expect(bundle.markdown).toContain('```mermaid');
    expect(bundle.markdown).not.toContain('data:image/svg+xml');
    expect(bundle.html).toContain('<svg');
  });
});
