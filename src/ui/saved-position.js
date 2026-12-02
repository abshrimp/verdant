// Saved player position: restored on the next visit when it is still
// on land inside the island; otherwise the normal start point is used.
export const POSITION_KEY = 'verdant.position.v1';
export function readSavedPosition(storage, world, waterLevelAt) {
  try {
    const v = JSON.parse(storage?.getItem(POSITION_KEY) ?? 'null');
    if (!v || ![v.x, v.z, v.yaw].every(Number.isFinite)) return null;
    const lim = world.size * 0.5 - 24,
      y = world.heightAt(v.x, v.z);
    if (
      Math.abs(v.x) > lim ||
      Math.abs(v.z) > lim ||
      !Number.isFinite(y) ||
      y < waterLevelAt(world, v.x, v.z) + 0.05
    )
      return null;
    return { x: v.x, z: v.z, yaw: v.yaw };
  } catch {
    return null;
  }
}
