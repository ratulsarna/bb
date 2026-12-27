import { memo, useCallback, useEffect, useMemo, type MouseEvent } from "react";
import { useAtom, useAtomValue } from "jotai";
import {
  experimental_ProviderIcon as ProviderIcon,
  experimental_resolveThreadStatus,
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  experimental_useProviders,
  ThreadTitle,
  useBbNavigate,
  useSidebarThreadRowStatus,
  type PluginProvidersState,
} from "@get-bb/plugin-sdk/app";
import { cn } from "@/lib/utils";
import type {
  ChronologicalSort,
  SortDirection,
} from "../shared/preferences.js";
import { compareCodepoint } from "./model/compare-codepoint.js";
import {
  buildMachineThreadGroups,
  NO_MACHINE_GROUP_KEY,
} from "./model/machine-thread-groups.js";
import { buildPinnedSidebarState } from "./model/pinned-sidebar-threads.js";
import {
  buildProjectThreadGroups,
  compareByCreatedAtDescending,
  compareStandardThreads,
  isSidebarProjectThread,
  type ProjectThreadItem,
  type ProjectThreadNode,
  type ThreadComparator,
} from "./model/project-thread-groups.js";
import {
  createThreadUnreadPredicate,
  groupComparatorByReadStatus,
} from "./model/read-status-grouping.js";
import type { SidebarSectionId } from "./model/sidebar-section-id.js";
import { buildSidebarEntitySectionId } from "./model/sidebar-section-order.js";
import type { SidebarThread } from "./model/sidebar-thread.js";
import {
  useSidebarData,
  useSidebarMachineHosts,
} from "./model/use-sidebar-data.js";
import {
  collapsedEnvironmentIdsAtom,
  collapsedProjectIdsAtom,
  collapsedSidebarSectionIdsAtom,
  collapsedThreadIdsAtom,
  sidebarCollapsedThreadSectionsAtom,
  sidebarChronologicalSortAtom,
  sidebarCollapsedMachinesAtom,
  sidebarGroupByReadStatusAtom,
  sidebarGroupThreadsByEnvironmentAtom,
  sidebarOrganizationModeAtom,
  sidebarShowEmptyProjectsAtom,
  sidebarShowProviderIconsAtom,
  sidebarSortDirectionAtom,
} from "./preferences/atoms.js";
import { usePreferencesReady } from "./preferences/PreferencesSync.js";
import { useSidebarModeSectionOrder } from "./list/useSidebarModeSectionOrder.js";
import {
  SidebarGroupContent,
  SidebarStickyGroup,
  SidebarStickyStack,
  SidebarStickyTier,
  useSidebarScrollArea,
} from "./ui/sidebar-core.js";

const BOOT_MAX_VISIBLE_ROWS = 48;
const BOOT_SECTION_LABEL_CLASS =
  "text-xs font-normal leading-5 text-muted-foreground pl-2 rounded-md pr-0";
const BOOT_ROW_CLASS =
  "group/thread-row relative flex w-full cursor-pointer items-center gap-2 rounded-md pr-0 text-sm transition-none h-[var(--bb-sidebar-row-height)] max-md:pointer-coarse:h-[var(--bb-sidebar-row-height-coarse)]";
const BOOT_ROW_SELECTED_CLASS =
  "bg-state-active bb-sidebar-selected-row text-sidebar-foreground";
const BOOT_ROW_INTERACTIVE_CLASS =
  "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground bb-sidebar-accent-row";
const BOOT_CHEVRON_BUTTON_CLASS =
  "relative z-10 inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-subtle-foreground outline-none ring-sidebar-ring hover:bg-state-hover hover:text-muted-foreground focus-visible:ring-2";

interface BootThreadListProps {
  activeThreadId: string | null;
  onNavigate?: () => void;
  onDataReadyForUpgrade: () => void;
  onRequestImmediateUpgrade?: () => void;
}

interface BootSectionView {
  id: SidebarSectionId;
  label: string;
  collapsed: boolean;
  items: readonly ProjectThreadItem[];
}

interface BootFlatRow {
  thread: SidebarThread;
  depth: number;
  hasChildren: boolean;
  isCollapsed: boolean;
}

type BootThreadWithOptionalChildHint = SidebarThread & {
  childCount?: number;
  hasChildren?: boolean;
};

function nodeHasChildren(node: ProjectThreadNode): boolean {
  if (node.stats.childCount > 0 || node.children.length > 0) return true;
  const thread = node.thread as BootThreadWithOptionalChildHint;
  if (typeof thread.childCount === "number" && thread.childCount > 0) {
    return true;
  }
  return thread.hasChildren === true;
}

function compareByTitleAscending(
  left: SidebarThread,
  right: SidebarThread,
): number {
  const leftTitle = (left.title ?? left.titleFallback ?? "").trim();
  const rightTitle = (right.title ?? right.titleFallback ?? "").trim();
  const titleDelta = leftTitle.localeCompare(rightTitle, undefined, {
    sensitivity: "base",
  });
  return titleDelta || compareCodepoint(left.id, right.id);
}

function createBootComparator(
  sort: ChronologicalSort,
  direction: SortDirection,
  groupByReadStatus: boolean,
): ThreadComparator {
  const field = sort === "none" ? "updated" : sort;
  const reverse =
    (field === "alpha" && direction === "descending") ||
    (field !== "alpha" && direction === "ascending");
  const base = (
    left: SidebarThread,
    right: SidebarThread,
    level?: "root" | "child",
  ): number => {
    const raw =
      field === "created"
        ? compareByCreatedAtDescending(left, right)
        : field === "alpha"
          ? compareByTitleAscending(left, right)
          : compareStandardThreads(left, right, level);
    return reverse ? -raw : raw;
  };
  if (!groupByReadStatus) return base;
  return groupComparatorByReadStatus(base, createThreadUnreadPredicate(null));
}

function flattenBootNodes(
  items: readonly ProjectThreadItem[],
  collapsedThreadIds: ReadonlySet<string>,
  collapsedEnvironmentIds: ReadonlySet<string>,
  limit: number,
  out: BootFlatRow[] = [],
): BootFlatRow[] {
  const visitNode = (node: ProjectThreadNode, depth: number) => {
    if (out.length >= limit) return;
    const isCollapsed = collapsedThreadIds.has(node.thread.id);
    out.push({
      thread: node.thread,
      depth,
      hasChildren: nodeHasChildren(node),
      isCollapsed,
    });
    if (isCollapsed) return;
    for (const child of node.children) {
      visitItem(child, depth + 1);
      if (out.length >= limit) return;
    }
  };
  const visitItem = (item: ProjectThreadItem, depth: number) => {
    if (out.length >= limit) return;
    if (item.kind === "thread") {
      visitNode(item.node, depth);
      return;
    }
    if (item.kind === "environment") {
      if (collapsedEnvironmentIds.has(item.group.environmentId)) return;
      for (const node of item.group.nodes) {
        visitNode(node, depth);
        if (out.length >= limit) return;
      }
      return;
    }
    for (const child of item.group.items) {
      visitItem(child, depth);
      if (out.length >= limit) return;
    }
  };
  for (const item of items) {
    visitItem(item, 0);
    if (out.length >= limit) break;
  }
  return out;
}

function BootLoadingState() {
  return (
    <div
      aria-label="Loading sidebar navigation"
      className="space-y-1.5 px-2 pt-1"
    >
      <div
        data-sidebar="navigation-loading-row"
        className="flex h-7 items-center gap-2 rounded-md"
      >
        <div className="size-4 shrink-0 rounded-md bg-sidebar-border/60" />
        <div className="h-3 w-2/3 rounded-sm bg-sidebar-border/50" />
      </div>
      <div
        data-sidebar="navigation-loading-row"
        className="flex h-7 items-center gap-2 rounded-md"
      >
        <div className="size-4 shrink-0 rounded-md bg-sidebar-border/60" />
        <div className="h-3 w-1/2 rounded-sm bg-sidebar-border/50" />
      </div>
    </div>
  );
}

interface BootThreadRowProps {
  thread: SidebarThread;
  depth: number;
  hasChildren: boolean;
  isCollapsed: boolean;
  isActive: boolean;
  showProviderIcons: boolean;
  providers: PluginProvidersState["providers"];
  onSelect: (threadId: string, split: boolean) => void;
  onToggleParent: (threadId: string) => void;
}

const BootThreadRow = memo(function BootThreadRow({
  thread,
  depth,
  hasChildren,
  isCollapsed,
  isActive,
  showProviderIcons,
  providers,
  onSelect,
  onToggleParent,
}: BootThreadRowProps) {
  const rowStatus = useSidebarThreadRowStatus(thread.id);
  const trailingStatus = experimental_resolveThreadStatus({
    thread,
    hiddenThreads: [],
    hasUnsubmittedDraft: false,
    rowStatus,
  });
  const handleClick = useCallback(
    (event: MouseEvent<HTMLAnchorElement>) => {
      if (event.button !== 0 || event.altKey || event.shiftKey) return;
      event.preventDefault();
      onSelect(thread.id, event.metaKey || event.ctrlKey);
    },
    [onSelect, thread.id],
  );
  const handleToggleClick = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      event.preventDefault();
      event.stopPropagation();
      onToggleParent(thread.id);
    },
    [onToggleParent, thread.id],
  );
  const provider = showProviderIcons
    ? providers.find((candidate) => candidate.id === thread.providerId)
    : undefined;
  const labelTitle = thread.displayTitle;

  return (
    <div
      data-sidebar-rename-row=""
      data-sidebar-boot-row=""
      className={cn(
        BOOT_ROW_CLASS,
        isActive ? BOOT_ROW_SELECTED_CLASS : BOOT_ROW_INTERACTIVE_CLASS,
      )}
      style={{ paddingLeft: 8 + depth * 24 }}
    >
      <a
        href={thread.href}
        data-sidebar-thread-id={thread.id}
        aria-label={`Open ${labelTitle}`}
        aria-current={isActive ? "page" : undefined}
        onClick={handleClick}
        className="relative z-10 flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs outline-none"
      >
        {provider ? (
          <span className="inline-flex shrink-0 items-center justify-center text-subtle-foreground">
            <ProviderIcon
              providerKind="agent"
              provider={provider}
              className="size-3.5 shrink-0"
            />
          </span>
        ) : null}
        <span
          className="bb-thread-title min-w-0 flex-1 truncate"
          title={labelTitle}
        >
          <ThreadTitle threadId={thread.id} />
        </span>
      </a>
      {hasChildren ? (
        <button
          type="button"
          data-sidebar-boot-toggle={thread.id}
          aria-expanded={!isCollapsed}
          aria-label={
            isCollapsed
              ? `Expand ${labelTitle} threads`
              : `Collapse ${labelTitle} threads`
          }
          onClick={handleToggleClick}
          className={BOOT_CHEVRON_BUTTON_CLASS}
        >
          <svg
            viewBox="0 0 24 24"
            className={cn(
              "size-3 transition-transform duration-150",
              !isCollapsed && "rotate-90",
            )}
            aria-hidden="true"
          >
            <path
              d="m9 6 6 6-6 6"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      ) : null}
      {trailingStatus.indicator !== "none" ||
      trailingStatus.rowStatus !== null ? (
        <span
          data-sidebar-thread-trailing=""
          className="relative z-10 inline-flex h-4 w-4 shrink-0 items-center justify-center"
        >
          <ThreadStatusGlyph
            indicator={trailingStatus.indicator}
            rowStatus={trailingStatus.rowStatus}
          />
        </span>
      ) : null}
    </div>
  );
});

export function BootThreadList({
  activeThreadId,
  onNavigate,
  onDataReadyForUpgrade,
  onRequestImmediateUpgrade,
}: BootThreadListProps) {
  const navigate = useBbNavigate();
  const { providers } = experimental_useProviders();
  const { status, sections, projects, personalProject, hostsById, page } =
    useSidebarData();
  const preferencesReady = usePreferencesReady();
  const scrollArea = useSidebarScrollArea();
  const shown =
    scrollArea.kind !== "sidebar" ||
    typeof IntersectionObserver === "undefined" ||
    scrollArea.element.clientHeight > 0;
  const mode = useAtomValue(sidebarOrganizationModeAtom);
  const sort = useAtomValue(sidebarChronologicalSortAtom);
  const sortDirection = useAtomValue(sidebarSortDirectionAtom);
  const groupByEnvironment = useAtomValue(sidebarGroupThreadsByEnvironmentAtom);
  const groupByReadStatus = useAtomValue(sidebarGroupByReadStatusAtom);
  const showEmptyProjects = useAtomValue(sidebarShowEmptyProjectsAtom);
  const showProviderIcons = useAtomValue(sidebarShowProviderIconsAtom);
  const collapsedProjects = useAtomValue(collapsedProjectIdsAtom);
  const collapsedSections = useAtomValue(collapsedSidebarSectionIdsAtom);
  const [collapsedThreads, setCollapsedThreads] = useAtom(
    collapsedThreadIdsAtom,
  );
  const collapsedEnvironments = useAtomValue(collapsedEnvironmentIdsAtom);
  const collapsedThreadSections = useAtomValue(
    sidebarCollapsedThreadSectionsAtom,
  );
  const collapsedMachines = useAtomValue(sidebarCollapsedMachinesAtom);

  const readyForUpgrade = preferencesReady && status !== "loading";
  useEffect(() => {
    if (readyForUpgrade) {
      onDataReadyForUpgrade();
    }
  }, [onDataReadyForUpgrade, readyForUpgrade]);

  const threads = useMemo(
    () => projects.flatMap((project) => project.threads),
    [projects],
  );
  const hosts = useSidebarMachineHosts(hostsById);
  const comparator = useMemo(
    () => createBootComparator(sort, sortDirection, groupByReadStatus),
    [groupByReadStatus, sort, sortDirection],
  );
  const pinnedState = useMemo(
    () =>
      buildPinnedSidebarState({
        groupEnvironmentThreads: groupByEnvironment,
        threads,
      }),
    [groupByEnvironment, threads],
  );
  const hasPinnedSection = pinnedState.rootNodes.length > 0;

  const nonPinnedThreads = useMemo(
    () =>
      threads.filter(
        (thread) =>
          !pinnedState.effectivePinnedThreadIds.has(thread.id) &&
          isSidebarProjectThread(thread),
      ),
    [pinnedState.effectivePinnedThreadIds, threads],
  );

  const standardProjects = useMemo(
    () => projects.filter((project) => !project.isPersonal),
    [projects],
  );
  const machineGroups = useMemo(
    () =>
      mode === "machine"
        ? buildMachineThreadGroups(nonPinnedThreads, hosts)
        : [],
    [hosts, mode, nonPinnedThreads],
  );

  const entitySectionIds = useMemo<SidebarSectionId[]>(() => {
    if (mode === "project") {
      return standardProjects
        .filter((project) => {
          if (showEmptyProjects) return true;
          return project.threads.some(
            (thread) =>
              !pinnedState.effectivePinnedThreadIds.has(thread.id) &&
              isSidebarProjectThread(thread),
          );
        })
        .map((project) => buildSidebarEntitySectionId("project", project.id));
    }
    if (mode === "machine") {
      return machineGroups.map((group) =>
        buildSidebarEntitySectionId("machine", group.key),
      );
    }
    return sections.map((section) =>
      buildSidebarEntitySectionId("section", section.id),
    );
  }, [
    machineGroups,
    mode,
    pinnedState.effectivePinnedThreadIds,
    sections,
    showEmptyProjects,
    standardProjects,
  ]);

  const { order } = useSidebarModeSectionOrder({
    entitySectionIds,
    hasThreadsSection: mode !== "machine",
    mode,
    showPinnedSection: hasPinnedSection,
  });

  const collapsedProjectSet = useMemo(
    () => new Set(collapsedProjects),
    [collapsedProjects],
  );
  const collapsedSectionSet = useMemo(
    () => new Set<string>(collapsedSections),
    [collapsedSections],
  );
  const collapsedThreadSet = useMemo(
    () => new Set(collapsedThreads),
    [collapsedThreads],
  );
  const collapsedEnvironmentSet = useMemo(
    () => new Set(collapsedEnvironments),
    [collapsedEnvironments],
  );
  const collapsedThreadSectionSet = useMemo(
    () => new Set(collapsedThreadSections),
    [collapsedThreadSections],
  );
  const collapsedMachineSet = useMemo(
    () => new Set(collapsedMachines),
    [collapsedMachines],
  );

  const renderedSections = useMemo<BootSectionView[]>(() => {
    if (!readyForUpgrade || !shown) return [];
    const views: BootSectionView[] = [];
    const projectsById = new Map(
      standardProjects.map((project) => [project.id, project]),
    );
    const sectionsById = new Map(
      sections.map((section) => [section.id, section]),
    );
    const machinesByKey = new Map(
      machineGroups.map((group) => [group.key, group]),
    );
    const sectionIds = new Set(sections.map((section) => section.id));
    const personalProjectId = personalProject?.id ?? null;

    for (const sectionId of order) {
      if (sectionId === "pinned") {
        views.push({
          id: "pinned",
          label: "Pinned",
          collapsed: collapsedSectionSet.has("pinned"),
          items: pinnedState.rootItems,
        });
        continue;
      }
      if (sectionId === "threads") {
        const looseThreads =
          mode === "project"
            ? nonPinnedThreads.filter(
                (thread) => thread.projectId === personalProjectId,
              )
            : nonPinnedThreads.filter(
                (thread) =>
                  thread.sectionId === null ||
                  !sectionIds.has(thread.sectionId),
              );
        views.push({
          id: "threads",
          label: "Threads",
          collapsed: collapsedSectionSet.has("threads"),
          items: buildProjectThreadGroups(
            looseThreads,
            comparator,
            groupByEnvironment,
          ),
        });
        continue;
      }
      if (sectionId.startsWith("project:")) {
        const projectId = sectionId.slice("project:".length);
        const project = projectsById.get(projectId);
        if (!project) continue;
        const projectThreads = project.threads.filter(
          (thread) =>
            !pinnedState.effectivePinnedThreadIds.has(thread.id) &&
            isSidebarProjectThread(thread),
        );
        views.push({
          id: sectionId,
          label: project.name,
          collapsed: collapsedProjectSet.has(projectId),
          items: buildProjectThreadGroups(
            projectThreads,
            comparator,
            groupByEnvironment,
          ),
        });
        continue;
      }
      if (sectionId.startsWith("section:")) {
        const customId = sectionId.slice("section:".length);
        const section = sectionsById.get(customId);
        if (!section) continue;
        const sectionThreads = nonPinnedThreads.filter(
          (thread) => thread.sectionId === customId,
        );
        views.push({
          id: sectionId,
          label: section.name,
          collapsed: collapsedThreadSectionSet.has(customId),
          items: buildProjectThreadGroups(
            sectionThreads,
            comparator,
            groupByEnvironment,
          ),
        });
        continue;
      }
      if (sectionId.startsWith("machine:")) {
        const machineKey = sectionId.slice("machine:".length);
        const group = machinesByKey.get(machineKey);
        if (!group) continue;
        const collapsedKey =
          machineKey === NO_MACHINE_GROUP_KEY
            ? NO_MACHINE_GROUP_KEY
            : machineKey;
        views.push({
          id: sectionId,
          label: group.label,
          collapsed: collapsedMachineSet.has(collapsedKey),
          items: buildProjectThreadGroups(
            group.threads,
            comparator,
            groupByEnvironment,
          ),
        });
      }
    }
    return views;
  }, [
    collapsedMachineSet,
    collapsedProjectSet,
    collapsedSectionSet,
    collapsedThreadSectionSet,
    comparator,
    groupByEnvironment,
    machineGroups,
    mode,
    nonPinnedThreads,
    order,
    personalProject?.id,
    pinnedState.effectivePinnedThreadIds,
    pinnedState.rootItems,
    readyForUpgrade,
    sections,
    shown,
    standardProjects,
  ]);

  const handleSelectThread = useCallback(
    (threadId: string, split: boolean) => {
      onRequestImmediateUpgrade?.();
      onNavigate?.();
      navigate.toThread(threadId, split ? { split: true } : undefined);
    },
    [navigate, onNavigate, onRequestImmediateUpgrade],
  );

  const handleToggleParent = useCallback(
    (threadId: string) => {
      setCollapsedThreads((current) =>
        current.includes(threadId)
          ? current.filter((id) => id !== threadId)
          : [...current, threadId],
      );
      onRequestImmediateUpgrade?.();
    },
    [onRequestImmediateUpgrade, setCollapsedThreads],
  );

  if (!readyForUpgrade) {
    return (
      <SidebarStickyStack data-sidebar-sticky-density="compact-actions">
        <SidebarGroupContent>
          <BootLoadingState />
        </SidebarGroupContent>
      </SidebarStickyStack>
    );
  }

  let remainingRows = BOOT_MAX_VISIBLE_ROWS;

  return (
    <SidebarStickyStack
      data-sidebar-sticky-density="compact-actions"
      data-sidebar-boot-shell=""
    >
      <SidebarGroupContent>
        <div className="space-y-4 max-md:pointer-coarse:space-y-8">
          {renderedSections.map((section) => {
            const rows =
              section.collapsed || remainingRows <= 0
                ? []
                : flattenBootNodes(
                    section.items,
                    collapsedThreadSet,
                    collapsedEnvironmentSet,
                    remainingRows,
                  );
            remainingRows -= rows.length;
            return (
              <SidebarStickyGroup
                key={section.id}
                data-sidebar-section-id={section.id}
                className="group/sidebar-section relative min-w-0 rounded-md"
              >
                <SidebarStickyTier
                  tier="label"
                  className={BOOT_SECTION_LABEL_CLASS}
                >
                  <span className="relative z-10 flex min-w-0 flex-1 items-center gap-1 text-left">
                    <span className="min-w-0 truncate" title={section.label}>
                      {section.label}
                    </span>
                  </span>
                </SidebarStickyTier>
                {section.collapsed ? null : (
                  <div className="mt-1 space-y-0.5">
                    {rows.map(({ thread, depth, hasChildren, isCollapsed }) => (
                      <BootThreadRow
                        key={thread.id}
                        thread={thread}
                        depth={depth}
                        hasChildren={hasChildren}
                        isCollapsed={isCollapsed}
                        isActive={thread.id === activeThreadId}
                        showProviderIcons={showProviderIcons}
                        providers={providers}
                        onSelect={handleSelectThread}
                        onToggleParent={handleToggleParent}
                      />
                    ))}
                  </div>
                )}
              </SidebarStickyGroup>
            );
          })}
          {page?.hasNextPage ? (
            <button
              type="button"
              disabled={page.isFetchingNextPage}
              onClick={() => {
                onRequestImmediateUpgrade?.();
                void page.fetchNextPage();
              }}
              aria-label="Load more threads"
              className="inline-flex h-7 items-center rounded-md px-2 text-xs text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground disabled:opacity-50"
            >
              {page.isFetchingNextPage
                ? "Loading…"
                : page.isFetchNextPageError
                  ? "Retry loading"
                  : "Load more threads"}
            </button>
          ) : null}
        </div>
      </SidebarGroupContent>
    </SidebarStickyStack>
  );
}
