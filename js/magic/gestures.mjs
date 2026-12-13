import { Matrix4, Quaternion, Vector3 } from "./vendor/three/build/three.module.min.js";
import { apparentPalmSize, smooth } from "./depth.mjs";
import { PoseFilter, fingerPose } from "./pose.mjs";
import { INPUT, INTENT } from "./settings.mjs";

export const TRACKING_GRACE = INTENT.lossMs;
export const TRACKING_STALL = INTENT.stallMs;

const PALM_LANDMARKS = [0, 5, 9, 13, 17];
const distance = (a, b, aspect = 1) => Math.hypot((a.x - b.x) * aspect, a.y - b.y);
const blend = (from, to, alpha) => from + (to - from) * alpha;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

function filterCursor(track, sample, elapsed, aspect, stability = 1) {
    const previous = track.tip;
    const gap = distance(previous, sample, aspect);
    const rawTravel = distance(track.rawTip, sample, aspect);
    const dx = (sample.x - track.rawTip.x) * aspect;
    const dy = sample.y - track.rawTip.y;
    const aligned = dx * track.tipDx + dy * track.tipDy > 0;
    // A large displacement needs one sample. A small displacement needs
    // directional agreement so alternating landmark noise cannot open the filter.
    const motion = rawTravel > .025 || aligned ? rawTravel * 1000 / elapsed : 0;
    const response = clamp((motion - .18) / .88, 0, 1);
    const deadZone = blend(INPUT.cursorDeadZone * stability, .0011, response);
    track.rawTip = sample;
    track.tipDx = dx;
    track.tipDy = dy;
    if (gap <= deadZone) return previous;
    const timeConstant = blend(INPUT.nearSmoothingMs * stability, INPUT.fastSmoothingMs, response);
    const alpha = (1 - Math.exp(-elapsed / timeConstant)) * (1 - deadZone / gap);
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

    update(ratio, time, close = INTENT.defaultPinch) {
        if (this.pending && time - this.pending.last > INTENT.sampleGapMs) this.pending = null;
        const next = this.state === "open" && ratio < close ? "closed"
            : this.state !== "open" && ratio > close + INTENT.pinchHysteresis ? "open" : null;
        if (!next) {
            this.pending = null;
            return null;
        }
        if (this.pending?.next !== next) {
            this.pending = { next, time, last: time };
            return null;
        }
        this.pending.last = time;
        const confirmation = next === "closed" ? INTENT.pinchConfirmMs : INTENT.releaseConfirmMs;
        if (time - this.pending.time < confirmation) return null;
        const previous = this.state;
        this.state = next;
        this.pending = null;
        if (previous === "unarmed") return null;
        return next === "closed" ? "pinch" : "release";
    }
}

function measurements(points, world, handedness, aspect) {
    if (points.length !== 21 || points.some(point => !Number.isFinite(point.x) || !Number.isFinite(point.y))) return null;
    if(world?.length!==21 || world.some(p=>![p.x,p.y,p.z].every(Number.isFinite)))world=null;
    const palm = { x: 0, y: 0 };
    for (const index of PALM_LANDMARKS) {
        palm.x += points[index].x / PALM_LANDMARKS.length;
        palm.y += points[index].y / PALM_LANDMARKS.length;
    }
    const spread = (distance(points[0], points[9], aspect) + distance(points[5], points[17], aspect)) / 2;
    if (spread < 0.018) return null;
    const pose=fingerPose(world);
    const ratio=distance(points[4],points[8],aspect)/spread;
    // Keep the same geometric anchor as a pinch approaches. A classifier
    // change between pointing and a neutral pose must not move the cursor.
    const tip = {x:(points[4].x+points[8].x)/2, y:(points[4].y+points[8].y)/2};
    return {
        spread, palm, tip: pointerToScreen(tip, true), points, handedness, world,
        pose,ratio,
        palmSize: apparentPalmSize(points, world, aspect),
    };
}

function associationCost(sample, track, time, aspect) {
    const dt = Math.min(95, time - track.seen);
    const prediction = {
        x: track.palm.x + track.dx * dt,
        y: track.palm.y + track.dy * dt,
    };
    // A reversal after an occlusion can invalidate the last velocity estimate.
    const movement = Math.min(distance(sample.palm, prediction, aspect),
        distance(sample.palm, track.palm, aspect) + 0.035);
    // A fast sweep can outrun the predictor. Retain a confirmed pinch only
    // with matching handedness, then rebase on the next reliable sample.
    if (track.pinch.state === "closed" && sample.handedness && sample.handedness === track.handedness
        && movement > 0.25 && movement < 0.46 && sample.ratio < 0.38
        && Math.abs(Math.log(sample.spread / track.spread)) < 0.3) return 0.30;
    if (movement > 0.35) return Infinity;
    const differentHand = sample.handedness && track.handedness && sample.handedness !== track.handedness;
    const sizeCost = track.spread ? Math.min(0.09, Math.abs(Math.log(sample.spread / track.spread)) * 0.06) : 0;
    return movement + sizeCost + (differentHand ? 0.13 : 0);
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
        // An estimated skeleton is for the preview only. It must not move the
        // association predictor or count as confirmation of an opening.
        if (result.estimated) {
            for (const track of this.tracks) track.pinch.pending = null;
            return [];
        }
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
                    filter: new PoseFilter(), id: ++this.lastId, pinch: new Pinch(), seen: time,
                    tip: sample.tip, rawTip: sample.tip, tipDx:0, tipDy:0, palm: sample.palm,
                    dx: 0, dy: 0, handedness: sample.handedness,
                };
                this.tracks.push(track);
            }
            const discontinuity = distance(sample.palm, track.palm, aspect) > 0.29;
            const dt = clamp(time - track.seen, 1, 200);
            // A fingertip can briefly jump to another landmark while the palm stays put.
            const tipJump = distance(track.rawTip, sample.tip, aspect) > INPUT.cursorJumpDistance
                && distance(track.palm, sample.palm, aspect) < INPUT.cursorJumpDistance / 2;
            const confirmed = track.tipCandidate && dt < 135 && track.missingSince == null
                && distance(track.tipCandidate, sample.tip, aspect) < INPUT.cursorJumpDistance / 2;
            if (tipJump && !confirmed) track.tipCandidate = sample.tip;
            else {
                track.tip = filterCursor(track, sample.tip, dt, aspect,this.profile?.stability);
                track.tipCandidate = null;
            }
            track.dx = blend(track.dx, clamp((sample.palm.x - track.palm.x) / dt, -0.003, 0.003), 0.52);
            track.dy = blend(track.dy, clamp((sample.palm.y - track.palm.y) / dt, -0.003, 0.003), 0.52);
            track.palm = sample.palm;
            if (sample.palmSize !== null) {
                track.palmSize = smooth(track.palmSize ?? sample.palmSize, sample.palmSize, dt, 40);
            }
            track.spread = sample.spread;
            if (sample.handedness === track.sideCandidate) track.sideVotes++;
            else { track.sideVotes = 1; track.sideCandidate = sample.handedness; }
            if (sample.handedness && (!track.handedness || track.sideVotes >= 5)) track.handedness = sample.handedness;
            const returning = discontinuity || track.missingSince != null || time - track.seen > INTENT.sampleGapMs;
            if (returning) track.pinch.pending = null;
            track.missingSince = null;
            track.seen = time;
            const landmarks = track.filter.update(sample.points, dt, sample.spread, aspect, this.profile?.stability);
            const recovered = track.filter.recovered;
            const palmArea=Math.abs((sample.points[5].x-sample.points[17].x)*(sample.points[9].y-sample.points[0].y)
                -(sample.points[5].y-sample.points[17].y)*(sample.points[9].x-sample.points[0].x))*aspect;
            const foreshortened=palmArea/(sample.spread*sample.spread)<.15;
            const oriented = palmOrientation(sample.world);
            const pose = sample.pose;
            const palmWorld = sample.world;
            const close = this.profile?.pinch ?? INTENT.defaultPinch;
            let ratio = sample.ratio;
            let spatial = null;
            if (palmWorld && oriented) {
                const gap = (a,b) => Math.hypot(palmWorld[a].x-palmWorld[b].x,
                    palmWorld[a].y-palmWorld[b].y, palmWorld[a].z-palmWorld[b].z);
                const tips = gap(4,8);
                const span = (gap(0,9) + gap(5,17)) / 2;
                if (span > .015 && tips > .0001) {
                    spatial = tips/span;
                    if (track.pinch.state === "closed") ratio = Math.min(spatial, ratio);
                    // Touching tips in the image can tolerate moderate depth noise.
                    // Large disagreement can be two fingertips crossing in projection.
                    else if (!(ratio < close*.72 && spatial < close*1.65)) ratio = Math.max(spatial,ratio);
                }
            }
            const edgeOnGrip = foreshortened && track.pinch.state === "closed" &&
                spatial != null && spatial < close + INTENT.pinchHysteresis;
            const reliable = (!foreshortened || edgeOnGrip) && !track.tipCandidate && !discontinuity &&
                ![0, 4, 5, 8, 9, 17].some(i => recovered.has(i));
            let edge = null;
            if (reliable && !returning && !edgeOnGrip) edge = track.pinch.update(ratio,time,close);
            else track.pinch.pending = null;
            const closed = track.pinch.state === "closed";
            return { id: track.id, point: track.tip, edge, closed, pending:track.pinch.pending ? clamp((time-track.pinch.pending.time)/INTENT.pinchConfirmMs,0,1) : 0, landmarks, recovered, unseen:track.filter.unseen, reliable, pose:foreshortened || recovered.size ? "neutral" : pose, ratio,
                side: track.handedness === "Left" ? "right" : track.handedness === "Right" ? "left" : null,
                orientation: closed && reliable ? track.filter.rotation(oriented, dt) : null,
                palmSize: sample.palmSize === null || foreshortened ? null : track.palmSize };
        });
    }
}
