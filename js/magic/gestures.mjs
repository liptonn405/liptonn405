import { Matrix4, Quaternion, Vector3 } from "./vendor/three/build/three.module.min.js";
import { apparentPalmSize, smooth } from "./depth.mjs";
import { INPUT } from "./settings.mjs";

export const TRACKING_GRACE = 210;
export const TRACKING_STALL = 500;

const PALM_LANDMARKS = [0, 5, 9, 13, 17];
const distance = (a, b, aspect = 1) => Math.hypot((a.x - b.x) * aspect, a.y - b.y);
const blend = (from, to, alpha) => from + (to - from) * alpha;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

function cursorPoint(previous, sample, elapsed, aspect) {
    const gap = distance(previous, sample, aspect);
    if (gap <= INPUT.cursorDeadZone) return previous;
    const speed = gap * 1000 / elapsed;
    const tau = blend(INPUT.nearSmoothingMs, INPUT.fastSmoothingMs, Math.min(1, speed / 1.2));
    const alpha = (1 - Math.exp(-elapsed / tau)) * (1 - INPUT.cursorDeadZone / gap);
    return { x: blend(previous.x, sample.x, alpha), y: blend(previous.y, sample.y, alpha) };
}

export function pointerToScreen({ x, y }, mirrored = false) {
    return { x: clamp(mirrored ? 1 - x : x, 0, 1), y: clamp(y, 0, 1) };
}

export function toNdc({ x, y }) {
    return { x: x * 2 - 1, y: 1 - y * 2 };
}

export function palmOrientation(world) {
    if (world?.length !== 21) return null;
    const palm = [0, 5, 9, 17].map(index => world[index]);
    if (palm.some(point => ![point?.x, point?.y, point?.z].every(Number.isFinite))) return null;
    // MediaPipe x points right, y down and z away. The mirrored camera view reverses all three.
    const [wrist, index, middle, little] = palm.map(({ x, y, z }) => new Vector3(-x, -y, -z));
    const up = middle.sub(wrist);
    const across = index.sub(little);
    if (up.lengthSq() < 0.0001 || across.lengthSq() < 0.0001) return null;
    up.normalize();
    across.normalize();
    const normal = new Vector3().crossVectors(across, up);
    if (normal.lengthSq() < 0.06) return null;
    normal.normalize();
    across.crossVectors(up, normal);
    return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(across, up, normal));
}

export class Pinch {
    state = "unarmed";
    pending = null;

    update(ratio, time) {
        const next = this.state === "open" && ratio < 0.26 ? "closed"
            : this.state !== "open" && ratio > 0.40 ? "open" : null;
        if (!next) {
            this.pending = null;
            return null;
        }
        if (this.pending?.next !== next) {
            this.pending = { next, time };
            return null;
        }
        if (time - this.pending.time < 60) return null;
        const previous = this.state;
        this.state = next;
        this.pending = null;
        if (previous === "unarmed") return null;
        return next === "closed" ? "pinch" : "release";
    }
}

function measurements(points, world, handedness, aspect) {
    if (points.length !== 21 || points.some(point => !Number.isFinite(point.x) || !Number.isFinite(point.y))) return null;
    const palm = { x: 0, y: 0 };
    for (const index of PALM_LANDMARKS) {
        palm.x += points[index].x / PALM_LANDMARKS.length;
        palm.y += points[index].y / PALM_LANDMARKS.length;
    }
    const spread = (distance(points[0], points[9], aspect) + distance(points[5], points[17], aspect)) / 2;
    if (spread < 0.018) return null;
    const tip = { x: (points[4].x + points[8].x) / 2, y: (points[4].y + points[8].y) / 2 };
    return {
        palm, tip: pointerToScreen(tip, true), points, handedness, world,
        ratio: distance(points[4], points[8], aspect) / spread,
        palmSize: apparentPalmSize(points, world, aspect),
    };
}

function associationCost(sample, track, time, aspect) {
    const dt = Math.min(95, time - track.seen);
    const prediction = {
        x: track.palm.x + track.dx * dt,
        y: track.palm.y + track.dy * dt,
    };
    const movement = distance(sample.palm, prediction, aspect);
    if (movement > 0.35) return Infinity;
    const differentHand = sample.handedness && track.handedness && sample.handedness !== track.handedness;
    return movement + (differentHand ? 0.13 : 0);
}

function associate(samples, tracks, time, aspect) {
    let best = [];
    let bestCost = Infinity;
    function evaluate(choices, cost) {
        const sample = samples[choices.length];
        if (!sample) {
            if (cost < bestCost) {
                best = choices;
                bestCost = cost;
            }
            return;
        }
        for (const track of tracks) {
            if (!choices.includes(track)) {
                evaluate([...choices, track], cost + associationCost(sample, track, time, aspect));
            }
        }
        evaluate([...choices, null], cost + 0.31);
    }
    evaluate([], 0);
    return best;
}

export class HandIdentity {
    tracks = [];
    lastId = 0;

    clear() {
        this.tracks = [];
    }

    update(result, time, aspect) {
        const sides = result.handedness ?? result.handednesses ?? [];
        const samples = result.landmarks.slice(0, 2).flatMap((points, index) => {
            const side = sides[index]?.[0];
            const sample = measurements(points, result.worldLandmarks?.[index], side?.score >= 0.65 ? side.categoryName : null, aspect);
            return sample ? [sample] : [];
        });
        // A delayed inference result is different from a frame where the hand is absent.
        this.tracks = this.tracks.filter(track => time - track.seen <= TRACKING_STALL
            && (track.missingSince == null || time - track.missingSince <= TRACKING_GRACE));
        const assignments = associate(samples, this.tracks, time, aspect);
        for (const track of this.tracks) {
            if (!assignments.includes(track)) track.missingSince ??= time;
        }
        return samples.map((sample, index) => {
            let track = assignments[index];
            if (!track) {
                track = {
                    id: ++this.lastId, pinch: new Pinch(), seen: time,
                    tip: sample.tip, palm: sample.palm, ratio: sample.ratio,
                    dx: 0, dy: 0, handedness: sample.handedness,
                };
                this.tracks.push(track);
            }
            const dt = clamp(time - track.seen, 1, 200);
            // A fingertip can briefly jump to another landmark while the palm stays put.
            const tipJump = distance(track.tip, sample.tip, aspect) > INPUT.cursorJumpDistance
                && distance(track.palm, sample.palm, aspect) < INPUT.cursorJumpDistance / 2;
            const confirmed = track.tipCandidate && dt < 135 && track.missingSince == null
                && distance(track.tipCandidate, sample.tip, aspect) < INPUT.cursorJumpDistance / 2;
            if (tipJump && !confirmed) track.tipCandidate = sample.tip;
            else {
                track.tip = cursorPoint(track.tip, sample.tip, dt, aspect);
                track.tipCandidate = null;
            }
            track.dx = blend(track.dx, clamp((sample.palm.x - track.palm.x) / dt, -0.003, 0.003), 0.52);
            track.dy = blend(track.dy, clamp((sample.palm.y - track.palm.y) / dt, -0.003, 0.003), 0.52);
            track.palm = sample.palm;
            track.ratio = blend(track.ratio, sample.ratio, 1 - Math.exp(-dt / 26));
            if (sample.palmSize !== null) {
                track.palmSize = smooth(track.palmSize ?? sample.palmSize, sample.palmSize, dt, 40);
            }
            track.handedness ??= sample.handedness;
            track.missingSince = null;
            track.seen = time;
            const edge = track.pinch.update(track.ratio, time);
            const closed = track.pinch.state === "closed";
            return { id: track.id, point: track.tip, edge, closed, landmarks: sample.points,
                orientation: closed ? palmOrientation(sample.world) : null,
                palmSize: sample.palmSize === null ? null : track.palmSize };
        });
    }
}
