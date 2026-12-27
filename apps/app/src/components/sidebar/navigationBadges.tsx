import {
  useEffect,
  type ComponentType,
  type Dispatch,
  type SetStateAction,
} from "react";
import type { ExperimentalBadge } from "@get-bb/plugin-sdk";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import type { PluginNavPanelSlot } from "@/lib/plugin-slots";

export type NavigationBadges = ReadonlyMap<string, ExperimentalBadge>;

type UseNavigationBadge = NonNullable<
  PluginNavPanelSlot["experimental_useBadge"]
>;

interface NavigationBadgeSourceProps {
  itemId: string;
  setBadges: Dispatch<SetStateAction<NavigationBadges>>;
}

const MAX_BADGE_TEXT_GRAPHEMES = 8;
const graphemeSegmenter = new Intl.Segmenter(undefined, {
  granularity: "grapheme",
});

function graphemeCount(text: string): number {
  let count = 0;
  for (const _segment of graphemeSegmenter.segment(text)) count += 1;
  return count;
}

type ParsedBadgeResult =
  | { ok: true; data: ExperimentalBadge | null }
  | { ok: false; message: string };

function isBadgeTone(
  value: unknown,
): value is NonNullable<ExperimentalBadge["tone"]> {
  return value === "neutral" || value === "warning" || value === "critical";
}

function parseNavigationBadge(value: unknown): ParsedBadgeResult {
  if (value === null) return { ok: true, data: null };
  if (typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, message: "expected an object or null" };
  }
  for (const key of Object.keys(value)) {
    if (
      key !== "count" &&
      key !== "text" &&
      key !== "tone" &&
      key !== "label"
    ) {
      return { ok: false, message: `unrecognized key "${key}"` };
    }
  }
  const rawCount = Reflect.get(value, "count");
  let count: number | undefined;
  if (rawCount !== undefined) {
    if (
      typeof rawCount !== "number" ||
      !Number.isInteger(rawCount) ||
      rawCount <= 0
    ) {
      return { ok: false, message: "count must be a positive integer" };
    }
    count = rawCount;
  }
  const rawText = Reflect.get(value, "text");
  let text: string | undefined;
  if (rawText !== undefined) {
    if (typeof rawText !== "string") {
      return { ok: false, message: "text must be a string" };
    }
    const trimmed = rawText.trim();
    if (trimmed.length === 0) {
      return { ok: false, message: "text must not be empty" };
    }
    if (graphemeCount(trimmed) > MAX_BADGE_TEXT_GRAPHEMES) {
      return {
        ok: false,
        message: `text must be at most ${MAX_BADGE_TEXT_GRAPHEMES} characters`,
      };
    }
    text = trimmed;
  }
  const rawTone = Reflect.get(value, "tone");
  let tone: ExperimentalBadge["tone"];
  if (rawTone !== undefined) {
    if (!isBadgeTone(rawTone)) {
      return {
        ok: false,
        message: "tone must be neutral, warning, or critical",
      };
    }
    tone = rawTone;
  }
  const rawLabel = Reflect.get(value, "label");
  if (typeof rawLabel !== "string") {
    return { ok: false, message: "label must be a string" };
  }
  const label = rawLabel.trim();
  if (label.length === 0) {
    return { ok: false, message: "label must not be empty" };
  }
  if (count !== undefined && text !== undefined) {
    return { ok: false, message: "count and text cannot both be set" };
  }
  return {
    ok: true,
    data: {
      ...(count === undefined ? {} : { count }),
      ...(text === undefined ? {} : { text }),
      ...(tone === undefined ? {} : { tone }),
      label,
    },
  };
}

function sameBadge(
  left: ExperimentalBadge | undefined | null,
  right: ExperimentalBadge,
): boolean {
  return (
    left?.count === right.count &&
    left?.text === right.text &&
    (left?.tone ?? "neutral") === (right.tone ?? "neutral") &&
    left?.label === right.label
  );
}

function withBadge(
  badges: NavigationBadges,
  itemId: string,
  badge: ExperimentalBadge | null,
): NavigationBadges {
  const current = badges.get(itemId);
  if (badge === null) {
    if (current === undefined) return badges;
    const next = new Map(badges);
    next.delete(itemId);
    return next;
  }
  if (sameBadge(current, badge)) return badges;
  return new Map(badges).set(itemId, badge);
}

const navigationBadgeSources = new WeakMap<
  UseNavigationBadge,
  ComponentType<NavigationBadgeSourceProps>
>();

function navigationBadgeSource(
  useNavigationBadge: UseNavigationBadge,
): ComponentType<NavigationBadgeSourceProps> {
  const cached = navigationBadgeSources.get(useNavigationBadge);
  if (cached) return cached;
  function NavigationBadgeSource({
    itemId,
    setBadges,
  }: NavigationBadgeSourceProps) {
    const parsed = parseNavigationBadge(useNavigationBadge());
    if (!parsed.ok) {
      throw new Error(
        `experimental_useBadge returned an invalid badge: ${parsed.message}`,
      );
    }
    const count = parsed.data?.count;
    const text = parsed.data?.text;
    const tone = parsed.data?.tone;
    const label = parsed.data?.label;
    useEffect(() => {
      setBadges((badges) =>
        withBadge(
          badges,
          itemId,
          label === undefined
            ? null
            : {
                ...(count === undefined ? {} : { count }),
                ...(text === undefined ? {} : { text }),
                ...(tone === undefined ? {} : { tone }),
                label,
              },
        ),
      );
      return () => setBadges((badges) => withBadge(badges, itemId, null));
    }, [count, itemId, label, setBadges, text, tone]);
    return null;
  }
  navigationBadgeSources.set(useNavigationBadge, NavigationBadgeSource);
  return NavigationBadgeSource;
}

export function NavigationBadgeSources({
  panels,
  setBadges,
}: {
  panels: readonly { itemId: string; panel: PluginNavPanelSlot }[];
  setBadges: Dispatch<SetStateAction<NavigationBadges>>;
}) {
  return panels.map(({ itemId, panel }) => {
    const useNavigationBadge = panel.experimental_useBadge;
    if (useNavigationBadge === undefined) return null;
    const Source = navigationBadgeSource(useNavigationBadge);
    return (
      <PluginSlotMount
        key={`${panel.pluginId}/${panel.id}/${panel.generation}`}
        pluginId={panel.pluginId}
        slotKind="navPanelBadge"
        slotId={panel.id}
        crashFallback={null}
      >
        <Source itemId={itemId} setBadges={setBadges} />
      </PluginSlotMount>
    );
  });
}
