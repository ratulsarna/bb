export type EntryKind = "file" | "directory";

export interface FlatEntry {
  path: string;
  kind: EntryKind;
}

export interface TreeNode {
  path: string;
  name: string;
  kind: EntryKind;
  children: TreeNode[];
}

export function buildTree(entries: readonly FlatEntry[]): TreeNode[] {
  const root: TreeNode = {
    path: "",
    name: "",
    kind: "directory",
    children: [],
  };
  const byPath = new Map<string, TreeNode>([["", root]]);

  const directoryAt = (path: string): TreeNode => {
    const existing = byPath.get(path);
    if (existing !== undefined) return existing;
    const separator = path.lastIndexOf("/");
    const parent = directoryAt(
      separator === -1 ? "" : path.slice(0, separator),
    );
    const node: TreeNode = {
      path,
      name: path.slice(separator + 1),
      kind: "directory",
      children: [],
    };
    byPath.set(path, node);
    parent.children.push(node);
    return node;
  };

  for (const entry of entries) {
    const path = normalize(entry.path);
    if (path === "") continue;
    if (entry.kind === "directory") {
      directoryAt(path);
      continue;
    }
    if (byPath.has(path)) continue;
    const separator = path.lastIndexOf("/");
    const parent = directoryAt(
      separator === -1 ? "" : path.slice(0, separator),
    );
    const node: TreeNode = {
      path,
      name: path.slice(separator + 1),
      kind: "file",
      children: [],
    };
    byPath.set(path, node);
    parent.children.push(node);
  }

  sortRecursively(root);
  return root.children;
}

function normalize(path: string): string {
  let start = 0;
  if (path.startsWith("./")) start = 2;
  else if (path.startsWith("/")) start = 1;
  let end = path.length;
  while (end > start && path.charCodeAt(end - 1) === 47) end -= 1;
  return start === 0 && end === path.length ? path : path.slice(start, end);
}

const NAME_COLLATOR = new Intl.Collator(undefined, { sensitivity: "base" });

function isAsciiAlnum(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122)
  );
}

function foldAsciiLower(code: number): number {
  return code >= 65 && code <= 90 ? code + 32 : code;
}

function compareNames(left: string, right: string): number {
  if (left === right) return 0;
  const minLength = Math.min(left.length, right.length);
  for (let index = 0; index < minLength; index += 1) {
    const leftCode = left.charCodeAt(index);
    const rightCode = right.charCodeAt(index);
    if (
      leftCode < 32 ||
      rightCode < 32 ||
      leftCode >= 127 ||
      rightCode >= 127
    ) {
      return NAME_COLLATOR.compare(left, right);
    }
    const leftFolded = foldAsciiLower(leftCode);
    const rightFolded = foldAsciiLower(rightCode);
    if (leftFolded !== rightFolded) {
      if (isAsciiAlnum(leftFolded) && isAsciiAlnum(rightFolded)) {
        return leftFolded < rightFolded ? -1 : 1;
      }
      return NAME_COLLATOR.compare(left, right);
    }
  }
  if (left.length === right.length) return 0;
  const nextCode =
    left.length > right.length
      ? left.charCodeAt(minLength)
      : right.charCodeAt(minLength);
  if (nextCode < 32 || nextCode >= 127) {
    return NAME_COLLATOR.compare(left, right);
  }
  return left.length < right.length ? -1 : 1;
}

function compareNodes(left: TreeNode, right: TreeNode): number {
  if (left.kind !== right.kind) return left.kind === "directory" ? -1 : 1;
  return compareNames(left.name, right.name);
}

function sortRecursively(node: TreeNode): void {
  if (node.children.length > 1) {
    node.children.sort(compareNodes);
  }
  for (const child of node.children) {
    if (child.children.length > 0) sortRecursively(child);
  }
}

export function absoluteTreePath(root: string, path: string): string {
  if (root === "") return path;
  const separator = rootSeparator(root);
  return `${rootPrefix(root)}${path.split("/").join(separator)}`;
}

export function treeRelativePath(
  root: string,
  absolutePath: string,
): string | null {
  const prefix = rootPrefix(root);
  if (!absolutePath.startsWith(prefix)) return null;
  return absolutePath.slice(prefix.length).split(rootSeparator(root)).join("/");
}

function rootSeparator(root: string): string {
  return root.includes("\\") ? "\\" : "/";
}

function rootPrefix(root: string): string {
  const separator = rootSeparator(root);
  return root.endsWith(separator) ? root : `${root}${separator}`;
}

export function ancestorsOf(path: string): string[] {
  const segments = normalize(path).split("/");
  segments.pop();
  const ancestors: string[] = [];
  let current = "";
  for (const segment of segments) {
    current = current === "" ? segment : `${current}/${segment}`;
    ancestors.push(current);
  }
  return ancestors;
}

export interface FilteredTree {
  nodes: TreeNode[];
  expand: Set<string>;
}

export function filterTree(
  nodes: readonly TreeNode[],
  query: string,
): FilteredTree {
  const needle = query.trim().toLowerCase();
  if (needle === "") {
    return { nodes: [...nodes], expand: new Set() };
  }

  const expand = new Set<string>();

  const visit = (node: TreeNode): TreeNode | null => {
    if (node.kind === "file") {
      if (!node.path.toLowerCase().includes(needle)) return null;
      return node;
    }
    const children = node.children
      .map(visit)
      .filter((child): child is TreeNode => child !== null);
    if (children.length === 0) return null;
    expand.add(node.path);
    return { ...node, children };
  };

  return {
    nodes: nodes.map(visit).filter((node): node is TreeNode => node !== null),
    expand,
  };
}

export interface FlatVisibleRow {
  node: TreeNode;
  level: number;
  isOpen: boolean;
}

export function flattenVisibleTree(
  nodes: readonly TreeNode[],
  expanded: ReadonlySet<string>,
): FlatVisibleRow[] {
  const rows: FlatVisibleRow[] = [];
  const visit = (list: readonly TreeNode[], level: number) => {
    for (const node of list) {
      const isDirectory = node.kind === "directory";
      const isOpen = isDirectory && expanded.has(node.path);
      rows.push({ node, level, isOpen });
      if (isOpen) {
        visit(node.children, level + 1);
      }
    }
  };
  visit(nodes, 0);
  return rows;
}
