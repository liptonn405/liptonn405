import RAPIER from "./vendor/rapier/rapier.mjs";
import { Quaternion, Vector3 } from "./vendor/three/build/three.module.min.js";

import { MotionHistory } from "./motion.mjs";

const STEP = 1 / 60;
export const LIMITS = { x: 4.65, y: 5.2, z: 2.8 };
export const ITEMS = [
    { type: "box", size: [1.12, 0.88, 1.03], color: 0x49c8a9, at: [-2.85, 0.45, 0.75] },
    { type: "sphere", size: [0.53], color: 0x9ea8df, at: [-1.12, 0.54, 1.35] },
    { type: "cylinder", size: [0.47, 1.08], color: 0xe7a46d, at: [0.61, 0.55, 1.42] },
    { type: "box", size: [1.18, 1.05, 0.88], color: 0x769ade, at: [2.67, 0.54, 0.8] },
    { type: "cylinder", size: [0.52, 0.65], color: 0x70b0aa, at: [-1.84, 0.34, -1.32] },
    { type: "sphere", size: [0.47], color: 0xd1d8cc, at: [0.12, 0.48, -1.48] },
    { type: "box", size: [1, 0.69, 0.86], color: 0x9bbb77, at: [2.04, 0.36, -1.35] },
];

function shape(item, scale) {
    const [a, b, c] = item.size.map(size => size * scale);
    if (item.type === "sphere") return new RAPIER.Ball(a);
    if (item.type === "cylinder") return new RAPIER.Cylinder(b / 2, a);
    return new RAPIER.Cuboid(a / 2, b / 2, c / 2);
}

function extent(item, scale, axis) {
    const [a, b, c] = item.size;
    if (item.type === "sphere") return a * scale;

    if (item.type === "cylinder") return (Math.abs(axis.y) * b / 2 + Math.hypot(axis.x, axis.z) * a) * scale;
    return (Math.abs(axis.x) * a + Math.abs(axis.y) * b + Math.abs(axis.z) * c) * scale / 2;
}

function snapshot(item) {
    item.previousPosition.copy(item.body.translation());
    item.previousRotation.copy(item.body.rotation());
}

const zero = { x: 0, y: 0, z: 0 };
const identity = { x: 0, y: 0, z: 0, w: 1 };

function enclosure(world) {
    const wall = (x, y, z, width, height, depth) => {
        world.createCollider(RAPIER.ColliderDesc.cuboid(width, height, depth)
            .setTranslation(x, y, z).setFriction(0.7).setRestitution(0.18));
    };
    const { x, y, z } = LIMITS;
    wall(0, -0.15, 0, x + 0.3, 0.15, z + 0.3);
    wall(0, y + 0.15, 0, x + 0.3, 0.15, z + 0.3);
    wall(-x - 0.15, y / 2, 0, 0.15, y, z + 0.3);
    wall(x + 0.15, y / 2, 0, 0.15, y, z + 0.3);
    wall(0, y / 2, -z - 0.15, x, y, 0.15);
    wall(0, y / 2, z + 0.15, x, y, 0.15);
}

let moduleReady;

export async function createPhysics() {
    moduleReady ??= RAPIER.init();
    await moduleReady;
    return new Physics();
}

class Physics {
    world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    accumulator = 0;
    held = null;
    target = null;
    axis = new Vector3();
    inverse = new Quaternion();
    motion = new MotionHistory();

    constructor() {
        this.world.timestep = STEP;
        enclosure(this.world);
        this.items = ITEMS.map(spec => {
            const [x, y, z] = spec.at;
            const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, y, z)
                .setCcdEnabled(true).setLinearDamping(0.26).setAngularDamping(0.62));
            const collider = this.world.createCollider(new RAPIER.ColliderDesc(shape(spec, 1))
                .setDensity(1.05).setFriction(0.62).setRestitution(0.27), body);
            return { ...spec, body, collider, scale: 1, previousPosition: new Vector3(x, y, z), previousRotation: new Quaternion() };
        });
        this.world.step();
    }

    pose(item) {
        if (this.anchored && this.held === item && this.target) {
            const { position, rotation, scale } = this.target;
            return {position: position.clone(), rotation: rotation.clone(), scale};
        }
        return { position: new Vector3().copy(item.body.translation()), rotation: new Quaternion().copy(item.body.rotation()), scale: item.scale };
    }

    grab(item, anchored = false) {
        if (this.held) return;
        this.anchored = anchored;
        this.held = item;
        this.target = this.pose(item);
        item.body.setLinvel(zero, true);
        item.body.setAngvel(zero, true);
        item.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
        this.motion.clear();
    }

    setTarget(pose) {
        const item = this.held;
        if (!item) return;
        // Bound the rotated collider, including its full footprint at the wall or floor.
        this.inverse.copy(pose.rotation).invert();
        for (const key of ["x", "y", "z"]) {
            this.axis.set(0, 0, 0)[key] = 1;
            this.axis.applyQuaternion(this.inverse);
            const radius = extent(item, pose.scale, this.axis);
            const min = key === "y" ? 0 : -LIMITS[key];
            pose.position[key] = Math.max(min + radius, Math.min(LIMITS[key] - radius, pose.position[key]));
        }
        this.target = pose;
        if (Math.abs(item.scale - pose.scale) > 0.0001) this.resize(item, pose.scale);
    }

    release(velocity = zero, angular = zero, park = false) {
        if (!this.held) return;
        const { body } = this.held;
        // A pointer may release between two simulation ticks.
        if (this.anchored) {
            body.setTranslation(this.target.position, true);
            body.setRotation(this.target.rotation, true);
            snapshot(this.held);
        }
        body.setBodyType(park ? RAPIER.RigidBodyType.Fixed : RAPIER.RigidBodyType.Dynamic, true);
        this.motion.clear();
        body.setLinvel(velocity, true);
        body.setAngvel(angular, true);
        this.held = null;
        this.target = null;
    }

    reset() {
        this.release();
        for (const item of this.items) {
            const [x, y, z] = item.at;
            item.body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
            item.body.setTranslation({ x, y, z }, true);
            item.body.setRotation(identity, true);
            item.body.setLinvel(zero, true);
            item.body.setAngvel(zero, true);
            if (item.scale !== 1) this.resize(item, 1);
            snapshot(item);
        }
        this.accumulator = 0;
        this.world.propagateModifiedBodyPositionsToColliders();
        // Refresh scene queries after teleporting the reset poses.
        this.world.step();
    }

    resize(item, scale) {
        item.collider.setShape(shape(item, scale));
        item.body.recomputeMassPropertiesFromColliders();
        item.scale = scale;
    }

    resetMotion() {
        this.motion.clear();
    }

    throwMotion(time) {
        return this.motion.estimate(time);
    }

    pauseHeld() {
        if (!this.held) return;
        this.resetMotion();
        this.setTarget(this.pose(this.held));
    }

    moveHeld() {
        const { body } = this.held;
        let { position, rotation } = this.target;
        // Direct scene grips already carry a sampled trajectory. Standalone pose
        // commands need a bounded sweep so that collision and throw samples exist.
        if (!this.anchored) {
            const previous = this.held.previousPosition;
            position = position.clone().sub(previous).clampLength(0, 9 * STEP).add(previous);
            rotation = this.held.previousRotation.clone().rotateTowards(rotation, 8 * STEP);
        }
        body.setNextKinematicTranslation(position);
        body.setNextKinematicRotation(rotation);
    }

    step(seconds, time = performance.now()) {
        this.accumulator = Math.min(this.accumulator + seconds, STEP * 4);
        while (this.accumulator >= STEP) {
            for (const item of this.items) snapshot(item);
            if (this.held) this.moveHeld();
            this.world.step();
            this.accumulator -= STEP;
            if (this.held) {
                this.motion.record(time - this.accumulator * 1000, this.held.body.translation(), this.held.body.rotation());
            }
        }
        return this.accumulator / STEP;
    }

    dispose() {
        this.world.free();
    }
}
