/**
 * 다중 루트 분기 히스토리 포레스트 순수 연산 모듈 (Zero DOM / Zero Chrome 의존)
 */
import { diffRemixOutputs } from './slots';
import type { HistoryNode, RemixDiffResult, RemixVariantLabel } from './types';

const VARIANT_SORT_ORDER: Record<RemixVariantLabel, number> = {
  conservative: 0,
  balanced: 1,
  bold: 2,
};

/** 같은 3안 비교 그룹(`variantGroupId`)에 속한 형제 노드들을 보수 → 균형 → 파격 순으로 반환한다. */
export function getVariantGroupNodes(
  nodes: readonly HistoryNode[],
  targetNode: HistoryNode | null | undefined,
): HistoryNode[] {
  if (!targetNode?.variantGroupId) return [];
  return nodes
    .filter((n) => n.variantGroupId === targetNode.variantGroupId)
    .sort((a, b) => {
      const oa = a.variantLabel ? VARIANT_SORT_ORDER[a.variantLabel] : 99;
      const ob = b.variantLabel ? VARIANT_SORT_ORDER[b.variantLabel] : 99;
      if (oa !== ob) return oa - ob;
      return a.createdAt - b.createdAt;
    });
}

export interface FlatHistoryRow {
  node: HistoryNode;
  depth: number;
  isRoot: boolean;
  childCount: number;
  branchIndex: number;
  parentNode: HistoryNode | null;
  diffFromParent: RemixDiffResult;
}

export function createNodeId(prefix = 'hn', now = Date.now()): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${now.toString(36)}-${rand}`;
}

/**
 * 새 히스토리 노드를 생성해 불변 배열에 추가한다.
 * - parentId가 유효한 기존 노드를 가리키면 해당 노드의 rootId를 상속해 자식으로 분기한다.
 * - 그렇지 않으면 스스로가 새 루트 트리의 시작(rootId = id, parentId = null)이 된다.
 */
export function commitHistoryNode(
  nodes: readonly HistoryNode[],
  draft: Omit<HistoryNode, 'id' | 'rootId' | 'createdAt'> & {
    id?: string;
    createdAt?: number;
  },
): { nodes: HistoryNode[]; created: HistoryNode } {
  const now = draft.createdAt ?? Date.now();
  const id = draft.id ?? createNodeId('hn', now);
  const parent = draft.parentId ? nodes.find((n) => n.id === draft.parentId) ?? null : null;
  const created: HistoryNode = {
    ...draft,
    id,
    parentId: parent ? parent.id : null,
    rootId: parent ? parent.rootId : id,
    createdAt: now,
  };
  return {
    nodes: [...nodes, created],
    created,
  };
}

/** 특정 노드에서 루트까지의 조상 경로를 루트 → 현재 순으로 반환한다. */
export function getAncestorPath(
  nodes: readonly HistoryNode[],
  nodeId: string,
): HistoryNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const path: HistoryNode[] = [];
  const visited = new Set<string>();
  let curr = byId.get(nodeId) ?? null;
  while (curr && !visited.has(curr.id)) {
    visited.add(curr.id);
    path.push(curr);
    curr = curr.parentId ? byId.get(curr.parentId) ?? null : null;
  }
  return path.reverse();
}

/** 특정 노드와 그 모든 자손 노드 ID 집합을 반환한다 (서브트리 삭제용). */
export function collectSubtreeIds(
  nodes: readonly HistoryNode[],
  targetId: string,
): Set<string> {
  const childrenMap = new Map<string, string[]>();
  for (const n of nodes) {
    if (!n.parentId) continue;
    const list = childrenMap.get(n.parentId) ?? [];
    list.push(n.id);
    childrenMap.set(n.parentId, list);
  }

  const result = new Set<string>();
  const stack = [targetId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (result.has(id)) continue;
    result.add(id);
    for (const childId of childrenMap.get(id) ?? []) {
      stack.push(childId);
    }
  }
  return result;
}

/** 지정 노드와 자손 서브트리를 불변 제거한다. */
export function deleteHistorySubtree(
  nodes: readonly HistoryNode[],
  targetId: string,
): { nodes: HistoryNode[]; deletedIds: string[] } {
  const toDelete = collectSubtreeIds(nodes, targetId);
  return {
    nodes: nodes.filter((n) => !toDelete.has(n.id)),
    deletedIds: Array.from(toDelete),
  };
}

/** 별표(즐겨찾기) 상태를 토글한다. */
export function toggleHistoryNodeStar(
  nodes: readonly HistoryNode[],
  nodeId: string,
): { nodes: HistoryNode[]; updated: HistoryNode | null } {
  let updated: HistoryNode | null = null;
  const next = nodes.map((n) => {
    if (n.id !== nodeId) return n;
    updated = { ...n, starred: !n.starred };
    return updated;
  });
  return { nodes: next, updated };
}

/**
 * 다중 루트 포레스트를 420px Git-Graph 세로 리스트 렌더링에 적합한 평탄화 행 배열로 변환한다.
 * - 최신 활동이 있는 루트 트리가 상단에 오도록 정렬한다.
 * - 각 루트 내부는 깊이 우선(DFS)으로 정렬하며, 형제 분기는 시간순으로 표시한다.
 */
export function buildFlatHistoryTree(
  nodes: readonly HistoryNode[],
  opts?: { starredOnly?: boolean },
): FlatHistoryRow[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const childrenByParent = new Map<string, HistoryNode[]>();
  const roots: HistoryNode[] = [];

  for (const n of nodes) {
    if (!n.parentId || !byId.has(n.parentId)) {
      roots.push(n);
    } else {
      const list = childrenByParent.get(n.parentId) ?? [];
      list.push(n);
      childrenByParent.set(n.parentId, list);
    }
  }

  for (const list of childrenByParent.values()) {
    list.sort((a, b) => a.createdAt - b.createdAt);
  }

  // 각 루트 서브트리의 최신 활동 시각 계산
  const rootLatestTime = new Map<string, number>();
  for (const n of nodes) {
    const prev = rootLatestTime.get(n.rootId) ?? 0;
    if (n.createdAt > prev) rootLatestTime.set(n.rootId, n.createdAt);
  }
  roots.sort(
    (a, b) =>
      (rootLatestTime.get(b.rootId) ?? b.createdAt) -
      (rootLatestTime.get(a.rootId) ?? a.createdAt),
  );

  const rows: FlatHistoryRow[] = [];
  const visited = new Set<string>();

  const walk = (node: HistoryNode, depth: number, branchIndex: number) => {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    const parentNode = node.parentId ? byId.get(node.parentId) ?? null : null;
    const children = childrenByParent.get(node.id) ?? [];

    rows.push({
      node,
      depth,
      isRoot: depth === 0,
      childCount: children.length,
      branchIndex,
      parentNode,
      diffFromParent: diffRemixOutputs(parentNode?.output, node.output),
    });

    children.forEach((child, idx) => {
      walk(child, depth + 1, idx);
    });
  };

  for (const root of roots) {
    walk(root, 0, 0);
  }

  if (opts?.starredOnly) {
    return rows.filter((r) => r.node.starred);
  }
  return rows;
}
