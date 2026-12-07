import { clamp } from "./depth.mjs";

const defaults = {
    sensitivity: 1,
    stability: 1,
    hand: "auto",
    adapt: true,
    smart: true,
    skeleton: true,
    effects: true,
    pinch: 0.26,
    centerX: 0.5,
    centerY: 0.5,
    reach: 1,
    referenceSize: 0,
    left: 0,
    right: 0,
    noise: 1,
    trained: false,
};
export class InputProfile {
    constructor(user, storage) {
        this.key = "magic.input.v1." + user;
        this.storage = storage;
        this.value = { ...defaults };
        try {
            const saved = JSON.parse(storage.getItem(this.key));
            for (const [k, v] of Object.entries(defaults)) {
                if (typeof saved?.[k] === typeof v && (typeof v !== "number" || Number.isFinite(saved[k])))
                    this.value[k] = saved[k];
            }
        } catch {
            /* Storage can be disabled. */
        }
    }
    save() {
        try {
            this.storage.setItem(this.key, JSON.stringify(this.value));
        } catch {}
    }
    reset() {
        Object.assign(this.value, defaults);
        this.samples = null;
        try {
            this.storage.removeItem(this.key);
        } catch {}
    }
    get leading() {
        const p = this.value;
        return p.hand === "auto" ? (p.left === p.right ? null : p.left > p.right ? "left" : "right") : p.hand;
    }
    observe(hand, time) {
        const previous = this.idle;
        this.idle = { id: hand.id, point: hand.point, time };
        if (!this.value.adapt || hand.closed || !previous || previous.id !== hand.id) return;
        const dt = time - previous.time,
            motion = Math.hypot(hand.point.x - previous.point.x, hand.point.y - previous.point.y);
        if (dt < 10 || dt > 110 || motion > 0.008 || this.samples) return;
        const alpha = 1 - Math.exp(-dt / 18000);
        const estimate = clamp(0.85 + motion * 95, 0.85, 1.45);
        this.value.noise += (estimate - this.value.noise) * alpha;
    }
    tuning() {
        const p = this.value,
            noise = p.adapt ? p.noise : 1;
        return {
            stability: p.stability * noise,
            pinch: p.adapt ? p.pinch : 0.26,
            rotation: clamp(p.sensitivity / Math.sqrt(noise), 0.8, 1.4),
            depth: p.adapt && p.referenceSize ? clamp(0.17 / p.referenceSize, 0.75, 1.32) : 1,
        };
    }
    confirm(hand) {
        if (!this.value.adapt || !hand.side || !hand.reliable) return;
        this.value[hand.side]++;
        this.value.pinch = clamp(this.value.pinch * 0.99 + clamp(hand.ratio + 0.07, 0.19, 0.31) * 0.01, 0.19, 0.31);
        this.save();
    }
    map(point) {
        const p = this.value,
            gain = p.sensitivity * (p.adapt ? p.reach : 1);
        return {
            x: clamp(0.5 + (point.x - (p.adapt ? p.centerX : 0.5)) * gain, 0, 1),
            y: clamp(0.5 + (point.y - (p.adapt ? p.centerY : 0.5)) * gain, 0, 1),
        };
    }
    start() {
        this.samples = [];
        this.calibrationId = null;
    }
    sample(hand) {
        if (!this.samples || !hand?.reliable || !hand.palmSize) return;
        this.calibrationId ??= hand.id;
        if (hand.id === this.calibrationId && this.samples.length < 900)
            this.samples.push([hand.point.x, hand.point.y, hand.palmSize, hand.ratio]);
    }
    finish() {
        const samples = this.samples;
        this.samples = null;
        if (!samples || samples.length < 15) return false;
        const quantile = (col, p) =>
            samples.map((row) => row[col]).sort((a, b) => a - b)[Math.floor((samples.length - 1) * p)];
        const width = quantile(0, 0.95) - quantile(0, 0.05);
        Object.assign(this.value, {
            centerX: clamp((quantile(0, 0.05) + quantile(0, 0.95)) / 2, 0.35, 0.65),
            centerY: clamp((quantile(1, 0.05) + quantile(1, 0.95)) / 2, 0.35, 0.65),
            reach: clamp(0.8 / Math.max(0.4, width), 1, 1.65),
            referenceSize: quantile(2, 0.5),
            pinch: clamp(quantile(3, 0.1) + 0.07, 0.2, 0.3),
        });
        this.save();
        return true;
    }
}
