import { Quaternion, Vector3 } from "./vendor/three/build/three.module.min.js";
import { MOTION } from "./settings.mjs";

export function rotationVector(quaternion, out) {
    const sign = quaternion.w < 0 ? -1 : 1;
    const length = Math.hypot(quaternion.x, quaternion.y, quaternion.z);
    const factor = length < 1e-7 ? 2 * sign : 2 * sign * Math.atan2(length, Math.abs(quaternion.w)) / length;
    return out.set(quaternion.x * factor, quaternion.y * factor, quaternion.z * factor);
}

export class MotionHistory {
    samples = Array.from({ length: 14 }, () => ({ time: 0, position: new Vector3(), angle: new Vector3() }));
    count = 0;
    next = 0;
    previousRotation = new Quaternion();
    delta = new Quaternion();
    angle = new Vector3();
    axis = new Vector3();

    clear() {
        this.count = 0;
        this.next = 0;
        this.angle.set(0, 0, 0);
    }

    record(time, position, rotation) {
        const previous = this.samples[(this.next + this.samples.length - 1) % this.samples.length];
        if (this.count && time <= previous.time) return;
        this.delta.copy(rotation);
        if (this.count) {
            this.delta.multiply(this.previousRotation.invert());
            this.angle.add(rotationVector(this.delta, this.axis));
        }
        this.previousRotation.copy(rotation);
        const sample = this.samples[this.next];
        sample.time = time;
        sample.position.copy(position);
        sample.angle.copy(this.angle);
        this.next = (this.next + 1) % this.samples.length;
        this.count = Math.min(this.samples.length, this.count + 1);
    }

    estimate(time) {
        const velocity = new Vector3(), angular = new Vector3();
        let weight = 0, mean = 0, squares = 0, used = 0, newest = Infinity;
        const posSum = new Vector3(), angleSum = new Vector3();
        for (let i = 1; i <= this.count; i++) {
            const sample = this.samples[(this.next + this.samples.length - i) % this.samples.length];
            const age = time - sample.time;
            if (age < -1) continue;
            if (age > MOTION.sampleWindowMs) break;
            const t = -age / 1000;
            const w = 1 - Math.max(0, age) / (MOTION.sampleWindowMs * 1.4);
            newest = Math.min(newest, age);
            used++;
            weight += w;
            mean += w * t;
            squares += w * t * t;
            posSum.addScaledVector(sample.position, w);
            angleSum.addScaledVector(sample.angle, w);
            velocity.addScaledVector(sample.position, w * t);
            angular.addScaledVector(sample.angle, w * t);
        }
        const spread = weight ? squares - mean * mean / weight : 0;
        if (used < 3 || newest > 67 || spread < 0.00055) return { velocity: velocity.set(0, 0, 0), angular: angular.set(0, 0, 0) };
        velocity.addScaledVector(posSum, -mean / weight).multiplyScalar(MOTION.throwGain / spread).clampLength(0, MOTION.maxThrowSpeed);
        angular.addScaledVector(angleSum, -mean / weight).divideScalar(spread).clampLength(0, MOTION.maxSpinSpeed);
        if (velocity.lengthSq() < 0.16) velocity.set(0, 0, 0);
        if (angular.lengthSq() < 0.25) angular.set(0, 0, 0);
        return { velocity, angular };
    }
}
