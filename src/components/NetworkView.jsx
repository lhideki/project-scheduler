import React, { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef } from "react";
import { LayoutGrid } from "lucide-react";
import { buildFlatList } from "../lib/taskTree.js";
import { formatDepLabel, dependencyKey } from "../lib/deps.js";
import { generateOccurrences } from "../lib/recurrence.js";
import { createLabelReservation } from "../lib/networkLabels.js";
import { startPointerDrag, svgPointFromRef } from "../dom/pointerDrag.js";
import { NetworkDependencyEditor } from "./NetworkDependencyEditor.jsx";
import { IconBtn } from "./IconBtn.jsx";
import { useI18n } from "./I18nProvider.jsx";

/* =========================================================================================
   9. ネットワーク図（依存関係図）ビュー
   ========================================================================================= */
const NETWORK_PALETTE = ["#6366F1", "#F59E0B", "#10B981", "#EC4899", "#0EA5E9", "#8B5CF6", "#EF4444", "#14B8A6"];

export function NetworkView({ tasks, setTasks, schedule, selectedId, setSelectedId }) {
  const { t: tr, fmtDate } = useI18n();
  const byId = useMemo(() => Object.fromEntries(tasks.map(t => [t.id, t])), [tasks]);
  // 最上位（ルート）グループごとに色を割り当てる：配下のノードの左端に同じ色のアクセントを付け、
  // アウトライン上どの大分類に属するかを一目で分かるようにする。
  const topAncestorId = useCallback((id) => {
    let cur = byId[id];
    if (!cur) return id;
    let top = cur;
    let guard = 0;
    while (top.parentId && byId[top.parentId] && guard < 50) { top = byId[top.parentId]; guard++; }
    return top.id;
  }, [byId]);
  const rootGroups = useMemo(() => tasks.filter(t => !t.parentId), [tasks]);
  const hasLegend = rootGroups.length > 1;
  const legendRef = useRef(null);
  const [legendOverflows, setLegendOverflows] = useState(true);
  // Only a scrollable legend needs a tab stop and a separate scrolling layer.
  // Observe the full list too: changing names can reflow rows under a fixed cap.
  useLayoutEffect(() => {
    const el = legendRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => setLegendOverflows(el.scrollHeight > el.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, [hasLegend]);

  const outlineColor = useMemo(() => {
    const map = {};
    rootGroups.forEach((t, i) => { map[t.id] = NETWORK_PALETTE[i % NETWORK_PALETTE.length]; });
    return map;
  }, [rootGroups]);
  const colorFor = useCallback((id) => outlineColor[topAncestorId(id)] || "#94A3B8", [outlineColor, topAncestorId]);

  const nodeW = 168, nodeH = 56, indentW = nodeW + 40, rowGap = 26;

  // レイアウトはアウトライン（WBS階層）を主軸にする：縦位置はWBS表と同じ並び順（親グループの
  // 直後にその子が続く）、横位置はアウトライン上の階層の深さ（インデント）。依存関係は
  // グループ⇄グループ／タスク⇄タスク／グループ⇄タスクのいずれでも、この配置の上に
  // オーバーレイの矢印として描画する（依存関係の矢印は階層をまたいで自由に結ばれる）。
  const flatOutline = useMemo(() => buildFlatList(tasks, new Set()), [tasks]);
  const allNodes = flatOutline;
  const edges = useMemo(() => tasks.flatMap(task => {
    // Imported plans can have several constraints from the same source, even
    // on the same occurrence. Keep the exact slot through type/lag edits and
    // close the editor if Undo adds or removes a sibling constraint.
    const links = (deps, targetDate) => {
      const seen = new Map();
      return deps.map((dep, slot) => {
        // Other sources can be reordered without changing this arrow's key or label lane.
        const source = dependencyKey(dep);
        const ordinal = seen.get(source) || 0;
        seen.set(source, ordinal + 1);
        return { task, dep, targetDate, slot, count: deps.length,
          key: JSON.stringify([task.id, targetDate, source, deps.length, ordinal]) };
      });
    };
    const shared = links(task.predecessors || [], null);
    if (!task.recurrence) return shared;
    const active = new Set(generateOccurrences(task).occurrences.map(o => o.occurrenceDate));
    return [...shared, ...Object.entries(task.occurrenceOverrides || {}).flatMap(([date, override]) => active.has(date) && Array.isArray(override.predecessors)
      ? links(override.predecessors, date) : [])];
  }), [tasks]);

  // ドラッグ中は表示用の座標だけを変える。集計は子から親へ一度だけ行う。
  const leafCounts = useMemo(() => {
    const counts = new Map();
    for (let i = flatOutline.length - 1; i >= 0; i--) {
      const t = flatOutline[i];
      if (t.parentId) counts.set(t.parentId, (counts.get(t.parentId) || 0) + (counts.get(t.id) || 1));
    }
    return counts;
  }, [flatOutline]);
  const [nodeDrag, setNodeDrag] = useState(null);
  const positions = useMemo(() => {
    const pos = {};
    flatOutline.forEach((t, i) => {
      // 古い計画で画面外や片方だけの座標があっても、保存値を変更せずその軸を自動配置に戻す。
      pos[t.id] = nodeDrag?.id === t.id ? nodeDrag : {
        x: t.diagX != null && t.diagX >= 0 ? t.diagX : t.level * indentW + 30,
        y: t.diagY != null && t.diagY >= 0 ? t.diagY : i * (nodeH + rowGap) + 30,
      };
    });
    return pos;
  }, [flatOutline, nodeDrag]);

  // Parallel references share raw series nodes, but each original-date edge must
  // remain independently visible and selectable. Reserve a label lane beyond all
  // nodes, and stack bundles deterministically instead of overlaying their labels.
  const edgeLayout = useMemo(() => {
    const bundles = new Map();
    edges.forEach(edge => {
      if (!positions[edge.dep.id] || !positions[edge.task.id]) return;
      const pair = JSON.stringify([edge.dep.id, edge.task.id]);
      if (!bundles.has(pair)) bundles.set(pair, []);
      const label = `${edge.dep.occurrenceDate ? `@${edge.dep.occurrenceDate} ` : ""}${formatDepLabel(edge.dep)}${edge.targetDate ? ` → @${edge.targetDate}` : ""}`;
      bundles.get(pair).push({ ...edge, label, labelWidth: Math.max(36, label.length * 6) });
    });
    const groups = [...bundles.entries()].map(([key, bundle]) => {
      bundle.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
      const first = bundle[0];
      const midpoint = (positions[first.dep.id].y + positions[first.task.id].y + nodeH) / 2;
      return { key, bundle, midpoint };
    }).sort((a, b) => a.midpoint - b.midpoint || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const nodes = Object.values(positions);
    const reserve = createLabelReservation(nodes, nodeW, nodeH);
    let rightEdge = nodes.reduce((max, p) => Math.max(max, p.x + nodeW), 0);
    let laneWidth = 36;
    for (const group of groups) {
      const { bundle, midpoint } = group;
      const { dep, task, labelWidth } = bundle[0];
      const middleX = (positions[dep.id].x + nodeW + positions[task.id].x) / 2;
      group.inLane = bundle.length > 1 || dep.id === task.id || !reserve(middleX, midpoint, labelWidth);
      if (group.inLane) {
        for (const edge of bundle) laneWidth = Math.max(laneWidth, edge.labelWidth);
      } else rightEdge = Math.max(rightEdge, middleX + labelWidth / 2);
    }
    const laneX = rightEdge + 30 + laneWidth / 2;
    let laneBottom = -8;
    return groups.flatMap(({ bundle, midpoint, inLane: parallel }) => {
      const selfOffset = bundle[0].dep.id === bundle[0].task.id ? 24 : 0;
      const top = parallel ? Math.max(18, midpoint - selfOffset - (bundle.length - 1) * 12, laneBottom + 26) : midpoint;
      if (parallel) laneBottom = top + (bundle.length - 1) * 24;
      return bundle.map((edge, index) => {
        const p = positions[edge.dep.id], s = positions[edge.task.id];
        const x1 = p.x + nodeW, y1 = p.y + nodeH / 2, y2 = s.y + nodeH / 2;
        const x2 = parallel ? s.x + nodeW : s.x;
        const lx = parallel ? laneX : (x1 + x2) / 2;
        const ly = parallel ? top + index * 24 : (y1 + y2) / 2;
        const d = parallel
          ? `M${x1},${y1} C${lx},${y1} ${lx},${ly} ${lx},${ly} C${lx},${ly} ${lx},${y2} ${x2},${y2}`
          : x2 > x1 ? `M${x1},${y1} C${lx},${y1} ${lx},${y2} ${x2},${y2}` : `M${x1},${y1} C${x1 + 60},${y1} ${x2 - 60},${y2} ${x2},${y2}`;
        return { ...edge, lx, ly, d, parallel };
      });
    });
  }, [edges, positions]);
  // 手動配置したノードの右側の接続ハンドルと、依存ラベルまでスクロールできるようにする。
  let width = 700, height = Math.max(400, flatOutline.length * (nodeH + rowGap) + 60);
  for (const p of Object.values(positions)) {
    width = Math.max(width, p.x + indentW + 30);
    height = Math.max(height, p.y + nodeH + 30);
  }
  for (const edge of edgeLayout) {
    width = Math.max(width, edge.lx + edge.labelWidth / 2 + 30);
    height = Math.max(height, edge.ly + 30);
  }

  // 描画領域（画面）いっぱいを使う：コンテナの実サイズをResizeObserverで追跡し、
  // ノード配置から求めた必要サイズより広ければキャンバスをその分まで広げる。
  // ウィンドウ／パネルのリサイズにも自動で追従する。
  const containerRef = useRef(null);
  const [viewSize, setViewSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(entries => {
      for (const entry of entries) {
        const cr = entry.contentRect;
        setViewSize({ w: cr.width, h: cr.height });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // 端までスクロールした状態でノードを内側へ動かしても、描画領域の縮小で
  // スクロール位置がずれてドラッグ量に加算されないよう、表示中の範囲を維持する。
  const [scrollBounds, setScrollBounds] = useState({ w: 0, h: 0 });
  const svgWidth = Math.max(width, viewSize.w, scrollBounds.w);
  const svgHeight = Math.max(height, viewSize.h - 40, scrollBounds.h); // 40 = 上部の操作説明バーの高さ分

  const [edgeEdit, setEdgeEdit] = useState(null);
  const [linkDrag, setLinkDrag] = useState(null); // ドラッグによる依存関係作成（ガントチャートと同じ操作性）
  const svgRef = useRef(null);
  const opener = useRef(null);
  // Only the identity is local. Read type, lag and label position from the
  // current plan, including both original dates for an occurrence edge.
  const activeEdge = edgeEdit && edgeLayout.find(edge => edge.key === edgeEdit);
  useEffect(() => {
    if (edgeEdit && !activeEdge) setEdgeEdit(null);
  }, [edgeEdit, activeEdge]);
  function closeEditor() {
    setEdgeEdit(null);
    if (opener.current?.isConnected) opener.current.focus();
  }
  function editLabel({ task, dep, label }) {
    return tr("network.editDependency", { from: byId[dep.id]?.name || dep.id, to: task.name, label });
  }

  function findNodeAt(x, y) {
    for (const t of allNodes) {
      const p = positions[t.id];
      if (!p) continue;
      if (x >= p.x && x <= p.x + nodeW && y >= p.y && y <= p.y + nodeH) return t;
    }
    return null;
  }
  function startLinkDrag(e, fromId, startX, startY) {
    e.stopPropagation();
    e.preventDefault();
    const p0 = svgPointFromRef(svgRef, e);
    setLinkDrag({ fromId, x1: startX, y1: startY, x2: p0.x, y2: p0.y });
    startPointerDrag(e, {
      onMove: (ev) => {
        const p = svgPointFromRef(svgRef, ev);
        setLinkDrag(prev => (prev ? { ...prev, x2: p.x, y2: p.y } : prev));
      },
      onEnd: (ev) => {
        const p = svgPointFromRef(svgRef, ev);
        const targetTask = findNodeAt(p.x, p.y);
        if (targetTask && targetTask.id !== fromId) {
          setTasks(prev => prev.map(t => {
            if (t.id !== targetTask.id) return t;
            const already = (t.predecessors || []).some(d => d.id === fromId && !d.occurrenceDate);
            if (already) return t; // 既存の依存関係と重複させない
            return { ...t, predecessors: [...(t.predecessors || []), { id: fromId, type: "FS", lag: 0 }] };
          }));
        }
        setLinkDrag(null);
      },
      onCancel: () => setLinkDrag(null),
    });
  }

  function onNodePointerDown(e, id) {
    if (!e.isPrimary || e.button !== 0) return;
    e.preventDefault(); // ノード名のテキスト選択が次のドラッグを奪わないようにする。
    e.stopPropagation();
    setSelectedId(id);
    const orig = positions[id];
    if (!orig) return;
    const start = svgPointFromRef(svgRef, e);
    let moved = false;
    function position(ev) {
      const p = svgPointFromRef(svgRef, ev);
      return { id, x: Math.max(0, orig.x + (p.x - start.x)), y: Math.max(0, orig.y + (p.y - start.y)) };
    }
    startPointerDrag(e, {
      onMove: ev => {
        if (ev.pointerId !== e.pointerId) return;
        if (!moved) {
          const host = containerRef.current;
          if (!host) return;
          setScrollBounds({ w: host.scrollLeft ? svgWidth : 0, h: host.scrollTop ? svgHeight : 0 });
          moved = true;
        }
        setNodeDrag(position(ev));
      },
      onEnd: ev => {
        setNodeDrag(null);
        if (!moved || ev.pointerId !== e.pointerId) return;
        const { x, y } = position(ev);
        if (x === orig.x && y === orig.y) return;
        // 確定した移動だけを1回のUndo・自動保存の単位にする。
        setTasks(prev => prev.map(t => t.id === id ? { ...t, diagX: x, diagY: y } : t));
      },
      onCancel: () => setNodeDrag(null),
    });
  }

  function mutateEdge(edge, change) {
    setTasks(prev => prev.map(task => {
      if (task.id !== edge.task.id) return task;
      const target = edge.targetDate ? task.occurrenceOverrides?.[edge.targetDate] : task;
      const deps = target?.predecessors;
      if (deps?.length !== edge.count || dependencyKey(deps[edge.slot]) !== dependencyKey(edge.dep)) return task;
      const updated = { ...target, predecessors: change(deps) };
      return edge.targetDate
        ? { ...task, occurrenceOverrides: { ...task.occurrenceOverrides, [edge.targetDate]: updated } }
        : updated;
    }));
  }
  function removeEdge(edge) {
    mutateEdge(edge, deps => deps.filter((_, index) => index !== edge.slot));
    setEdgeEdit(null);
  }
  function updateEdge(edge, patch) {
    mutateEdge(edge, deps => deps.map((dep, index) => index === edge.slot ? { ...dep, ...patch } : dep));
  }
  // 整頓表示：ドラッグで動かした位置（diagX/diagY）をすべて解除し、WBS番号順（アウトライン）に
  // 基づく自動配置に戻す。
  function tidyLayout() {
    setScrollBounds({ w: 0, h: 0 });
    setTasks(prev => prev.map(t => {
      if (t.diagX == null && t.diagY == null) return t;
      const { diagX, diagY, ...rest } = t;
      return rest;
    }));
  }

  return (
    <div ref={containerRef} className="h-full overflow-auto bg-slate-50 relative">
      <div className="sticky top-0 left-0 z-10 bg-white border-b border-slate-200 px-3 py-2 text-xs text-slate-500 flex">
        <div className="flex min-w-0 items-center gap-2.5 ml-auto [&>button]:min-w-max">
          <IconBtn icon={LayoutGrid} label={tr("network.tidy")} onClick={tidyLayout} small />
          {hasLegend && (
            <div ref={legendRef} role="region" aria-label={tr("network.legend")} tabIndex={legendOverflows ? 0 : undefined}
              className={"min-w-0 max-h-[min(5rem,20vh)] " + (legendOverflows
                ? "overflow-auto overscroll-contain focus-visible:outline-2 focus-visible:outline-indigo-600"
                : "overflow-hidden")}>
              <div className="flex flex-wrap items-center gap-2.5">
                {rootGroups.map(g => (
                  <span key={g.id} className="max-w-full flex items-center gap-1 text-[11px] wrap-anywhere">
                    <span style={{ width: 8, height: 8, borderRadius: 2, background: outlineColor[g.id] }} className="shrink-0" />
                    {g.name}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
      {/* Anchor the editor at the SVG origin, even when the legend wraps. */}
      {activeEdge && (
        <div className="relative h-0">
          <NetworkDependencyEditor key={activeEdge.key} edge={activeEdge} label={editLabel(activeEdge)}
            onUpdate={patch => updateEdge(activeEdge, patch)}
            onRemove={() => removeEdge(activeEdge)} onClose={closeEditor} />
        </div>
      )}
      <svg ref={svgRef} width={svgWidth} height={svgHeight} onClick={() => setEdgeEdit(null)}>
        <defs>
          <marker id="arrow2" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
            <path d="M0,0 L7,3.5 L0,7 Z" fill="#94A3B8" />
          </marker>
          <marker id="arrow2c" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
            <path d="M0,0 L7,3.5 L0,7 Z" fill="#EF4444" />
          </marker>
          <marker id="arrowLink" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
            <path d="M0,0 L7,3.5 L0,7 Z" fill="#4F46E5" />
          </marker>
        </defs>
        {/* グループ→直下の子タスクへの構造線（依存関係の矢印とは別に、アウトライン上の親子関係を表す） */}
        {allNodes.map(t => {
          if (!t.parentId) return null;
          const parentPos = positions[t.parentId], childPos = positions[t.id];
          if (!parentPos || !childPos) return null;
          const x1 = parentPos.x + 18, y1 = parentPos.y + nodeH;
          const y2 = childPos.y + nodeH / 2, x2 = childPos.x;
          return (
            <path key={"contain_" + t.id} d={`M${x1},${y1} L${x1},${y2} L${x2},${y2}`}
              stroke="#CBD5E1" strokeWidth={1.2} fill="none" strokeDasharray="3,2" />
          );
        })}
        {linkDrag && (() => {
          const targetTask = findNodeAt(linkDrag.x2, linkDrag.y2);
          if (!targetTask || targetTask.id === linkDrag.fromId) return null;
          const p = positions[targetTask.id];
          if (!p) return null;
          return <rect x={p.x} y={p.y} width={nodeW} height={nodeH} rx={8} fill="#EEF2FF" stroke="#4F46E5" strokeWidth={1.5} strokeDasharray="3,2" />;
        })()}
        {/* Draw every connector before every label, so later parallel paths never
            cross an earlier label's text or intercept its edit target. */}
        {edgeLayout.map(({ task: t, dep, key, d }) => {
          const critical = schedule.get(dep.id)?.critical && schedule.get(t.id)?.critical;
          return <path key={key} d={d} data-network-edge-path={key} stroke={critical ? "#EF4444" : "#94A3B8"} strokeWidth={critical ? 1.8 : 1.3} fill="none" markerEnd={critical ? "url(#arrow2c)" : "url(#arrow2)"} />;
        })}
        {edgeLayout.map(({ task: t, dep, targetDate, key, label, labelWidth, lx, ly, parallel }) => {
          const critical = schedule.get(dep.id)?.critical && schedule.get(t.id)?.critical;
          const name = editLabel({ task: t, dep, label });
          const openEditor = e => { opener.current = e.currentTarget; setEdgeEdit(key); };
          return (
            <g key={key}>
              <g data-network-edge={key} data-network-from={dep.id} data-network-to={t.id}
                data-source-occurrence={dep.occurrenceDate} data-target-occurrence={targetDate || undefined} data-parallel-edge={parallel || undefined}
                role="button" tabIndex={0} aria-label={name} aria-expanded={edgeEdit === key} className="focus-visible:outline-2 focus-visible:outline-indigo-600" style={{ cursor: "pointer" }}
                onClick={e => { e.stopPropagation(); openEditor(e); }}
                onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); openEditor(e); } }}>
                <title>{name}</title>
                <rect x={lx - labelWidth / 2} y={ly - 9} width={labelWidth} height={parallel ? 18 : 16} rx={3} fill="white" stroke="#E2E8F0" />
                <text x={lx} y={ly + 3} fontSize={9.5} textAnchor="middle" fill={critical ? "#DC2626" : "#64748B"}>{label}</text>
              </g>
            </g>
          );
        })}
        {allNodes.map(t => {
          const p = positions[t.id]; if (!p) return null;
          const s = schedule.get(t.id);
          const isSel = selectedId === t.id;
          const isGroup = t.hasChildren;
          return (
            <g key={t.id} transform={`translate(${p.x},${p.y})`} onPointerDown={e => onNodePointerDown(e, t.id)} style={{ cursor: "grab", touchAction: "none" }}>
              <rect width={nodeW} height={nodeH} rx={8}
                fill={!isGroup && t.milestone ? "#FFFBEB" : s?.critical ? "#FEF2F2" : isGroup ? "#F8FAFC" : "white"}
                stroke={isSel ? "#4F46E5" : s?.critical ? "#EF4444" : "#CBD5E1"} strokeWidth={isSel ? 2 : 1.2}
                strokeDasharray={isGroup ? "4,2" : undefined} />
              <rect x={4} y={6} width={4} height={nodeH - 12} rx={2} fill={colorFor(t.id)} opacity={0.85} />
              <text x={16} y={20} fontSize={11.5} fontWeight={600} fill="#1E293B">{t.name.length > 15 ? t.name.slice(0, 15) + "…" : t.name}</text>
              <text x={16} y={36} fontSize={9.5} fill="#64748B">{tr("gantt.tooltip.period", { start: fmtDate(s?.schedStart), finish: fmtDate(s?.schedFinish) })}</text>
              <text x={16} y={48} fontSize={9.5} fill={s?.critical ? "#DC2626" : "#94A3B8"}>
                {isGroup
                  ? tr("network.group", { count: leafCounts.get(t.id) })
                  : t.milestone
                    ? (t.milestoneMode === "fixed" ? tr("network.fixedMilestone") : tr("network.milestone"))
                    : t.recurrence ? tr("recurrence.networkCount", { count: s?.occurrences?.length || 0 }) : tr("network.float", { days: String(s?.float ?? "-") })}
              </text>
              <circle cx={nodeW} cy={nodeH / 2} r={5} fill="white" stroke="#4F46E5" strokeWidth={1.5}
                style={{ cursor: "crosshair" }}
                onPointerDown={e => startLinkDrag(e, t.id, p.x + nodeW, p.y + nodeH / 2)} />
            </g>
          );
        })}
        {linkDrag && (
          <path d={`M${linkDrag.x1},${linkDrag.y1} L${linkDrag.x2},${linkDrag.y2}`}
            stroke="#4F46E5" strokeWidth={1.5} strokeDasharray="4,3" fill="none" markerEnd="url(#arrowLink)" />
        )}
      </svg>
    </div>
  );
}
