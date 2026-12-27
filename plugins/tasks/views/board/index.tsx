import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  type Label,
  type Task,
  type TaskStatus,
  type TaskThread,
} from "../../shared/contract.js";
import { useTasksRpc } from "../../shell/data.js";
import { useTasksNavigation } from "../../shell/routes.js";
import { NewTaskDialog } from "../manage/new-task-dialog.js";
import {
  applyBoardMove,
  BOARD_STATUSES,
  dropNeighborsForIndex,
  visibleBoardStatuses,
} from "./drop-position.js";
import { PriorityIcon, StatusIcon } from "./icons.js";
import { EMPTY_META, useBoard, type BoardCardMeta } from "./board-data.js";
import { STATUS_LABELS } from "../list/lib.js";
import { Button } from "@/components/ui/button";
import { DelayedLoading } from "@/components/ui/delayed-loading";
import { ActivityMotion } from "@/components/ui/activity-motion";
import { Icon } from "@/components/ui/icon";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

const DRAG_THRESHOLD_PX = 5;
const EMPTY_LABELS = new Map<string, Label>();
const EMPTY_META_MAP = new Map<string, BoardCardMeta>();

type ColumnMap = Record<TaskStatus, Task[]>;

function groupColumns(tasks: readonly Task[]): ColumnMap {
  const columns: ColumnMap = {
    backlog: [],
    todo: [],
    in_progress: [],
    in_review: [],
    done: [],
    canceled: [],
  };
  for (const task of tasks) columns[task.status].push(task);
  return columns;
}

interface BoardRectBounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface ColumnGeometrySnapshot {
  status: TaskStatus;
  left: number;
  right: number;
  cardCenterYs: number[];
}

export interface DragGeometrySnapshot {
  boardRect: BoardRectBounds | null;
  columns: ColumnGeometrySnapshot[];
}

export function binarySearchDropIndex(
  cardCenterYs: readonly number[],
  pointerY: number,
): number {
  let low = 0;
  let high = cardCenterYs.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (cardCenterYs[mid]! < pointerY) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
}

export function findDropTargetFromSnapshot(
  snapshot: DragGeometrySnapshot,
  x: number,
  y: number,
): { status: TaskStatus; index: number } | null {
  const { boardRect } = snapshot;
  if (
    boardRect &&
    (y < boardRect.top - 24 ||
      y > boardRect.bottom + 24 ||
      x < boardRect.left ||
      x > boardRect.right)
  ) {
    return null;
  }
  for (const column of snapshot.columns) {
    if (x < column.left - 6 || x > column.right + 6) continue;
    return {
      status: column.status,
      index: binarySearchDropIndex(column.cardCenterYs, y),
    };
  }
  return null;
}

interface DragState {
  task: Task;
  offsetX: number;
  offsetY: number;
  width: number;
  overStatus: TaskStatus | null;
  dropIndex: number;
}

function WorkingAgentsChip({ threads }: { threads: TaskThread[] }) {
  if (threads.length === 0) return null;
  return (
    <span className="flex min-w-0 items-center gap-1 font-medium text-success">
      <ActivityMotion
        motion="pulse"
        aria-hidden
        className="size-1.5 shrink-0 rounded-full bg-success"
      />
      <span className="truncate">
        {threads.length === 1
          ? threads[0]!.presetName
          : `${threads.length} agents`}
      </span>
    </span>
  );
}

interface TaskCardProps {
  task: Task;
  labelsById: Map<string, Label>;
  meta: BoardCardMeta;
  ghost?: boolean;
  dragging?: boolean;
  onRegisterCard?: (taskId: string, element: HTMLDivElement | null) => void;
  onCardPointerDown?: (
    event: ReactPointerEvent<HTMLDivElement>,
    task: Task,
  ) => void;
  onCardClick?: (task: Task) => void;
}

const TaskCard = memo(function TaskCard({
  task,
  labelsById,
  meta,
  ghost = false,
  dragging = false,
  onRegisterCard,
  onCardPointerDown,
  onCardClick,
}: TaskCardProps) {
  const setCardElement = useCallback(
    (element: HTMLDivElement | null) => {
      onRegisterCard?.(task.id, element);
    },
    [onRegisterCard, task.id],
  );
  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      onCardPointerDown?.(event, task);
    },
    [onCardPointerDown, task],
  );
  const handleClick = useCallback(() => {
    onCardClick?.(task);
  }, [onCardClick, task]);

  const labels = task.labelIds
    .map((labelId) => labelsById.get(labelId))
    .filter((label): label is Label => label !== undefined);
  return (
    <div
      ref={onRegisterCard ? setCardElement : undefined}
      data-task-key={task.key}
      onPointerDown={onCardPointerDown ? handlePointerDown : undefined}
      onClick={onCardClick ? handleClick : undefined}
      className={cn(
        "shrink-0 rounded-lg border border-border bg-card px-2.5 py-2 shadow-2xs select-none",
        ghost
          ? "rotate-2 shadow-md"
          : "cursor-pointer touch-none hover:border-input",
        dragging && "opacity-40",
      )}
    >
      <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
        <span className="tabular-nums">{task.key}</span>
        <WorkingAgentsChip threads={meta.workingThreads} />
      </div>
      <div className="mt-1 line-clamp-2 text-sm leading-snug font-medium">
        {task.title}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <PriorityIcon priority={task.priority} />
        {labels.map((label) => (
          <span
            key={label.id}
            className="flex items-center gap-1 rounded-md border border-border px-1.5 text-2xs text-muted-foreground"
          >
            <span
              aria-hidden
              className="size-1.5 rounded-full"
              style={{ backgroundColor: label.color }}
            />
            {label.name}
          </span>
        ))}
        {meta.subTotal > 0 ? (
          <span className="flex items-center gap-0.5 text-2xs text-muted-foreground">
            <Icon name="GitBranch" className="size-3" />
            {meta.subDone}/{meta.subTotal}
          </span>
        ) : null}
        {meta.attachmentCount > 0 ? (
          <Icon
            name="Paperclip"
            className="size-3 text-muted-foreground"
            aria-label={`${meta.attachmentCount} attachments`}
          />
        ) : null}
      </div>
    </div>
  );
});

function BoardSkeleton() {
  return (
    <DelayedLoading>
      <div className="flex h-full items-start gap-3 overflow-x-auto p-4">
        {BOARD_STATUSES.map((status) => (
          <div
            key={status}
            className="flex w-[230px] shrink-0 flex-col gap-2 p-1"
          >
            <Skeleton className="h-5 w-24" />
            <Skeleton className="h-20 w-full rounded-lg" />
            <Skeleton className="h-20 w-full rounded-lg" />
            <Skeleton className="h-14 w-full rounded-lg" />
          </div>
        ))}
      </div>
    </DelayedLoading>
  );
}

interface BoardViewProps {
  projectId: string;
}

export function BoardView({ projectId }: BoardViewProps) {
  const rpc = useTasksRpc();
  const navigation = useTasksNavigation();
  const board = useBoard(projectId);

  const [columns, setColumns] = useState<ColumnMap | undefined>(undefined);
  useEffect(() => {
    setColumns(undefined);
  }, [projectId]);
  useEffect(() => {
    if (board.data) setColumns(groupColumns(board.data.tasks));
  }, [board.data]);
  const columnsRef = useRef(columns);
  const boardRefData = useRef(board);
  const navigationRef = useRef(navigation);
  const rpcRef = useRef(rpc);
  useLayoutEffect(() => {
    columnsRef.current = columns;
    boardRefData.current = board;
    navigationRef.current = navigation;
    rpcRef.current = rpc;
  });

  const [drag, setDrag] = useState<DragState | null>(null);
  const [quickAddStatus, setQuickAddStatus] = useState<TaskStatus | null>(null);
  const boardRef = useRef<HTMLDivElement | null>(null);
  const columnRefs = useRef(new Map<TaskStatus, HTMLDivElement>());
  const cardRefs = useRef(new Map<string, HTMLDivElement>());
  const ghostElementRef = useRef<HTMLDivElement | null>(null);
  const ghostPositionRef = useRef<{ x: number; y: number } | null>(null);
  const suppressClickRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => dragCleanupRef.current?.(), []);

  const setGhostElement = useCallback((element: HTMLDivElement | null) => {
    ghostElementRef.current = element;
    if (element && ghostPositionRef.current) {
      element.style.transform = `translate3d(${ghostPositionRef.current.x}px, ${ghostPositionRef.current.y}px, 0)`;
    }
  }, []);

  const registerCard = useCallback(
    (taskId: string, element: HTMLDivElement | null) => {
      if (element) cardRefs.current.set(taskId, element);
      else cardRefs.current.delete(taskId);
    },
    [],
  );

  const captureDragGeometry = useCallback(
    (draggedTaskId: string): DragGeometrySnapshot | null => {
      const current = columnsRef.current;
      if (!current) return null;
      const rawBoardRect = boardRef.current?.getBoundingClientRect();
      const boardRect: BoardRectBounds | null = rawBoardRect
        ? {
            left: rawBoardRect.left,
            right: rawBoardRect.right,
            top: rawBoardRect.top,
            bottom: rawBoardRect.bottom,
          }
        : null;
      const columnSnapshots: ColumnGeometrySnapshot[] = [];
      for (const status of visibleBoardStatuses(current)) {
        const columnElement = columnRefs.current.get(status);
        if (!columnElement) continue;
        const rect = columnElement.getBoundingClientRect();
        const cardCenterYs: number[] = [];
        for (const task of current[status]) {
          if (task.id === draggedTaskId) continue;
          const cardElement = cardRefs.current.get(task.id);
          if (!cardElement) {
            cardCenterYs.push(Number.NEGATIVE_INFINITY);
            continue;
          }
          const cardRect = cardElement.getBoundingClientRect();
          cardCenterYs.push(cardRect.top + cardRect.height / 2);
        }
        columnSnapshots.push({
          status,
          left: rect.left,
          right: rect.right,
          cardCenterYs,
        });
      }
      return { boardRect, columns: columnSnapshots };
    },
    [],
  );

  const restoreColumns = useCallback(() => {
    const latestBoard = boardRefData.current;
    if (latestBoard.data) setColumns(groupColumns(latestBoard.data.tasks));
    latestBoard.refresh();
  }, []);

  const commitDrop = useCallback(
    (taskId: string, toStatus: TaskStatus, dropIndex: number) => {
      const current = columnsRef.current;
      if (!current) return;
      const neighbors = dropNeighborsForIndex(
        current[toStatus].map((task) => task.id),
        taskId,
        dropIndex,
      );
      setColumns(applyBoardMove(current, taskId, toStatus, dropIndex));
      void rpcRef.current
        .call("boardMove", {
          taskId,
          status: toStatus,
          beforeTaskId: neighbors.beforeTaskId,
          afterTaskId: neighbors.afterTaskId,
          authorName: "You",
        })
        .then((result) => {
          if (!result.ok) restoreColumns();
        }, restoreColumns);
    },
    [restoreColumns],
  );

  const handleCardPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, task: Task) => {
      if (event.button !== 0 || dragCleanupRef.current) return;
      const rect = event.currentTarget.getBoundingClientRect();
      const start = {
        x: event.clientX,
        y: event.clientY,
        offsetX: event.clientX - rect.left,
        offsetY: event.clientY - rect.top,
        width: rect.width,
      };
      let active = false;
      let latestX = start.x;
      let latestY = start.y;
      let rafId: number | null = null;
      let geometrySnapshot: DragGeometrySnapshot | null = null;
      let hasCommittedDrag = false;
      let committedOverStatus: TaskStatus | null = null;
      let committedDropIndex = 0;
      let listenersAttached = false;
      const scrollTargets: HTMLElement[] = [];

      const invalidateGeometry = () => {
        geometrySnapshot = null;
      };

      const getGeometry = (): DragGeometrySnapshot | null => {
        if (geometrySnapshot === null) {
          geometrySnapshot = captureDragGeometry(task.id);
        }
        return geometrySnapshot;
      };

      const attachGeometryListeners = () => {
        if (listenersAttached) return;
        listenersAttached = true;
        window.addEventListener("resize", invalidateGeometry);
        if (boardRef.current) {
          boardRef.current.addEventListener("scroll", invalidateGeometry, {
            passive: true,
          });
          scrollTargets.push(boardRef.current);
        }
        for (const columnElement of columnRefs.current.values()) {
          columnElement.addEventListener("scroll", invalidateGeometry, {
            passive: true,
          });
          scrollTargets.push(columnElement);
        }
      };

      const applyDragFrame = () => {
        rafId = null;
        const ghostX = latestX - start.offsetX;
        const ghostY = latestY - start.offsetY;
        ghostPositionRef.current = { x: ghostX, y: ghostY };
        if (ghostElementRef.current) {
          ghostElementRef.current.style.transform = `translate3d(${ghostX}px, ${ghostY}px, 0)`;
        }
        const snapshot = getGeometry();
        const target = snapshot
          ? findDropTargetFromSnapshot(snapshot, latestX, latestY)
          : null;
        const nextOverStatus = target?.status ?? null;
        const nextDropIndex = target?.index ?? 0;
        if (
          !hasCommittedDrag ||
          nextOverStatus !== committedOverStatus ||
          nextDropIndex !== committedDropIndex
        ) {
          hasCommittedDrag = true;
          committedOverStatus = nextOverStatus;
          committedDropIndex = nextDropIndex;
          setDrag({
            task,
            offsetX: start.offsetX,
            offsetY: start.offsetY,
            width: start.width,
            overStatus: nextOverStatus,
            dropIndex: nextDropIndex,
          });
        }
      };

      const onMove = (moveEvent: PointerEvent) => {
        latestX = moveEvent.clientX;
        latestY = moveEvent.clientY;
        if (!active) {
          const distance = Math.hypot(latestX - start.x, latestY - start.y);
          if (distance < DRAG_THRESHOLD_PX) return;
          active = true;
          attachGeometryListeners();
          moveEvent.preventDefault();
          applyDragFrame();
          return;
        }
        moveEvent.preventDefault();
        if (rafId === null) {
          rafId = window.requestAnimationFrame(applyDragFrame);
        }
      };

      const finish = (upEvent: PointerEvent | null) => {
        dragCleanupRef.current?.();
        dragCleanupRef.current = null;
        if (!active) return;
        if (upEvent) {
          const snapshot = getGeometry();
          const target = snapshot
            ? findDropTargetFromSnapshot(
                snapshot,
                upEvent.clientX,
                upEvent.clientY,
              )
            : null;
          if (target) commitDrop(task.id, target.status, target.index);
        }
        ghostPositionRef.current = null;
        setDrag(null);
        suppressClickRef.current = true;
        setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
      };

      const onUp = (upEvent: PointerEvent) => finish(upEvent);
      const onCancel = () => finish(null);

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      dragCleanupRef.current = () => {
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        if (listenersAttached) {
          window.removeEventListener("resize", invalidateGeometry);
          for (const target of scrollTargets) {
            target.removeEventListener("scroll", invalidateGeometry);
          }
          scrollTargets.length = 0;
          listenersAttached = false;
        }
      };
    },
    [captureDragGeometry, commitDrop],
  );

  const openTask = useCallback((task: Task) => {
    if (suppressClickRef.current) return;
    navigationRef.current.go({ kind: "task", taskKey: task.key });
  }, []);

  if (columns === undefined) {
    if (board.error) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-sm text-muted-foreground">
          <p>Failed to load the board: {board.error}</p>
          <Button variant="outline" size="sm" onClick={board.refresh}>
            Retry
          </Button>
        </div>
      );
    }
    return <BoardSkeleton />;
  }

  const labelsById = board.data?.labelsById ?? EMPTY_LABELS;
  const metaByTaskId = board.data?.metaByTaskId ?? EMPTY_META_MAP;
  const draggedTaskId = drag?.task.id ?? null;

  const renderColumn = (status: TaskStatus) => {
    const cards = columns[status];
    const isDragOver = drag !== null && drag.overStatus === status;
    const remaining =
      draggedTaskId !== null
        ? cards.filter((task) => task.id !== draggedTaskId)
        : cards;
    const indicatorBeforeTaskId = isDragOver
      ? (remaining[drag.dropIndex]?.id ?? null)
      : undefined;
    const indicator = (
      <div
        key="drop-indicator"
        className="h-0.5 shrink-0 rounded-full bg-primary"
      />
    );
    const children: ReactNode[] = [];
    for (const task of cards) {
      if (task.id === indicatorBeforeTaskId) children.push(indicator);
      children.push(
        <TaskCard
          key={task.id}
          task={task}
          labelsById={labelsById}
          meta={metaByTaskId.get(task.id) ?? EMPTY_META}
          dragging={draggedTaskId === task.id}
          onRegisterCard={registerCard}
          onCardPointerDown={handleCardPointerDown}
          onCardClick={openTask}
        />,
      );
    }
    if (indicatorBeforeTaskId === null) children.push(indicator);

    return (
      <div key={status} className="flex max-h-full w-[230px] shrink-0 flex-col">
        <div className="flex items-center gap-1.5 px-1 pb-2 text-sm font-semibold">
          <StatusIcon status={status} />
          <span>{STATUS_LABELS[status]}</span>
          <span className="font-normal text-muted-foreground">
            {cards.length}
          </span>
          <Button
            variant="ghost"
            size="icon"
            className="ml-auto size-6 text-muted-foreground"
            aria-label={`New ${STATUS_LABELS[status]} task`}
            onClick={() => setQuickAddStatus(status)}
          >
            <Icon name="Plus" className="size-3.5" />
          </Button>
        </div>
        <div
          ref={(element) => {
            if (element) columnRefs.current.set(status, element);
            else columnRefs.current.delete(status);
          }}
          data-board-column={status}
          className={cn(
            "flex min-h-16 flex-col gap-2 overflow-y-auto rounded-lg p-1",
            isDragOver &&
              "bg-surface-selected outline-2 outline-dashed outline-input",
          )}
        >
          {children}
        </div>
      </div>
    );
  };

  return (
    <div
      ref={boardRef}
      className={cn(
        "flex h-full items-start gap-3 overflow-x-auto p-4",
        drag !== null && "cursor-grabbing",
      )}
    >
      {visibleBoardStatuses(columns).map(renderColumn)}
      {drag ? (
        <div
          ref={setGhostElement}
          data-board-drag-ghost=""
          className="pointer-events-none fixed top-0 left-0 z-50 will-change-transform"
          style={{
            width: drag.width,
          }}
        >
          <TaskCard
            task={drag.task}
            labelsById={labelsById}
            meta={metaByTaskId.get(drag.task.id) ?? EMPTY_META}
            ghost
          />
        </div>
      ) : null}
      <NewTaskDialog
        open={quickAddStatus !== null}
        onOpenChange={(open) => {
          if (!open) setQuickAddStatus(null);
        }}
        projectId={projectId}
        defaultStatus={quickAddStatus ?? undefined}
      />
    </div>
  );
}
