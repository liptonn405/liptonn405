import { INPUT } from "./settings.mjs";

export class Diagnostics {
    constructor(panel) {
        this.fields = Object.fromEntries([...panel.querySelectorAll("[data-metric]")]
            .map(field => [field.dataset.metric, field]));
        this.start = performance.now();
        this.hands = 0;
        this.clear();
    }

    clear() {
        this.frameSamples=[];this.inferenceSamples=[];
        this.frames = 0;
        this.cameraFrames = 0;
        this.cameraAvailable = false;
        this.tracked = 0;
        this.inferenceMs = 0;
        this.trackingLatencyMs = 0;
        this.physicsMs = 0;
        this.frameMs = 0;
    }

    write(field, value) {
        const element = this.fields[field];
        if (element.textContent !== value) element.textContent = value;
    }

    setDelegate(label) {
        this.write("delegate", label ?? "—");
        this.cameraFrames = 0;
        this.tracked = 0;
        this.inferenceMs = 0;
        this.trackingLatencyMs = 0;
        this.hands = 0;
        this.write("camera", "—");
        this.write("tracking", "—");
        this.write("inference", "—");
        this.write("latency", "—");
        this.write("hands", "0");
    }

    camera(frames) {
        this.cameraAvailable = true;
        this.cameraFrames += frames;
    }

    tracking(ms, hands, latency) {
        this.inferenceSamples.push(ms);
        this.tracked++;
        this.inferenceMs += ms;
        this.trackingLatencyMs += Math.max(0, latency);
        this.hands = hands;
    }

    frame(time, elapsed, physicsMs, active) {
        if (elapsed > 0) {
            this.frameSamples.push(elapsed);
            this.frames++;
            this.frameMs += elapsed;
            this.physicsMs += physicsMs;
        }
        const seconds = (time - this.start) / 1000;
        if (seconds < 1) return;
        const fps = count => (count / seconds).toFixed(1);
        const avg = (total, count) => count ? (total / count).toFixed(1) : "—";
        const percentile=samples=>samples.length ? samples.sort((a,b)=>a-b)[Math.ceil(samples.length*.95)-1].toFixed(1) : "—";
        this.write("frame95",percentile(this.frameSamples));this.write("inference95",percentile(this.inferenceSamples));
        this.write("render", fps(this.frames));
        this.write("camera", active && this.cameraAvailable ? fps(this.cameraFrames) : "—");
        this.write("tracking", active ? fps(this.tracked) : "—");
        this.write("inference", active ? avg(this.inferenceMs, this.tracked) : "—");
        this.write("latency", active ? avg(this.trackingLatencyMs, this.tracked) : "—");
        this.write("physics", avg(this.physicsMs, this.frames));
        this.write("frame", avg(this.frameMs, this.frames));
        this.write("hands", String(this.hands));
        this.start = time;
        this.clear();
    }

    resume(time) {
        this.start = time;
        this.clear();
    }
}

export class MarkerInterpolation {
    slots = new Map();
    visible = [];

    update(markers, time, camera = false) {
        const present = new Set(markers.map(marker => marker.id));
        if (!camera) {
            for (const id of this.slots.keys()) {
                if (!present.has(id)) {
                    this.slots.delete(id);
                    this.pending = true;
                }
            }
        }
        if (camera) {
            for (const [id, slot] of this.slots) {
                if (!present.has(id)) slot.expires = Math.min(slot.expires, time + INPUT.markerGraceMs);
            }
        }
        for (const marker of markers) {
            let slot = this.slots.get(marker.id);
            if (!slot && camera) slot = this.reuseSlot(marker, present, time);
            if (!slot) {
                slot = {
                    id: marker.id, colorId: marker.id, lastFrame: time,
                    point: { ...marker.point }, goal: marker.point, opacity: 1,
                };
                this.slots.set(marker.id, slot);
                this.pending = true;
            }
            // The controller has already filtered the camera point and resolved
            // constraints. Interpolating it again would detach it from the grip.
            slot.anchored = marker.anchored;
            if (slot.paused !== marker.paused) this.pending = true;
            slot.paused = marker.paused;
            if (slot.anchored || !camera || this.acceptGoal(slot, marker.point, time)) slot.goal = marker.point;
            slot.camera = camera;
            slot.expires = camera ? time + INPUT.markerStallMs : Infinity;
            if (slot.closed !== marker.closed || slot.holding !== marker.holding) this.pending = true;
            if(slot.progress!==marker.progress)this.pending=true;
            slot.progress=marker.progress;
            slot.closed = marker.closed;
            slot.holding = marker.holding;
        }
    }

    reuseSlot(marker, present, time) {
        let nearest;
        let distance = Infinity;
        for (const [id, slot] of this.slots) {
            if (present.has(id) || !slot.camera || time >= slot.expires) continue;
            const gap = Math.hypot(marker.point.x - slot.point.x, marker.point.y - slot.point.y);
            if (gap >= distance || gap>INPUT.markerJumpDistance) continue;
            nearest = slot;
            distance = gap;
        }
        if (!nearest) return;
        this.slots.delete(nearest.id);
        nearest.id = marker.id;
        nearest.candidate = null;
        nearest.recovering = true;
        this.slots.set(marker.id, nearest);
        this.pending = true;
        return nearest;
    }

    acceptGoal(slot, point, time) {
        const jump = Math.hypot(point.x - slot.goal.x, point.y - slot.goal.y);
        const previous = slot.candidate;
        const jumpLimit = slot.recovering ? INPUT.markerJumpDistance : INPUT.markerJumpDistance * 1.5;
        if (jump > jumpLimit && !(previous && time - previous.time < INPUT.markerGraceMs
            && Math.hypot(point.x - previous.point.x, point.y - previous.point.y) < INPUT.markerJumpDistance)) {
            slot.candidate = { point, time };
            return false;
        }
        slot.candidate = null;
        return true;
    }

    frame(time) {
        this.dirty = this.pending;
        this.pending = false;
        this.visible.length = 0;
        for (const [id, slot] of this.slots) {
            if (time >= slot.expires) {
                this.slots.delete(id);
                this.dirty = true;
                continue;
            }
            this.visible.push(slot);
            const { goal, point, camera, lastFrame } = slot;
            const dt = Math.min(34, Math.max(0, time - lastFrame));
            slot.lastFrame = Math.max(lastFrame, time);
            const dx = goal.x - point.x;
            const dy = goal.y - point.y;
            const distance = Math.hypot(dx, dy);
            if (distance < 0.02 && !slot.candidate) slot.recovering = false;
            const response = Math.min(1, distance / 0.07);
            const tau = INPUT.markerSmoothingMs + (INPUT.markerFastSmoothingMs - INPUT.markerSmoothingMs) * response;
            const speed = slot.recovering ? INPUT.markerRecoverySpeed : INPUT.markerMaxSpeed;
            const alpha = camera && !slot.anchored && distance >= 0.00025
                ? Math.min(1 - Math.exp(-dt / tau), speed * dt / (1000 * distance))
                : 1;
            const x = point.x + dx * alpha;
            const y = point.y + dy * alpha;
            const opacity = camera ? Math.min(1, (slot.expires - time) / INPUT.markerFadeMs) : 1;
            if (point.x !== x || point.y !== y || slot.opacity !== opacity) this.dirty = true;
            point.x = x;
            point.y = y;
            slot.opacity = opacity;
        }
        return this.visible;
    }
}
