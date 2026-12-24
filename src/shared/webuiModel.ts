import type { WebuiCatalog, WebuiSettings } from './types.ts';

/** Picks a model and ticks the tools it comes with, on top of those already ticked; '' picks none. */
export function withModel(webui: WebuiSettings, model: string, catalog: WebuiCatalog | null): WebuiSettings {
  const attached = catalog?.models.find(entry => entry.id === model)?.toolIds ?? [];
  return { ...webui, model, toolIds: [...new Set([...webui.toolIds, ...attached])] };
}
