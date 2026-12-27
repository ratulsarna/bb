import type Database from "better-sqlite3";
import {
  LOCAL_AGENT_TASK_TYPE,
  LOCAL_BASH_TASK_TYPE,
  LOCAL_SCRIPT_TASK_TYPE,
  LOCAL_SUBAGENT_TASK_TYPE,
  LOCAL_WORKFLOW_TASK_TYPE,
  type ThreadEventItemType,
  type ThreadEventType,
} from "@bb/domain";
import {
  rootConnectionOf,
  type DbConnection,
  type DbQueryConnection,
} from "../connection.js";
import { getDatabaseDataVersion } from "./event-rewrite-generation.js";
import type {
  ActiveBackgroundTaskCountRow,
  ListActiveBackgroundTaskCountsByThreadIdsArgs,
} from "./events.js";

const BACKGROUND_TASK_ITEM_KIND =
  "backgroundTask" satisfies ThreadEventItemType;
const ITEM_STARTED_TYPE = "item/started" satisfies ThreadEventType;
const BACKGROUND_TASK_PROGRESS_TYPE =
  "item/backgroundTask/progress" satisfies ThreadEventType;
const BACKGROUND_TASK_COMPLETED_TYPE =
  "item/backgroundTask/completed" satisfies ThreadEventType;

const ACTIVE_TASK_TYPES = [
  LOCAL_WORKFLOW_TASK_TYPE,
  LOCAL_AGENT_TASK_TYPE,
  LOCAL_SUBAGENT_TASK_TYPE,
  LOCAL_BASH_TASK_TYPE,
  LOCAL_SCRIPT_TASK_TYPE,
] as const;

const ACTIVE_TASK_TYPES_SQL = ACTIVE_TASK_TYPES.map((type) => `'${type}'`).join(
  ", ",
);
const ACTIVE_LIFECYCLE_TYPES_SQL = `'${ITEM_STARTED_TYPE}', '${BACKGROUND_TASK_PROGRESS_TYPE}'`;
const ALL_LIFECYCLE_TYPES_SQL = `'${ITEM_STARTED_TYPE}', '${BACKGROUND_TASK_PROGRESS_TYPE}', '${BACKGROUND_TASK_COMPLETED_TYPE}'`;

function recomputeItemTriggerSql(threadExpr: string, itemExpr: string): string {
  return `
    DELETE FROM temp_active_background_tasks
    WHERE thread_id = ${threadExpr}
      AND item_id = ${itemExpr};
    INSERT OR REPLACE INTO temp_active_background_tasks (
      thread_id,
      item_id,
      task_type,
      skip_transcript
    )
    SELECT
      latest.thread_id,
      latest.item_id,
      json_extract(latest.data, '$.item.taskType'),
      CASE
        WHEN COALESCE(json_extract(latest.data, '$.item.skipTranscript'), 0) = 0
          THEN 0
        ELSE 1
      END
    FROM events AS latest
    WHERE latest.thread_id = ${threadExpr}
      AND latest.sequence = (
        SELECT MAX(candidate.sequence)
        FROM events AS candidate
        WHERE candidate.thread_id = ${threadExpr}
          AND candidate.item_kind = '${BACKGROUND_TASK_ITEM_KIND}'
          AND candidate.item_id = ${itemExpr}
          AND candidate.type IN (${ACTIVE_LIFECYCLE_TYPES_SQL})
      )
      AND NOT EXISTS (
        SELECT 1
        FROM events AS completed
        WHERE completed.thread_id = ${threadExpr}
          AND completed.item_kind = '${BACKGROUND_TASK_ITEM_KIND}'
          AND completed.item_id = ${itemExpr}
          AND completed.type = '${BACKGROUND_TASK_COMPLETED_TYPE}'
      )
      AND json_extract(latest.data, '$.item.status') = 'pending'
      AND json_extract(latest.data, '$.item.taskType') IN (${ACTIVE_TASK_TYPES_SQL})
      AND COALESCE(json_extract(latest.data, '$.item.foreground'), 0) = 0;
  `;
}

const ACTIVE_BACKGROUND_TASKS_TEMP_DDL = `
  CREATE TEMP TABLE IF NOT EXISTS temp_active_background_tasks_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    data_version INTEGER NOT NULL
  ) WITHOUT ROWID;

  CREATE TEMP TABLE IF NOT EXISTS temp_active_background_tasks (
    thread_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    task_type TEXT NOT NULL,
    skip_transcript INTEGER NOT NULL,
    PRIMARY KEY (thread_id, item_id)
  ) WITHOUT ROWID;

  CREATE TEMP TRIGGER IF NOT EXISTS temp_active_bg_tasks_events_ai_completed
  AFTER INSERT ON events
  WHEN NEW.item_kind = '${BACKGROUND_TASK_ITEM_KIND}'
    AND NEW.type = '${BACKGROUND_TASK_COMPLETED_TYPE}'
    AND NEW.item_id IS NOT NULL
  BEGIN
    DELETE FROM temp_active_background_tasks
    WHERE thread_id = NEW.thread_id
      AND item_id = NEW.item_id;
  END;

  CREATE TEMP TRIGGER IF NOT EXISTS temp_active_bg_tasks_events_ai_active
  AFTER INSERT ON events
  WHEN NEW.item_kind = '${BACKGROUND_TASK_ITEM_KIND}'
    AND NEW.type IN (${ACTIVE_LIFECYCLE_TYPES_SQL})
    AND NEW.item_id IS NOT NULL
  BEGIN
    DELETE FROM temp_active_background_tasks
    WHERE thread_id = NEW.thread_id
      AND item_id = NEW.item_id
      AND NOT EXISTS (
        SELECT 1
        FROM events AS newer
        WHERE newer.thread_id = NEW.thread_id
          AND newer.item_kind = '${BACKGROUND_TASK_ITEM_KIND}'
          AND newer.item_id = NEW.item_id
          AND newer.type IN (${ACTIVE_LIFECYCLE_TYPES_SQL})
          AND newer.sequence > NEW.sequence
      );
    INSERT OR REPLACE INTO temp_active_background_tasks (
      thread_id,
      item_id,
      task_type,
      skip_transcript
    )
    SELECT
      NEW.thread_id,
      NEW.item_id,
      json_extract(NEW.data, '$.item.taskType'),
      CASE
        WHEN COALESCE(json_extract(NEW.data, '$.item.skipTranscript'), 0) = 0
          THEN 0
        ELSE 1
      END
    WHERE json_extract(NEW.data, '$.item.status') = 'pending'
      AND json_extract(NEW.data, '$.item.taskType') IN (${ACTIVE_TASK_TYPES_SQL})
      AND COALESCE(json_extract(NEW.data, '$.item.foreground'), 0) = 0
      AND NOT EXISTS (
        SELECT 1
        FROM events AS completed
        WHERE completed.thread_id = NEW.thread_id
          AND completed.item_kind = '${BACKGROUND_TASK_ITEM_KIND}'
          AND completed.item_id = NEW.item_id
          AND completed.type = '${BACKGROUND_TASK_COMPLETED_TYPE}'
      )
      AND NOT EXISTS (
        SELECT 1
        FROM events AS newer
        WHERE newer.thread_id = NEW.thread_id
          AND newer.item_kind = '${BACKGROUND_TASK_ITEM_KIND}'
          AND newer.item_id = NEW.item_id
          AND newer.type IN (${ACTIVE_LIFECYCLE_TYPES_SQL})
          AND newer.sequence > NEW.sequence
      );
  END;

  CREATE TEMP TRIGGER IF NOT EXISTS temp_active_bg_tasks_events_au_old
  AFTER UPDATE ON events
  WHEN OLD.item_kind = '${BACKGROUND_TASK_ITEM_KIND}'
    AND OLD.type IN (${ALL_LIFECYCLE_TYPES_SQL})
    AND OLD.item_id IS NOT NULL
  BEGIN
    ${recomputeItemTriggerSql("OLD.thread_id", "OLD.item_id")}
  END;

  CREATE TEMP TRIGGER IF NOT EXISTS temp_active_bg_tasks_events_au_new
  AFTER UPDATE ON events
  WHEN NEW.item_kind = '${BACKGROUND_TASK_ITEM_KIND}'
    AND NEW.type IN (${ALL_LIFECYCLE_TYPES_SQL})
    AND NEW.item_id IS NOT NULL
    AND NOT (
      OLD.item_kind = '${BACKGROUND_TASK_ITEM_KIND}'
      AND OLD.type IN (${ALL_LIFECYCLE_TYPES_SQL})
      AND OLD.item_id IS NOT NULL
      AND OLD.thread_id = NEW.thread_id
      AND OLD.item_id = NEW.item_id
    )
  BEGIN
    ${recomputeItemTriggerSql("NEW.thread_id", "NEW.item_id")}
  END;

  CREATE TEMP TRIGGER IF NOT EXISTS temp_active_bg_tasks_events_ad
  AFTER DELETE ON events
  WHEN OLD.item_kind = '${BACKGROUND_TASK_ITEM_KIND}'
    AND OLD.type IN (${ALL_LIFECYCLE_TYPES_SQL})
    AND OLD.item_id IS NOT NULL
  BEGIN
    ${recomputeItemTriggerSql("OLD.thread_id", "OLD.item_id")}
  END;

  CREATE TEMP TRIGGER IF NOT EXISTS temp_active_bg_tasks_threads_ad
  AFTER DELETE ON threads
  BEGIN
    DELETE FROM temp_active_background_tasks
    WHERE thread_id = OLD.id;
  END;

  CREATE TEMP TRIGGER IF NOT EXISTS temp_active_bg_tasks_threads_au
  AFTER UPDATE OF id ON threads
  WHEN OLD.id <> NEW.id
  BEGIN
    UPDATE temp_active_background_tasks
    SET thread_id = NEW.id
    WHERE thread_id = OLD.id;
  END;

  CREATE TEMP TRIGGER IF NOT EXISTS temp_active_bg_tasks_projects_bd
  BEFORE DELETE ON projects
  BEGIN
    DELETE FROM temp_active_background_tasks
    WHERE thread_id IN (
      SELECT id FROM threads WHERE project_id = OLD.id
    );
  END;
`;

const BACKFILL_ACTIVE_BACKGROUND_TASKS_SQL = `
  INSERT OR REPLACE INTO temp.temp_active_background_tasks (
    thread_id,
    item_id,
    task_type,
    skip_transcript
  )
  WITH latest_background_task_state AS (
    SELECT
      events.thread_id AS thread_id,
      events.item_id AS item_id,
      MAX(
        CASE
          WHEN events.type IN (${ACTIVE_LIFECYCLE_TYPES_SQL})
            THEN events.sequence
          ELSE NULL
        END
      ) AS sequence,
      MAX(
        CASE
          WHEN events.type = '${BACKGROUND_TASK_COMPLETED_TYPE}' THEN 1
          ELSE 0
        END
      ) AS is_completed
    FROM events INDEXED BY events_background_task_thread_type_item_sequence_idx
    WHERE events.item_kind = '${BACKGROUND_TASK_ITEM_KIND}'
      AND events.type IN (${ALL_LIFECYCLE_TYPES_SQL})
      AND events.item_id IS NOT NULL
    GROUP BY events.thread_id, events.item_id
  )
  SELECT
    active_event.thread_id,
    latest.item_id,
    json_extract(active_event.data, '$.item.taskType'),
    CASE
      WHEN COALESCE(json_extract(active_event.data, '$.item.skipTranscript'), 0) = 0
        THEN 0
      ELSE 1
    END
  FROM latest_background_task_state latest
  JOIN events active_event
    ON active_event.thread_id = latest.thread_id
    AND active_event.sequence = latest.sequence
  JOIN threads
    ON threads.id = active_event.thread_id
  WHERE latest.is_completed = 0
    AND latest.sequence IS NOT NULL
    AND json_extract(active_event.data, '$.item.status') = 'pending'
    AND json_extract(active_event.data, '$.item.taskType') IN (${ACTIVE_TASK_TYPES_SQL})
    AND COALESCE(json_extract(active_event.data, '$.item.foreground'), 0) = 0
`;

interface ActiveBackgroundTasksProbeRow {
  dataVersion: number | null;
  hasRows: number;
}

interface ActiveBackgroundTasksHotStatements {
  probe: Database.Statement<[], ActiveBackgroundTasksProbeRow>;
  readUnscoped: Database.Statement<[number], ActiveBackgroundTaskCountRow>;
  readScoped: Database.Statement<[number, string], ActiveBackgroundTaskCountRow>;
}

const hotStatementsByConnection = new WeakMap<
  DbConnection,
  ActiveBackgroundTasksHotStatements
>();

function getHotStatements(
  root: DbConnection,
): ActiveBackgroundTasksHotStatements {
  let statements = hotStatementsByConnection.get(root);
  if (statements === undefined) {
    statements = {
      probe: root.$client.prepare<[], ActiveBackgroundTasksProbeRow>(`
        SELECT
          (SELECT data_version FROM temp.temp_active_background_tasks_state WHERE id = 1) AS dataVersion,
          EXISTS (SELECT 1 FROM temp.temp_active_background_tasks) AS hasRows
      `),
      readUnscoped: root.$client.prepare<[number], ActiveBackgroundTaskCountRow>(
        `
        SELECT
          thread_id AS threadId,
          SUM(
            CASE
              WHEN task_type = '${LOCAL_WORKFLOW_TASK_TYPE}' THEN 1
              ELSE 0
            END
          ) AS activeWorkflowCount,
          SUM(
            CASE
              WHEN task_type IN ('${LOCAL_AGENT_TASK_TYPE}', '${LOCAL_SUBAGENT_TASK_TYPE}')
                THEN 1
              ELSE 0
            END
          ) AS activeBackgroundAgentCount,
          SUM(
            CASE
              WHEN task_type IN ('${LOCAL_BASH_TASK_TYPE}', '${LOCAL_SCRIPT_TASK_TYPE}')
                THEN 1
              ELSE 0
            END
          ) AS activeBackgroundCommandCount
        FROM temp.temp_active_background_tasks
        WHERE (? = 1 OR skip_transcript = 0)
        GROUP BY thread_id
        ORDER BY thread_id
      `,
      ),
      readScoped: root.$client.prepare<
        [number, string],
        ActiveBackgroundTaskCountRow
      >(`
        SELECT
          thread_id AS threadId,
          SUM(
            CASE
              WHEN task_type = '${LOCAL_WORKFLOW_TASK_TYPE}' THEN 1
              ELSE 0
            END
          ) AS activeWorkflowCount,
          SUM(
            CASE
              WHEN task_type IN ('${LOCAL_AGENT_TASK_TYPE}', '${LOCAL_SUBAGENT_TASK_TYPE}')
                THEN 1
              ELSE 0
            END
          ) AS activeBackgroundAgentCount,
          SUM(
            CASE
              WHEN task_type IN ('${LOCAL_BASH_TASK_TYPE}', '${LOCAL_SCRIPT_TASK_TYPE}')
                THEN 1
              ELSE 0
            END
          ) AS activeBackgroundCommandCount
        FROM temp.temp_active_background_tasks
        WHERE (? = 1 OR skip_transcript = 0)
          AND thread_id IN (SELECT CAST(value AS text) FROM json_each(?))
        GROUP BY thread_id
        ORDER BY thread_id
      `),
    };
    hotStatementsByConnection.set(root, statements);
  }
  return statements;
}

function runInProjectionSavepoint(
  sqlite: Database.Database,
  work: () => void,
): void {
  sqlite.exec("SAVEPOINT temp_active_background_tasks_sync");
  try {
    work();
    sqlite.exec("RELEASE SAVEPOINT temp_active_background_tasks_sync");
  } catch (error) {
    try {
      sqlite.exec("ROLLBACK TO SAVEPOINT temp_active_background_tasks_sync");
      sqlite.exec("RELEASE SAVEPOINT temp_active_background_tasks_sync");
    } catch {}
    throw error;
  }
}

function rebuildProjection(
  sqlite: Database.Database,
  dataVersion: number,
): void {
  runInProjectionSavepoint(sqlite, () => {
    sqlite.exec(ACTIVE_BACKGROUND_TASKS_TEMP_DDL);
    sqlite.exec("DELETE FROM temp.temp_active_background_tasks");
    sqlite.prepare(BACKFILL_ACTIVE_BACKGROUND_TASKS_SQL).run();
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO temp.temp_active_background_tasks_state (id, data_version) VALUES (1, ?)",
      )
      .run(dataVersion);
  });
}

function syncProjection(
  db: DbQueryConnection,
): { hasRows: boolean; root: DbConnection } | null {
  const root = rootConnectionOf(db);
  if (root === undefined) return null;
  const currentDataVersion = getDatabaseDataVersion(root);
  let probe: ActiveBackgroundTasksProbeRow | undefined;
  try {
    probe = getHotStatements(root).probe.get();
  } catch {
    hotStatementsByConnection.delete(root);
    probe = undefined;
  }

  if (probe === undefined || probe.dataVersion !== currentDataVersion) {
    hotStatementsByConnection.delete(root);
    try {
      rebuildProjection(root.$client, currentDataVersion);
    } catch {
      return null;
    }
    probe = getHotStatements(root).probe.get();
  }

  return {
    hasRows: probe?.hasRows === 1,
    root,
  };
}

export function listActiveBackgroundTaskCountsFromProjection(
  db: DbQueryConnection,
  args: ListActiveBackgroundTaskCountsByThreadIdsArgs,
): ActiveBackgroundTaskCountRow[] | null {
  if (args.threadIds?.length === 0) {
    return [];
  }
  const synced = syncProjection(db);
  if (synced === null) {
    return null;
  }
  if (!synced.hasRows) {
    return [];
  }
  const statements = getHotStatements(synced.root);
  const includeSkipped = args.includeSkippedTranscript === true ? 1 : 0;
  const rows =
    args.threadIds === undefined
      ? statements.readUnscoped.all(includeSkipped)
      : statements.readScoped.all(includeSkipped, JSON.stringify(args.threadIds));
  return rows.sort((left, right) =>
    left.threadId < right.threadId
      ? -1
      : left.threadId > right.threadId
        ? 1
        : 0,
  );
}
