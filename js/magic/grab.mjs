import { Quaternion, Vector3 } from "./vendor/three/build/three.module.min.js";
import { TRACKING_GRACE } from "./gestures.mjs";
import { rotationVector } from "./motion.mjs";

import { clamp, depthOffset, smooth, twoHandScale } from "./depth.mjs";
import { INPUT } from "./settings.mjs";

const center = (a, b) => a.clone().add(b).multiplyScalar(0.5);

export class GrabController {
    wristAxis = new Vector3();

    constructor(scene, physics) {
        this.scene = scene;
        this.physics = physics;
        this.grab = null;
        this.state = "idle";
        this.hover = null;
        this.markers = [];
        this.hint = "";
    }

    begin(item, hand, time) {
        this.physics.grab(item);
        this.grab = { item, owners: [hand.id], seen: new Map([[hand.id, time]]) };
        this.grab.gain=this.tuning?.rotation;
        this.grab.depthGain=this.tuning?.depth;
        this.bindOne(hand, time);
    }

    bindOne(hand, time) {
        const pose = this.physics.pose(this.grab.item);
        const depth = this.scene.depth(pose.position);
        const point = this.scene.project(hand.point, depth);
        Object.assign(this.grab, {
            owners: [hand.id], depth, base: pose, offset: pose.position.clone().sub(point),
            angle: 0, target: pose, wristRotation: pose.rotation, wristReference: this.wristPose(hand)?.invert(),
        });
        this.grab.seen.set(hand.id, time);
        this.calibrateDepth([hand], time);
        delete this.grab.distance;
        this.physics.resetMotion();
        this.physics.setTarget(pose);
    }

    bindTwo(first, second, time) {
        const pose = this.physics.pose(this.grab.item);
        const depth = this.scene.depth(pose.position);
        const a = this.scene.project(first.point, depth);
        const b = this.scene.project(second.point, depth);
        const vector = b.clone().sub(a);
        const distance = vector.length();
        if (distance < 0.23) return false;
        const angle = this.scene.angle(vector);
        Object.assign(this.grab, {
            owners: [first.id, second.id], depth, base: pose, distance, lastAngle: angle,
            offset: pose.position.clone().sub(center(a, b)), angle: 0, target: pose,
        });
        this.grab.seen.set(second.id, time);
        this.calibrateDepth([first, second], time);
        this.physics.resetMotion();
        this.physics.setTarget(pose);
        return true;
    }

    calibrateDepth(hands, time) {
        this.grab.initialPalms = hands.map(hand => hand.palmSize ?? null);
        this.grab.depthShift = 0;
        this.grab.lastInput = time;
    }

    wristPose(hand) {
        return hand.orientation?.clone().premultiply(this.scene.camera.quaternion);
    }

    updateWrist(hand, dt) {
        const grab = this.grab;
        const current = grab.target.rotation;
        const wrist = this.wristPose(hand);
        if (!wrist) {
            grab.wristReference = null;
            return current;
        }
        if (!grab.wristReference) {
            grab.wristReference = wrist.invert();
            grab.wristRotation = current;
            return current;
        }
        const axis = rotationVector(wrist.clone().multiply(grab.wristReference), this.wristAxis);
        const angle = axis.length();
        const wanted = angle > 1e-6
            ? new Quaternion().setFromAxisAngle(axis.divideScalar(angle), angle * INPUT.wristRotationGain * (grab.gain ?? 1))
                .multiply(grab.wristRotation).normalize()
            : grab.wristRotation;
        // Move the reference before the shortest quaternion arc wraps at 180 degrees.
        if (angle >= INPUT.wristRebindAngle) {
            grab.wristReference = wrist.invert();
            grab.wristRotation = wanted;
        }
        if (wanted.angleTo(current) < INPUT.wristDeadZone) return current;
        return current.clone().slerp(wanted, 1 - Math.exp(-dt / INPUT.wristSmoothingMs));
    }

    updateTarget(hands, time) {
        const grab = this.grab;
        const dt = clamp(time - grab.lastInput, 0, 100);
        grab.lastInput = time;
        let shift = 0;
        let valid = 0;
        for (const [index, hand] of hands.entries()) {
            if (!(hand.palmSize > 0)) continue;
            grab.initialPalms[index] ??= hand.palmSize;
            shift += depthOffset(grab.initialPalms[index], hand.palmSize);
            valid++;
        }
        // Uncertain palm orientation holds depth; spreading the hands only changes scale.
        if (valid === hands.length) {
            const wanted = shift / valid * (grab.depthGain ?? 1);
            const tau = INPUT.depthSmoothingMs / (1 + Math.min(1, Math.abs(wanted - grab.depthShift)));
            grab.depthShift = smooth(grab.depthShift, wanted, dt, tau);
        }

        const depth = grab.depth + grab.depthShift;
        let screen = hands[0].point;
        let { rotation, scale } = grab.base;
        if (hands.length === 2) {
            const other = hands[1].point;
            screen = { x: (screen.x + other.x) / 2, y: (screen.y + other.y) / 2 };
            const first = this.scene.project(hands[0].point, grab.depth);
            const vector = this.scene.project(other, grab.depth).sub(first);
            const distance = vector.length();
            if (distance >= 0.18) {
                const angle = this.scene.angle(vector);
                const delta = angle - grab.lastAngle;
                grab.angle += Math.atan2(Math.sin(delta), Math.cos(delta));
                grab.lastAngle = angle;
            }
            const wanted = twoHandScale(grab.base.scale, grab.distance, distance);
            scale = smooth(grab.target.scale, wanted, dt, INPUT.scaleSmoothingMs);
            rotation = new Quaternion().setFromAxisAngle(this.scene.normal, grab.angle).multiply(grab.base.rotation);
        } else rotation = this.updateWrist(hands[0], dt);
        let offset=grab.offset;
        if(this.scene.localContact){
            offset=offset.clone().applyQuaternion(grab.base.rotation.clone().invert()).multiplyScalar(scale/grab.base.scale).applyQuaternion(rotation);
        }
        const target = { position: this.scene.bound(this.scene.project(screen, depth).add(offset)), rotation, scale };
        grab.target = target;
        this.physics.setTarget(target);
    }

    release(time, intentional = false) {
        if (!this.grab) return;
        const motion = intentional ? this.physics.throwMotion(time) : null;
        this.physics.release(motion?.velocity, motion?.angular);
        this.grab = null;
        this.state = intentional ? "release" : "idle";
    }

    cancel() {
        this.release(0);
        this.state = "idle";
        this.markers = [];
        this.hover = null;
        this.hint = "";
    }

    pauseTracking() {
        this.hover = null;
        this.markers = [];
        if (this.grab && this.state !== "tracking_lost") this.physics.pauseHeld();
        this.state = this.grab ? "tracking_lost" : "idle";
    }

    update(hands, time) {
        this.hint = "";
        this.hover = null;
        const visible = new Map(hands.map(hand => [hand.id, hand]));
        this.markers = hands.map(hand => ({
            point: hand.point, id: hand.id, progress:hand.pending ?? 0, closed: hand.closed, holding: this.grab?.owners.includes(hand.id),
        }));
        if (this.grab) {
            const grab = this.grab;
            const original = grab.owners.length;
            const releases = grab.owners.filter(id => visible.get(id)?.edge === "release");
            for (const id of grab.owners) {
                if (visible.has(id)) grab.seen.set(id, time);
            }
            const remaining = grab.owners.filter(id => !releases.includes(id) && time - grab.seen.get(id) <= TRACKING_GRACE);
            if (!remaining.length) {
                this.release(time, releases.length === original);
                if (releases.length !== original) this.state = "tracking_lost";
                return;
            }
            const owners = remaining.map(id => visible.get(id));
            if (owners.some(hand => !hand || !hand.closed)) {
                if (remaining.length !== original) grab.owners = remaining;
                if (this.state !== "tracking_lost") this.physics.pauseHeld();
                this.state = "tracking_lost";
                // Freeze the last safe target while keeping the grab during a brief occlusion.
                return;
            }
            if (this.state === "tracking_lost" || remaining.length !== original) {
                if (owners.length === 1 || !this.bindTwo(owners[0], owners[1], time)) this.bindOne(owners[0], time);
            } else if (owners.length === 1) {
                const second = hands.find(hand => hand.edge === "pinch" && hand.id !== owners[0].id);
                if (second && this.scene.near(second.point, grab.item)) this.bindTwo(owners[0], second, time);
                else if (second) this.hint = "Для двух рук наведи второй маркер на тот же предмет.";
            }
            const active = grab.owners.map(id => visible.get(id));
            this.updateTarget(active, time);
            this.state = active.length === 2 ? "grab_two" : "grab_one";
            for (const marker of this.markers) marker.holding = grab.owners.includes(marker.id);
            return;
        }

        for (const hand of hands) {
            if (!hand.closed || hand.edge === "pinch") {
                const candidate = this.scene.hit(hand.point);
                this.hover ??= candidate;
                if (candidate && hand.edge === "pinch") {
                    this.begin(candidate, hand, time);
                    this.state = "grab_one";
                    this.markers.find(marker => marker.id === hand.id).holding = true;
                    return;
                }
            }
        }
        this.state = this.hover ? "hover" : "idle";
    }
}
