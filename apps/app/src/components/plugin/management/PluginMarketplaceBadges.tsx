import type { PluginCatalogSearchEntry } from "@/hooks/queries/plugin-catalog-queries";
import { PluginNameTag } from "./PluginNameTag";

export function PluginMarketplaceBadges({
  entry,
}: {
  entry: Pick<PluginCatalogSearchEntry, "listings">;
}) {
  if (entry.listings.length < 2) return null;
  return (
    <span className="flex flex-wrap items-center gap-1">
      {entry.listings.map((listing) => (
        <PluginNameTag
          key={listing.marketplace}
          tag={{ label: listing.marketplaceDisplayName, tone: "neutral" }}
        />
      ))}
    </span>
  );
}
