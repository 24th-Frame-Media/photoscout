/** Map modes where a click is being consumed by picking or drawing. */
export type MapMode = 'browse' | 'pick-spot' | 'draw' | 'anchor';

/**
 * Whether a right-click or long-press on the map may start a new private spot.
 *
 * This is the same gate as the "+ Add" menu: someone is signed in, the map is browsing, and no editor or route
 * staging flow is open. Suggesting a public spot is a separate, menu-only action.
 */
export function canAddSpotFromMap(user: unknown, mode: MapMode, editing: unknown, staging: boolean): boolean {
  return !!user && mode === 'browse' && !editing && !staging;
}
