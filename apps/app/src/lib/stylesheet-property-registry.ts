interface PropertyRegistry {
  registerProperty(definition: PropertyDefinition): void;
}

interface PropertyRuleSheet {
  readonly cssRules: ArrayLike<CSSRule>;
  readonly ownerNode?: Node | null;
  deleteRule(index: number): void;
}

interface RegistryCache {
  scannedSheets: WeakSet<PropertyRuleSheet>;
  registered: Map<string, string>;
}

const registryCaches = new WeakMap<PropertyRegistry, RegistryCache>();

function cacheFor(registry: PropertyRegistry): RegistryCache {
  let cache = registryCaches.get(registry);
  if (cache === undefined) {
    cache = {
      scannedSheets: new WeakSet(),
      registered: new Map(),
    };
    registryCaches.set(registry, cache);
  }
  return cache;
}

function canSkipInlineStyleSheet(sheet: PropertyRuleSheet): boolean {
  const owner = sheet.ownerNode;
  if (
    owner === undefined ||
    owner === null ||
    typeof HTMLStyleElement === "undefined" ||
    !(owner instanceof HTMLStyleElement)
  ) {
    return false;
  }
  const text = owner.textContent;
  return text !== null && text.length > 0 && !text.includes("@property");
}

function isPropertyRule(rule: CSSRule): rule is CSSPropertyRule {
  if (
    typeof CSSPropertyRule === "function" &&
    typeof CSSRule === "function" &&
    rule instanceof CSSRule
  ) {
    return rule instanceof CSSPropertyRule;
  }
  if (rule.type !== undefined && rule.type !== 0) {
    return false;
  }
  return "syntax" in rule && "inherits" in rule && "initialValue" in rule;
}

function definitionOf(rule: CSSPropertyRule): PropertyDefinition {
  return rule.initialValue === null
    ? { name: rule.name, syntax: rule.syntax, inherits: rule.inherits }
    : {
        name: rule.name,
        syntax: rule.syntax,
        inherits: rule.inherits,
        initialValue: rule.initialValue,
      };
}

function definitionKey(definition: PropertyDefinition): string {
  return JSON.stringify([
    definition.syntax,
    definition.inherits,
    definition.initialValue ?? null,
  ]);
}

function readableRules(sheet: PropertyRuleSheet): ArrayLike<CSSRule> | null {
  try {
    return sheet.cssRules;
  } catch {
    return null;
  }
}

export function moveStylesheetPropertiesToRegistry(
  sheets: Iterable<PropertyRuleSheet>,
  registry: PropertyRegistry,
): void {
  const cache = cacheFor(registry);
  for (const sheet of sheets) {
    if (cache.scannedSheets.has(sheet)) continue;
    if (canSkipInlineStyleSheet(sheet)) {
      cache.scannedSheets.add(sheet);
      continue;
    }
    const rules = readableRules(sheet);
    if (rules === null) continue;
    cache.scannedSheets.add(sheet);
    for (let index = rules.length - 1; index >= 0; index -= 1) {
      const rule = rules[index];
      if (rule === undefined || !isPropertyRule(rule)) continue;
      const definition = definitionOf(rule);
      const key = definitionKey(definition);
      const existing = cache.registered.get(definition.name);
      if (existing === undefined) {
        try {
          registry.registerProperty(definition);
        } catch {
          continue;
        }
        cache.registered.set(definition.name, key);
      } else if (existing !== key) {
        continue;
      }
      sheet.deleteRule(index);
    }
  }
}
