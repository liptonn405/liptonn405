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
        this.physics.grab(item, true);
        this.grab = { item, owners: [hand.id], seen: new Map([[hand.id, time]]), markers: [], sides: new Map() };
        this.grab.gain=this.tuning?.rotation;
        this.grab.depthGain=this.tuning?.depth;
        this.bindOne(hand, time, this.scene.contact?.(hand.point, item), this.scene.renderedPose?.(item));
    }

    bindOne(hand, time, contact, pose = this.physics.pose(this.grab.item)) {
        const depth = this.scene.depth(contact ?? pose.position);
        const point = contact ?? this.scene.project(hand.point, depth);
        this.grab.local = point.clone().sub(pose.position).applyQuaternion(pose.rotation.clone().invert())
            .divideScalar(pose.scale);
        this.grab.lastPoint = hand.point;
        this.grab.bias = null;
        Object.assign(this.grab, {
            owners: [hand.id], depth, base: pose, offset: pose.position.clone().sub(point),
            angle: 0, target: pose, wristRotation: pose.rotation, wristReference: this.wristPose(hand)?.invert(),
        });
        this.grab.seen.set(hand.id, time);
        this.grab.sides.set(hand.id, hand.side);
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
        this.grab.sides.set(second.id, second.side);
        this.grab.bias = null;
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
        if (grab.bias) screen = {x: screen.x + grab.bias.x, y: screen.y + grab.bias.y};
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
        let offset = grab.offset;
        if (this.scene.localContact) {
            offset = hands.length === 1
                ? grab.local.clone().multiplyScalar(-scale).applyQuaternion(rotation)
                : offset.clone().applyQuaternion(grab.base.rotation.clone().invert())
                    .multiplyScalar(scale / grab.base.scale).applyQuaternion(rotation);
        }
        const target = {position: this.scene.bound(this.scene.project(screen, depth).add(offset)), rotation, scale};
        grab.target = target;
        this.physics.setTarget(target);
        if (hands.length === 1) {
            // At the floor or a wall the physical contact is the constrained cursor.
            const contact = target.position.clone().sub(offset);
            const projected = this.scene.screenPoint?.(contact) ?? screen;
            this.markers.find(m => m.id === hands[0].id).point = projected;
            grab.lastPoint = projected;
        }
    }

    resumeOne(hand, time) {
        const grab = this.grab;
        const pose = this.physics.pose(grab.item);
        const contact = grab.local.clone().multiplyScalar(pose.scale).applyQuaternion(pose.rotation).add(pose.position);
        const previous = this.scene.screenPoint?.(contact) ?? grab.lastPoint;
        this.bindOne(hand, time, contact);
        grab.bias = {x: previous.x - hand.point.x, y: previous.y - hand.point.y};
    }

    release(time, intentional = false) {
        if (!this.grab) return;
        const motion = intentional ? this.physics.throwMotion(time) : null;
        this.physics.release(motion?.velocity, motion?.angular, !intentional);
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
        this.markers = this.grab ? this.grab.markers.map(m => ({...m, paused: true})) : [];
        if (this.grab && this.state !== "tracking_lost") this.physics.pauseHeld();
        this.state = this.grab ? "tracking_lost" : "idle";
    }

    update(hands, time) {
        this.hint = "";
        this.hover = null;
        hands = hands.filter(h => h.reliable !== false && !h.estimated);
        const visible = new Map(hands.map(hand => [hand.id, hand]));
        this.markers = hands.map(hand => ({
            point: hand.point, id: hand.id, progress:hand.pending ?? 0, closed: hand.closed, holding: this.grab?.owners.includes(hand.id),
        }));
        if (this.grab) {
            const grab = this.grab;
            const original = grab.owners.length;
            // A late sample must not renew an expired grip. Pointer events, unlike
            // camera samples, can be arbitrarily far apart while stationary.
            const live = grab.owners.filter(id => visible.get(id)?.pointer || time - grab.seen.get(id) <= TRACKING_GRACE);
            const releases = live.filter(id => visible.get(id)?.edge === "release");
            const remaining = live.filter(id => !releases.includes(id));
            for (const id of remaining) {
                if (visible.get(id)?.closed) grab.seen.set(id, time);
            }
            if (!remaining.length) {
                this.release(time, releases.length === original);
                for (const marker of this.markers) marker.holding = false;
                if (releases.length !== original) this.state = "tracking_lost";
                return;
            }
            // Only accept an unambiguous nearby replacement for a missing owner.
            // A fresh pinch belongs to a separate interaction.
            if (original === 1 && !visible.has(remaining[0]) && hands.length === 1) {
                const candidate = hands[0], last = grab.markers[0].point;
                if (candidate.closed && !candidate.edge && candidate.side && candidate.side === grab.sides.get(remaining[0])
                    && Math.hypot(candidate.point.x - last.x, candidate.point.y - last.y) < 0.10) {
                    remaining[0] = candidate.id;
                    this.state = "tracking_lost";
                }
            }
            const owners = remaining.map(id => visible.get(id));
            if (owners.some(hand => !hand || !hand.closed)) {
                if (remaining.length !== original) grab.owners = remaining;
                this.pauseTracking();
                // Freeze the last safe target while keeping the grab during a brief occlusion.
                return;
            }
            if (this.state === "tracking_lost" && owners.length === 1 && !grab.distance) {
                this.resumeOne(owners[0], time);
            } else if (this.state === "tracking_lost" || remaining.length !== original) {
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
            grab.markers = this.markers.filter(m => m.holding);
            return;
        }

        for (const hand of hands) {
            if (!hand.closed || hand.edge === "pinch") {
                const candidate = this.scene.hit(hand.point);
                this.hover ??= candidate;
                if (candidate && hand.edge === "pinch") {
                    this.begin(candidate, hand, time);
                    this.state = "grab_one";
                    const marker = this.markers.find(m => m.id === hand.id);
                    marker.holding = true;
                    // The collider can settle slightly into the floor. Apply the
                    // same contact constraint to the very first rendered marker.
                    if (this.scene.screenPoint) {
                        const {target, offset} = this.grab;
                        marker.point = this.scene.screenPoint(target.position.clone().sub(offset));
                        this.grab.lastPoint = marker.point;
                    }
                    this.grab.markers = [marker];
                    return;
                }
            }
        }
        this.state = this.hover ? "hover" : "idle";
    }
}
