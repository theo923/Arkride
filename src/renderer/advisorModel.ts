import type { ModelInfo } from '../shared/types.ts';

/** Splits a saved `provider/id[:level]` at a listed model; ids may hold colons of their own. */
export function modelOf(value: string, models: ModelInfo[]) {
  const at = (id: string) => models.find(model => model.id === id);
  const whole = at(value);
  if (whole) return { model: whole, id: value, level: '' };
  const colon = value.lastIndexOf(':');
  const base = colon < 0 ? undefined : at(value.slice(0, colon));
  return base ? { model: base, id: base.id, level: value.slice(colon + 1) } : { model: undefined, id: value, level: '' };
}
