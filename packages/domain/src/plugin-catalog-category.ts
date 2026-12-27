import { z } from "zod";
import { PLUGIN_CATALOG_CATEGORY_ID_PATTERN } from "./plugin-catalog-categories.js";

export {
  PLUGIN_CATALOG_CATEGORIES,
  PLUGIN_CATALOG_CATEGORY_ID_PATTERN,
  pluginCatalogCategory,
} from "./plugin-catalog-categories.js";

export const pluginCatalogCategoryIdSchema = z
  .string()
  .regex(PLUGIN_CATALOG_CATEGORY_ID_PATTERN);

export const pluginMarketplaceCollectionIdSchema = z
  .string()
  .regex(PLUGIN_CATALOG_CATEGORY_ID_PATTERN);

export const pluginMarketplaceCollectionPluginIdSchema = z
  .string()
  .regex(PLUGIN_CATALOG_CATEGORY_ID_PATTERN);

export const pluginMarketplaceCategorySchema = z.object({
  id: pluginCatalogCategoryIdSchema,
  displayName: z.string().min(1),
  description: z.string().min(1),
});

export const pluginMarketplaceCollectionSchema = z.object({
  id: pluginMarketplaceCollectionIdSchema,
  displayName: z.string().min(1),
  pluginIds: z
    .array(pluginMarketplaceCollectionPluginIdSchema)
    .superRefine((pluginIds, ctx) => {
      const seen = new Set<string>();
      pluginIds.forEach((pluginId, index) => {
        if (seen.has(pluginId)) {
          ctx.addIssue({
            code: "custom",
            path: [index],
            message: `duplicate plugin id "${pluginId}"`,
          });
        }
        seen.add(pluginId);
      });
    }),
});

export type PluginMarketplaceCategory = z.infer<
  typeof pluginMarketplaceCategorySchema
>;
export type PluginMarketplaceCollection = z.infer<
  typeof pluginMarketplaceCollectionSchema
>;
