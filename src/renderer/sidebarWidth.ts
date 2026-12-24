export const MIN_SIDEBAR = 200;
export const MAX_SIDEBAR = 480;

/** A width inside the limits, or null to leave the stylesheet's default. */
export function sidebarWidth(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(Math.min(MAX_SIDEBAR, Math.max(MIN_SIDEBAR, value))) : null;
}
