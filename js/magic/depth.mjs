import { INPUT } from "./settings.mjs";

const BONES = [[0, 5], [0, 9], [0, 13], [0, 17], [5, 13], [5, 17], [9, 17]];
export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
export const smooth = (from, to, elapsed, tau) => from + (to - from) * (1 - Math.exp(-elapsed / tau));

export function deadZone(value, radius) {
    return Math.sign(value) * Math.max(0, Math.abs(value) - radius);
}

export function apparentPalmSize(points, world, aspect) {
    if (world?.length !== 21) return null;
    let screen = 0;
    let projected = 0;
    let reference = 0;
    for (const [a, b] of BONES) {
        const x = (points[a].x - points[b].x) * aspect;
        const y = points[a].y - points[b].y;
        screen += x * x + y * y;
        const dx = world[a].x - world[b].x;
        const dy = world[a].y - world[b].y;
        const dz = world[a].z - world[b].z;
        const plane = dx * dx + dy * dy;
        projected += plane;
        reference += plane + dz * dz;
    }
    const visibility = Math.sqrt(projected / reference);
    if (!Number.isFinite(visibility) || visibility < 0.55 || !Number.isFinite(screen)) return null;
    const size = Math.sqrt(screen / BONES.length) / visibility;
    return size >= 0.025 && size <= 1.4 ? size : null;
}

export function depthOffset(initial, current) {
    const offset = deadZone(Math.log(current / initial), INPUT.depthDeadZone) * INPUT.depthSensitivity;
    return clamp(offset, -INPUT.maxDepthOffset, INPUT.maxDepthOffset);
}

export function twoHandScale(initialScale, initialDistance, currentDistance) {
    if (initialDistance <= 0.0001) return initialScale;
    const ratio = currentDistance / initialDistance;
    const scale = Math.abs(ratio - 1) <= INPUT.scaleDeadZone ? initialScale : initialScale * ratio;
    return clamp(scale, INPUT.minScale, INPUT.maxScale);
}
