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
