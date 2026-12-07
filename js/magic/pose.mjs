// The detector supplies joint positions, not individual landmark confidences.
import { clamp } from "./depth.mjs";
import { INPUT, INTENT } from "./settings.mjs";

const length = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, (a.z ?? 0) - (b.z ?? 0));
const parents = [0, 0, 1, 2, 3, 0, 5, 6, 7, 0, 9, 10, 11, 0, 13, 14, 15, 0, 17, 18, 19];

export function fingerPose(points) {
    if (!points?.length) return "neutral";
    let straight = 0,
        folded = 0;
    let indexExtended = false;
    for (const base of [5, 9, 13, 17]) {
        const a = points[base],
            b = points[base + 1],
            c = points[base + 3];
        const ab = length(a, b),
            bc = length(b, c),
            ac = length(a, c);
        if (ab * bc < 1e-8) continue;
        const cosine = (ab * ab + bc * bc - ac * ac) / (2 * ab * bc);
        if (cosine < -0.65 && length(c, points[0]) > length(b, points[0])) {
            straight++;
            if (base === 5) indexExtended = true;
        }
        if (cosine > -0.12 && length(c, points[0]) < length(b, points[0]) * 1.15) folded++;
    }
    return straight === 4 ? "palm" : indexExtended && folded >= 2 ? "point" : folded >= 3 ? "fist" : "neutral";
}

export class PoseFilter {
    update(points, dt, palmSize, aspect, stability = 1) {
        this.recovered = new Set();
        this.unseen = new Set();
        this.missingMs ??= new Float32Array(21);
        if (!this.last) {
            this.last = points.map((p) => ({ ...p }));
            return this.last;
        }
        const previous = this.last;
        const wristDX = points[0].x - previous[0].x,
            wristDY = points[0].y - previous[0].y;
        this.last = points.map((p, i) => {
            const old = previous[i],
                parent = parents[i];
            const displacement = Math.hypot((p.x - old.x - wristDX) * aspect, p.y - old.y - wristDY);
            const bone = Math.hypot((p.x - points[parent].x) * aspect, p.y - points[parent].y);
            if (i && bone > palmSize * 2.2 && displacement > palmSize * (0.7 + dt / 100)) {
                this.recovered.add(i);
                this.missingMs[i] += dt;
                if (this.missingMs[i] > INTENT.poseHoldMs) this.unseen.add(i);
                return { ...old, x: old.x + wristDX, y: old.y + wristDY };
            }
            this.missingMs[i] = 0;
            const speed = displacement / Math.max(dt, 1);
            const tau = clamp((32 * stability) / (1 + 1300 * speed), 5, 52);
            const alpha = 1 - Math.exp(-dt / tau);
            return { x: old.x + (p.x - old.x) * alpha, y: old.y + (p.y - old.y) * alpha, z: p.z };
        });
        return this.last;
    }

    rotation(measured, dt) {
        if (!measured) {
            this.rotationGap = true;
            return null;
        }
        if (!this.orientation) this.orientation = measured.clone();
        const angle = this.orientation.angleTo(measured);
        if (angle > Math.max(0.65, dt * INPUT.maxWristRadiansPerMs)) {
            // A consistent new basis may be real after an occlusion. Rebase the grab first.
            if (!this.candidate || this.candidate.angleTo(measured) > 0.3) {
                this.candidate = measured.clone();
                return null;
            }
            this.orientation.copy(measured);
            this.rotationGap = true;
        }
        this.candidate = null;
        this.orientation.slerp(measured, 1 - Math.exp(-dt / 18));
        if (this.rotationGap) {
            this.rotationGap = false;
            return null;
        }
        return this.orientation.clone();
    }
}
