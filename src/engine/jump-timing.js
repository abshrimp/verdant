// Keep visual flight phase locked to the actual simulated vertical motion.
export const JUMP_SPEED = 5.7;
export const GRAVITY = 16;
export const NOMINAL_FLIGHT_TIME = (2 * JUMP_SPEED) / GRAVITY;
export function flightPhase(vy, elapsed, launched = true) {
  const p = Number.isFinite(vy) ? (JUMP_SPEED - vy) / (2 * JUMP_SPEED) : elapsed / NOMINAL_FLIGHT_TIME;
  return Math.min(1, Math.max(launched ? 0 : 0.5, p));
}
