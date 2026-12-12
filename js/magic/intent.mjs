import { INTENT } from "./settings.mjs";

export class GestureIntent {
    reset() {
        this.palm = null;
        this.swipe = null;
        this.fist = null;
    }

    cooldown(time) {
        this.reset();
        this.until = time + INTENT.afterReleaseMs;
    }

    neutral(hand, time, canGoBack) {
        if (!hand?.reliable || hand.closed || hand.pose !== "palm" || time < (this.until ?? 0)) {
            this.palm = this.swipe = null;
            return null;
        }
        const sample = { id: hand.id, point: hand.point, time };
        if (canGoBack) {
            if (this.swipe?.id !== hand.id || time - this.swipe.time > 410) this.swipe = sample;
            const elapsed = time - this.swipe.time;
            if (
                elapsed > 75 &&
                Math.abs(hand.point.x - this.swipe.point.x) > 0.32 &&
                Math.abs(hand.point.y - this.swipe.point.y) < 0.13
            ) {
                this.cooldown(time);
                return "back";
            }
        } else this.swipe = null;
        if (
            this.palm?.id !== hand.id ||
            Math.hypot(hand.point.x - this.palm.point.x, hand.point.y - this.palm.point.y) > INTENT.palmTravel
        ) {
            this.palm = sample;
        }
        if (time - this.palm.time >= INTENT.openPalmMs) {
            this.cooldown(time);
            return "menu";
        }
        return null;
    }

    lock(owner, time) {
        if (!owner?.closed || owner.pose !== "fist" || !owner.reliable) {
            this.fist = null;
            return false;
        }
        if (this.fist?.id !== owner.id) this.fist = { id: owner.id, time };
        if (time - this.fist.time < 450) return false;
        this.cooldown(time);
        return true;
    }
}

// A missing measurement freezes the gesture. Resume from the new reference only
// when the same owners return, so a stale span or point cannot move the model.
export class InspectionGesture {
    reset() {
        this.drag = null;
        this.pair = null;
        this.lostAt = null;
    }

    update(hands, time, aspect, distance) {
        const measured = hands.filter(h => h.reliable !== false && !h.estimated);
        const closed = measured.filter(h => h.closed);
        const edge = closed.find(h => h.edge === "pinch");
        const span = (a, b) => Math.hypot((a.point.x - b.point.x) * aspect, a.point.y - b.point.y);
        const ids = this.pair?.ids ?? (this.drag ? [this.drag.id] : []);
        if (this.lostAt != null && time - this.lostAt > INTENT.lossMs) {
            this.reset();
            return null;
        }
        if (ids.some(id => !closed.some(hand => hand.id === id))) {
            const released = measured.some(h => ids.includes(h.id) && h.edge === "release");
            if (!released) {
                this.lostAt ??= time;
                return null;
            }
            if (this.pair) {
                const survivor = closed.find(h => ids.includes(h.id));
                this.reset();
                if (survivor) this.drag = {id: survivor.id, point: survivor.point, time, active: false};
                return null;
            }
            const tap = this.drag?.pointer && !this.drag.active && this.lostAt == null;
            const point = this.drag?.point;
            this.reset();
            return tap ? {type: "select", point} : null;
        }
        const recovered = this.lostAt != null;
        this.lostAt = null;
        if (this.pair) {
            const [a, b] = this.pair.ids.map(id => closed.find(h => h.id === id));
            const current = span(a, b);
            if (recovered) {
                if (current < 0.045) this.reset();
                else Object.assign(this.pair, {span: current, distance, last: 1});
                return null;
            }
            const ratio = current / this.pair.span;
            if (Math.abs(ratio - this.pair.last) < 0.018) return null;
            this.pair.last = ratio;
            return {type: "zoom", distance: this.pair.distance / Math.max(0.1, ratio)};
        }
        const owner = this.drag ? closed.find(h => h.id === this.drag.id) : edge;
        if (!owner) return null;
        if (recovered) {
            this.drag.point = owner.point;
            this.drag.time = time;
            return null;
        }
        const other = closed.find(h => h.id !== owner.id && h.edge === "pinch");
        if (other && span(owner, other) > 0.045) {
            this.pair = {ids: [owner.id, other.id], span: span(owner, other), distance, last: 1};
            this.drag = null;
            return null;
        }
        if (!this.drag) {
            this.drag = {id: owner.id, point: owner.point, time, active: false, pointer: owner.pointer};
            return owner.pointer ? null : {type: "select", point: owner.point};
        }
        const dx = owner.point.x - this.drag.point.x;
        const dy = owner.point.y - this.drag.point.y;
        const travel = Math.hypot(dx * aspect, dy);
        if (!this.drag.active && (travel < INTENT.orbitTravel ||
            (!owner.pointer && time - this.drag.time < INTENT.orbitDelayMs))) return null;
        if (!owner.pointer && travel < 0.003) return null;
        this.drag.point = owner.point;
        this.drag.active = true;
        return {type: "rotate", dx, dy};
    }
}
