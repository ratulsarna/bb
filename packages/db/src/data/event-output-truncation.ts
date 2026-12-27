import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { RETAINED_EVENT_OUTPUT_TARGETS } from "../retained-event-output.js";
import { events } from "../schema.js";

const TRUNCATABLE_ITEM_KINDS_SQL = sql.raw(
  `(${RETAINED_EVENT_OUTPUT_TARGETS.map((target) => `'${target.itemKind}'`).join(", ")})`,
);

const INLINE_OUTPUT_PATHS_WITH_KINDS = Array.from(
  RETAINED_EVENT_OUTPUT_TARGETS.reduce((byPath, target) => {
    const path = `$.item.${target.outputPath}`;
    const kinds = byPath.get(path) ?? [];
    kinds.push(target.itemKind);
    byPath.set(path, kinds);
    return byPath;
  }, new Map<string, string[]>()),
  ([path, itemKinds]) => ({
    itemKindsSql: sql.raw(
      `(${itemKinds.map((kind) => `'${kind}'`).join(", ")})`,
    ),
    path,
  }),
);

const NOOP_JSON_PATH = "$.__bb_timeline_truncation_noop__";

function truncationMarkerSql(originalLength: SQL, max: number): SQL {
  return sql`char(10) || '…[' || printf('%,d', ${originalLength} - ${max}) || ' more characters truncated]'`;
}

function pathOverflowsSql(path: string, maxInlineOutputChars: number): SQL {
  return sql`json_type(${events.data}, ${path}) = 'text' AND length(json_extract(${events.data}, ${path})) > ${maxInlineOutputChars}`;
}

function truncatedPathValueSql(
  path: string,
  maxInlineOutputChars: number,
): SQL {
  const value = sql`json_extract(${events.data}, ${path})`;
  return sql`substr(${value}, 1, ${maxInlineOutputChars}) || ${truncationMarkerSql(sql`length(${value})`, maxInlineOutputChars)}`;
}

export function truncatedEventDataColumn(
  maxInlineOutputChars: number,
): SQL<string> {
  const knownKindBranches: SQL[] = [];
  const legacyOverflowChecks: SQL[] = [];
  const legacyPairs: SQL[] = [];

  for (const { path, itemKindsSql } of INLINE_OUTPUT_PATHS_WITH_KINDS) {
    const overflows = pathOverflowsSql(path, maxInlineOutputChars);
    const truncatedValue = truncatedPathValueSql(path, maxInlineOutputChars);
    knownKindBranches.push(
      sql`WHEN ${events.itemKind} IN ${itemKindsSql} THEN CASE WHEN ${overflows} THEN json_replace(${events.data}, ${path}, ${truncatedValue}) ELSE ${events.data} END`,
    );
    legacyOverflowChecks.push(overflows);
    legacyPairs.push(
      sql`CASE WHEN ${overflows} THEN ${path} ELSE ${NOOP_JSON_PATH} END`,
      truncatedValue,
    );
  }

  return sql<string>`CASE
    WHEN octet_length(${events.data}) <= ${maxInlineOutputChars} THEN ${events.data}
    WHEN ${events.itemKind} IS NOT NULL AND ${events.itemKind} NOT IN ${TRUNCATABLE_ITEM_KINDS_SQL} THEN ${events.data}
    WHEN ${events.itemKind} IS NULL AND json_type(${events.data}, '$.item') IS NULL THEN ${events.data}
    WHEN length(${events.data}) <= ${maxInlineOutputChars} THEN ${events.data}
    ${sql.join(knownKindBranches, sql`\n    `)}
    WHEN ${sql.join(legacyOverflowChecks, sql` OR `)} THEN json_replace(${events.data}, ${sql.join(legacyPairs, sql`, `)})
    ELSE ${events.data}
  END`;
}
