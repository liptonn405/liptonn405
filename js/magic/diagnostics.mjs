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
        this.frames = 0;
        this.cameraFrames = 0;
        this.cameraAvailable = false;
        this.tracked = 0;
        this.inferenceMs = 0;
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
        this.hands = 0;
        this.write("camera", "—");
        this.write("tracking", "—");
        this.write("inference", "—");
        this.write("hands", "0");
    }

    camera(frames) {
        this.cameraAvailable = true;
        this.cameraFrames += frames;
    }

    tracking(ms, hands) {
        this.tracked++;
        this.inferenceMs += ms;
        this.hands = hands;
    }

    frame(time, elapsed, physicsMs, active) {
        if (elapsed > 0) {
            this.frames++;
            this.frameMs += elapsed;
            this.physicsMs += physicsMs;
        }
        const seconds = (time - this.start) / 1000;
        if (seconds < 1) return;
        const fps = count => (count / seconds).toFixed(1);
        const avg = (total, count) => count ? (total / count).toFixed(1) : "—";
        this.write("render", fps(this.frames));
        this.write("camera", active && this.cameraAvailable ? fps(this.cameraFrames) : "—");
        this.write("tracking", active ? fps(this.tracked) : "—");
        this.write("inference", active ? avg(this.inferenceMs, this.tracked) : "—");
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
        if (!camera || markers.some(marker => !this.slots.has(marker.id))) {
            for (const id of this.slots.keys()) {
                if (!markers.some(marker => marker.id === id)) {
                    this.slots.delete(id);
                    this.pending = true;
                }
            }
        }
        for (const marker of markers) {
            let slot = this.slots.get(marker.id);
            if (!slot) {
                slot = { id: marker.id, lastFrame: time, point: { ...marker.point } };
                this.slots.set(marker.id, slot);
                this.pending = true;
            }
            slot.goal = marker.point;
            slot.camera = camera;
            slot.expires = camera ? time + INPUT.markerGraceMs : Infinity;
            if (slot.closed !== marker.closed || slot.holding !== marker.holding) this.pending = true;
            slot.closed = marker.closed;
            slot.holding = marker.holding;
        }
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
            const dt = Math.min(60, Math.max(0, time - lastFrame));
            slot.lastFrame = Math.max(lastFrame, time);
            const dx = goal.x - point.x;
            const dy = goal.y - point.y;
            const settle = Math.abs(dx) + Math.abs(dy) < 0.00025;
            const alpha = camera && !settle ? 1 - Math.exp(-dt / INPUT.markerSmoothingMs) : 1;
            const x = point.x + dx * alpha;
            const y = point.y + dy * alpha;
            if (point.x !== x || point.y !== y) this.dirty = true;
            point.x = x;
            point.y = y;
        }
        return this.visible;
    }
}
