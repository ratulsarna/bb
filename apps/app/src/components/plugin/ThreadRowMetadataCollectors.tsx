import { defineSplit } from "@/lib/define-split";
import { usePluginSlotKind } from "@/lib/plugin-slots";

const LazyThreadRowMetadataCollectors = defineSplit({
  id: "thread-row-metadata-collectors",
  load: () =>
    import("./ThreadRowMetadataCollectorsView").then(
      (module) => module.ThreadRowMetadataCollectorsView,
    ),
  loading: () => null,
  tier: "intent",
  suspends: false,
});

export function ThreadRowMetadataCollectors() {
  const registrations = usePluginSlotKind("threadRowMetadata");
  return registrations.length > 0 ? <LazyThreadRowMetadataCollectors /> : null;
}
