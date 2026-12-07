import test from "node:test";
import assert from "node:assert/strict";
import { Quaternion, Vector3 } from "../js/magic/vendor/three/build/three.module.min.js";
import { HandIdentity, Pinch, palmOrientation, pointerToScreen, toNdc } from "../js/magic/gestures.mjs";
import { GrabController } from "../js/magic/grab.mjs";
import { apparentPalmSize, depthOffset, twoHandScale } from "../js/magic/depth.mjs";
import { MarkerInterpolation } from "../js/magic/diagnostics.mjs";
import { CameraTracking } from "../js/magic/tracking.mjs";
import { MotionHistory } from "../js/magic/motion.mjs";
import { createPhysics, LIMITS } from "../js/magic/physics.mjs";

test("mirrors only model points and uses the same normalized ray coordinates", () => {
    assert.deepEqual(pointerToScreen({ x: 0.125, y: 0.25 }, true), { x: 0.875, y: 0.25 });
    assert.deepEqual(pointerToScreen({ x: 0.125, y: 0.25 }), { x: 0.125, y: 0.25 });
    assert.deepEqual(toNdc({ x: 0.875, y: 0.25 }), { x: 0.75, y: 0.5 });
});

test("pinch requires an initial open palm, elapsed confirmation and hysteresis", () => {
    const pinch = new Pinch();
    assert.equal(pinch.update(0.1, 0), null);
    assert.equal(pinch.update(0.1, 90), null);
    pinch.update(0.5, 120);
    pinch.update(0.5, 185);
    assert.equal(pinch.state, "open");
    assert.equal(pinch.update(0.24, 200), null);
    assert.equal(pinch.update(0.28, 230), null);
    assert.equal(pinch.update(0.20, 260), null);
    assert.equal(pinch.update(0.2, 325), "pinch");
    assert.equal(pinch.update(0.35, 430), null);
    assert.equal(pinch.state, "closed");
    assert.equal(pinch.update(0.47, 450), null);
    assert.equal(pinch.update(0.47, 520), "release");
});

function landmarks(x, ratio) {
    const points = Array.from({ length: 21 }, () => ({ x, y: 0.5 }));
    points[0].y = 0.65;
    points[9].y = 0.45;
    points[5].x -= 0.1;
    points[17].x += 0.1;
    points[4].x -= ratio / 10;
    points[8].x += ratio / 10;
    return points;
}

test("hand identities survive reversed detection order and crossing positions", () => {
    const tracker = new HandIdentity();
    const update = (time, positions) => tracker.update({
        landmarks: positions.map(pair => landmarks(pair[1], 0.5)),
        handedness: positions.map(pair => [{ categoryName: pair[0], score: 0.95 }]),
    }, time, 1);
    const [left, right] = update(0, [["Left", 0.3], ["Right", 0.7]]);
    const reverse = update(40, [["Right", 0.59], ["Left", 0.41]]);
    const crossed = update(86, [["Right", 0.48], ["Left", 0.52]]);
    assert.deepEqual(reverse.map(hand => hand.id), [right.id, left.id]);
    assert.deepEqual(crossed.map(hand => hand.id), [right.id, left.id]);
    const delayed = update(345, [["Left", 0.52], ["Right", 0.48]]);
    assert.deepEqual(delayed.map(hand => hand.id), [left.id, right.id]);
    update(378, []);
    assert.notEqual(update(650, [["Left", 0.52]])[0].id, left.id);
});

test("camera pointer rejects stationary jitter and responds on the first moving sample", () => {
    const tracker = new HandIdentity();
    const measure = (time, x, y = 0) => {
        const points = landmarks(x, 0.5).map(point => ({ x: point.x, y: point.y + y }));
        return tracker.update({ landmarks: [points] }, time, 4 / 3)[0].point;
    };
    const start = measure(0, 0.5);
    for (let frame = 1; frame < 9; frame++) {
        const jitter = frame % 2 ? 0.0025 : -0.0025;
        assert.deepEqual(measure(frame * 33, 0.5 + jitter, -jitter), start);
    }
    const moved = measure(297, 0.38, -0.1);
    assert.ok(moved.x > 0.61 && moved.y < 0.41);
    const reversed = measure(330, 0.63, 0.1);
    assert.ok(reversed.x < 0.38 && reversed.y > 0.59);
});

test("camera markers survive dropped samples and mouse markers update immediately", () => {
    const cursor = new MarkerInterpolation();
    const mark = (id, x) => ({ id, point: { x, y: 0.5 } });
    cursor.update([mark(1, 0.5)], 0, true);
    cursor.frame(33);
    cursor.update([mark(1, 0.6)], 33, true);
    const first = cursor.frame(45)[0].point.x;
    const second = cursor.frame(61)[0].point.x;
    assert.ok(first > 0.5 && second > first && second < 0.6);
    cursor.update([], 65, true);
    const afterDrop = cursor.frame(100)[0].point.x;
    assert.ok(afterDrop > second && afterDrop < 0.6);
    assert.equal(cursor.frame(190)[0].opacity, 1);
    assert.ok(cursor.frame(320)[0].opacity < 1);
    assert.equal(cursor.frame(346).length, 0);
    assert.equal(cursor.dirty, true);

    cursor.update([mark("mouse", 0.4)], 400);
    cursor.update([mark("mouse", 0.8)], 401);
    assert.equal(cursor.frame(401)[0].point.x, 0.8);
    cursor.update([], 402);
    assert.equal(cursor.frame(402).length, 0);
});

test("camera marker does not flash or teleport when tracking changes its hand ID", () => {
    const cursor = new MarkerInterpolation();
    const mark = (id, x) => ({ id, point: { x, y: 0.5 } });
    cursor.update([mark(1, 0.2)], 0, true);
    cursor.frame(0);
    cursor.update([], 90, true);
    assert.equal(cursor.frame(170)[0].point.x, 0.2);
    cursor.update([mark(2, 0.8)], 180, true);
    assert.deepEqual(cursor.frame(185).map(marker => [marker.id, marker.colorId, marker.point.x]), [[2, 1, 0.2]]);
    cursor.update([mark(2, 0.81)], 210, true);
    const resumed = cursor.frame(217)[0].point.x;
    assert.ok(resumed > 0.2 && resumed < 0.29);
    const next = cursor.frame(233)[0].point.x;
    assert.ok(next > resumed && next - resumed <= 0.042);
});

test("camera marker does not fade during a brief stall without tracking results", () => {
    const cursor = new MarkerInterpolation();
    cursor.update([{ id: 1, point: { x: 0.5, y: 0.5 } }], 0, true);
    assert.equal(cursor.frame(350)[0].opacity, 1);
    assert.ok(cursor.frame(450)[0].opacity < 1);
    assert.equal(cursor.frame(481).length, 0);
});

test("a tracking worker takes the newest waiting frame as soon as its current result arrives", async (t) => {
    let callback;
    const video = {
        readyState: 2,
        requestVideoFrameCallback(next) { callback = next; return 1; },
    };
    const tracker = new CameraTracking(video, () => {}, () => {}, { camera() {}, tracking() {}, setDelegate() {} });
    const worker = { postMessage() {} };
    const restoreGlobals = [
        ["document", globalThis.document],
        ["Worker", globalThis.Worker],
    ];
    globalThis.document = { hidden: false };
    globalThis.Worker = class { constructor() { return worker; } };
    t.after(() => {
        for (const [key, value] of restoreGlobals) {
            if (value === undefined) delete globalThis[key];
            else globalThis[key] = value;
        }
    });

    const ready = tracker.startWorker(0, "CPU");
    worker.onmessage({ data: { type: "ready", delegate: "CPU" } });
    await ready;
    tracker.backend = "worker";
    tracker.lastTimestamp = -Infinity;
    tracker.lastResult = performance.now();
    const sent = [];
    tracker.transferFrame = frame => {
        tracker.busy = { frame };
        sent.push(frame);
    };
    tracker.schedule();
    for (const [number, time] of [[1, 32], [2, 64], [3, 96]]) {
        callback(time, { presentedFrames: number, captureTime: time - 5 });
    }
    assert.deepEqual(sent, [{ timestamp: 32, capturedAt: 27 }]);
    worker.onmessage({ data: { type: "result", epoch: 0, result: { landmarks: [] }, inferenceMs: 42 } });
    assert.deepEqual(sent, [{ timestamp: 32, capturedAt: 27 }, { timestamp: 96, capturedAt: 91 }]);
});

test("one spurious fingertip result cannot jump ahead of a stationary palm", () => {
    const tracker = new HandIdentity();
    const measure = (time, offset) => {
        const points = landmarks(0.5, 0.5);
        for (const index of [4, 8]) points[index].x += offset;
        return tracker.update({ landmarks: [points] }, time, 4 / 3)[0].point;
    };
    const start = measure(0, 0);
    assert.deepEqual(measure(33, 0.3), start);
    assert.deepEqual(measure(66, 0), start);
    measure(99, 0.15);
    assert.ok(measure(132, 0.15).x < 0.4);
});

test("normalized landmarks drive a pinch only after a stable open hand", () => {
    const tracker = new HandIdentity();
    const update = (time, ratio) => tracker.update({
        landmarks: [landmarks(0.3, ratio)], handedness: [[{ categoryName: "Left", score: 0.92 }]],
    }, time, 1)[0].edge;
    assert.equal(update(0, 0.12), null);
    assert.equal(update(100, 0.12), null);
    assert.equal(update(150, 0.6), null);
    assert.equal(update(236, 0.6), null);
    assert.equal(update(270, 0.12), null);
    assert.equal(update(310, 0.12), null);
    assert.equal(update(344, 0.12), "pinch");
    assert.equal(update(410, 0.66), null);
    assert.equal(update(480, 0.66), "release");
});

function fixture() {
    const scene = {
        camera: { quaternion: new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 0.4) },
        normal: new Vector3(0, 0, 1),
        project: (point, depth) => new Vector3(point.x * 10, point.y * 10, depth),
        angle: vector => Math.atan2(vector.y, vector.x),
        depth: position => position.z,
        bound: position => position,
        hit: point => point.x < 0.53 ? "object" : "another",
        near: point => point.x < 0.53,
    };
    const physical = {
        current: { position: new Vector3(3, 5, 0), rotation: new Quaternion(), scale: 1 },
        pose: () => physical.current,
        grab: item => { physical.active = item; },
        setTarget: pose => { physical.current = pose; },
        resetMotion: () => {},
        pauseHeld: () => {},
        throwMotion: () => ({ velocity: new Vector3(3, 1, -2), angular: new Vector3(0, 0, 1) }),
        release: (velocity, angular) => { physical.released = { velocity, angular }; },
    };
    return [new GrabController(scene, physical), physical];
}

const hand = (id, x, y, edge = null) => ({ id, point: { x, y }, closed: edge !== "release", edge });
const distance = (a, b) => a.distanceTo(b);

test("world palm orientation follows three axes and ignores position and hand size", () => {
    const points = Array.from({ length: 21 }, () => new Vector3());
    points[0].set(0, 0.05, 0);
    points[5].set(-0.035, -0.035, 0);
    points[9].set(0, -0.04, 0);
    points[17].set(0.035, -0.03, 0);
    const original = palmOrientation(points);
    for (const axis of [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)]) {
        const turn = new Quaternion().setFromAxisAngle(axis, 0.7);
        const moved = points.map(point => point.clone().multiplyScalar(1.3).applyQuaternion(turn).addScalar(0.2));
        moved[4].setScalar(-0.2);
        moved[8].setScalar(0.3);
        assert.ok(palmOrientation(moved).angleTo(turn.clone().multiply(original)) < 1e-6);
    }

    const tracker = new HandIdentity();
    const update = (time, ratio) => tracker.update({ landmarks: [landmarks(0.4, ratio)], worldLandmarks: [points] }, time, 1)[0];
    assert.equal(update(0, 0.6).orientation, null);
    update(70, 0.6);
    update(120, 0.12);
    assert.ok(update(195, 0.12).orientation.angleTo(original) < 1e-6);
    assert.equal(palmOrientation(points.map(() => new Vector3())), null);
});

test("one-hand wrist rotation and translation are independent and rebind without jumping", () => {
    const [control, physics] = fixture();
    const axis = new Vector3(0, 1, 0);
    const orientation = angle => new Quaternion().setFromAxisAngle(axis, angle);
    const at = (x, y, angle, edge) => ({
        ...hand(1, x, y, edge), orientation: angle == null ? null : orientation(angle),
    });
    const origin = physics.current;
    control.update([at(0.25, 0.5, 0.3, "pinch")], 0);
    control.update([at(0.25, 0.5, 0.32)], 33);
    assert.ok(physics.current.rotation.angleTo(origin.rotation) < 1e-6);

    for (let t = 66; t <= 330; t += 33) control.update([at(0.25, 0.5, 0.65)], t);
    assert.ok(distance(physics.current.position, origin.position) < 1e-10);
    const camera = control.scene.camera.quaternion;
    const wanted = camera.clone().multiply(orientation(0.35 * 2.2)).multiply(camera.clone().invert());
    assert.ok(physics.current.rotation.angleTo(wanted) < 0.06);
    assert.equal(physics.current.scale, 1);
    const turned = physics.current.rotation;

    control.update([at(0.37, 0.38, null)], 363);
    assert.ok(physics.current.position.x > origin.position.x);
    assert.ok(physics.current.position.y < origin.position.y);
    assert.ok(physics.current.rotation.angleTo(turned) < 1e-6);
    control.update([at(0.2, 0.56, -0.8)], 396);
    assert.ok(physics.current.position.x < origin.position.x);
    assert.ok(physics.current.position.y > origin.position.y);
    assert.ok(physics.current.rotation.angleTo(turned) < 1e-6);
    control.update([], 429);
    control.update([at(0.2, 0.56, 1.7)], 462);
    assert.ok(physics.current.rotation.angleTo(turned) < 1e-6);
    control.update([at(0.2, 0.56, 1.7, "release")], 495);
    assert.equal(control.state, "release");
    assert.deepEqual(physics.released.velocity.toArray(), [3, 1, -2]);
});

test("two-hand mode is intentional, transforms around the midpoint and rebinds without a jump", () => {
    const [control, physics] = fixture();
    control.update([hand(1, 0.25, 0.5, "pinch")], 0);
    const start = physics.current;
    control.update([hand(1, 0.25, 0.5), hand(2, 0.43, 0.5)], 55);
    assert.equal(control.state, "grab_one");
    control.update([hand(1, 0.25, 0.5), hand(2, 0.6, 0.5, "pinch")], 110);
    assert.equal(control.state, "grab_one");
    assert.match(control.hint, /тот же предмет/);
    control.update([hand(1, 0.25, 0.5), hand(2, 0.43, 0.5, "pinch")], 165);
    assert.equal(control.state, "grab_two");
    assert.ok(distance(start.position, physics.current.position) < 1e-10);
    for (let t = 201; t < 500; t += 33) {
        control.update([hand(1, 0.12, 0.4), hand(2, 0.48, 0.73)], t);
    }
    const transformed = physics.current;
    assert.ok(transformed.scale > 2 && transformed.scale <= 2.5);
    assert.ok(transformed.rotation.angleTo(start.rotation) > 0.2);
    for (let t = 520; t < 900; t += 33) {
        control.update([hand(1, 0.26, 0.52), hand(2, 0.33, 0.55)], t);
    }
    const contracted = physics.current;
    assert.ok(contracted.scale < 0.71);
    control.update([hand(1, 0.26, 0.52), hand(2, 0.33, 0.55, "release")], 920);
    assert.equal(control.state, "grab_one");
    assert.ok(distance(contracted.position, physics.current.position) < 1e-10);
    assert.equal(contracted.scale, physics.current.scale);
    assert.equal(physics.released, undefined);
});

test("occlusion freezes the target and releases without throwing after the grace period", () => {
    const [control, physics] = fixture();
    control.update([hand(1, 0.25, 0.45, "pinch")], 0);
    control.update([hand(1, 0.39, 0.45)], 50);
    const before = physics.current;
    control.update([], 90);
    assert.equal(control.state, "tracking_lost");
    assert.equal(physics.current, before);
    control.update([], 270);
    assert.equal(control.grab, null);
    assert.deepEqual(physics.released, { velocity: undefined, angular: undefined });
    control.update([hand(2, 0.25, 0.45)], 280);
    assert.equal(control.grab, null);
});

test("depth uses palm bones, corrects tilt, and ignores thumb/index distance", () => {
    const aspect = 4 / 3;
    const axis = new Vector3(1, 0, 0);
    const palm = landmarks(0.5, 0.48);
    const observe = (tilt, zoom) => {
        const world = palm.map(p => new Vector3((p.x - 0.5) * aspect, p.y - 0.55, 0).applyAxisAngle(axis, tilt));
        const points = world.map(p => ({ x: 0.5 + zoom * p.x / aspect, y: 0.5 + zoom * p.y }));
        points[4].x += 0.03;
        points[8].y -= 0.05;
        return apparentPalmSize(points, world, aspect);
    };
    const initial = observe(0, 1);
    assert.ok(Math.abs(observe(0.95, 1) - initial) < 1e-8);
    assert.equal(depthOffset(initial, initial * 1.02), 0);
    assert.ok(depthOffset(initial, observe(0.95, 1.22)) > 0.7);
    assert.ok(depthOffset(initial, observe(0.95, 0.75)) < -1);
    assert.equal(depthOffset(initial, initial * 10), 3.3);
    assert.equal(depthOffset(initial, initial / 10), -3.3);
    assert.equal(apparentPalmSize(palm, undefined, aspect), null);
});

test("lateral, vertical and depth motion combine without a grab or tracking-recovery jump", () => {
    const [control, physics] = fixture();
    const at = (x, y, palmSize, edge) => ({ ...hand(1, x, y, edge), palmSize });
    const origin = physics.current.position.clone();
    control.update([at(0.22, 0.4, 0.15, "pinch")], 0);
    assert.deepEqual(physics.current.position.toArray(), origin.toArray());
    for (let t = 34; t <= 340; t += 34) control.update([at(0.4, 0.3, 0.2)], t);
    const near = physics.current.position.clone();
    assert.ok(near.x > origin.x && near.y < origin.y && near.z > origin.z + 0.7);
    for (let t = 374; t <= 680; t += 34) control.update([at(0.18, 0.5, 0.11)], t);
    assert.ok(physics.current.position.x < origin.x && physics.current.position.y > origin.y && physics.current.position.z < -0.8);
    const before = physics.current.position.clone();
    control.update([], 715);
    control.update([at(0.33, 0.37, 0.19)], 773);
    assert.ok(distance(before, physics.current.position) < 1e-10);
    control.update([at(0.33, 0.37, 0.19, "release")], 810);
    assert.equal(control.state, "release");
    assert.deepEqual(physics.released.velocity.toArray(), [3, 1, -2]);
});

test("scale is relative to the starting size, in either direction and within bounds", () => {
    assert.equal(twoHandScale(1.3, 2, 2.03), 1.3);
    assert.equal(twoHandScale(1.3, 0, 0), 1.3);
    assert.ok(Math.abs(twoHandScale(1.3, 2, 3) - 1.95) < 1e-10);
    assert.equal(twoHandScale(1.3, 2, 1), 0.65);
    assert.equal(twoHandScale(1, 2, 20), 2.5);
    assert.equal(twoHandScale(1, 2, 0), 0.5);
});

test("actual pose history estimates throw and spin, caps impulses and drops stale samples", () => {
    const history = new MotionHistory();
    const axis = new Vector3(0, 0, 1);
    const expected = new Vector3(-3.2, 4, -2.4);
    for (let i = 0; i < 8; i++) {
        const seconds = i / 60;
        history.record(seconds * 1000, expected.clone().multiplyScalar(seconds), new Quaternion().setFromAxisAngle(axis, 9 * seconds));
    }
    const hit = history.estimate(120);
    assert.ok(distance(hit.velocity, expected) < 1e-8);
    assert.ok(Math.abs(hit.angular.z - 6) < 1e-8);
    assert.equal(history.estimate(400).velocity.length(), 0);
    history.clear();
    for (let i = 0; i < 8; i++) {
        history.record(i * 16, new Vector3(i, 0, i), new Quaternion());
    }
    assert.ok(Math.abs(history.estimate(120).velocity.length() - 10) < 1e-8);
    history.clear();
    for (let i = 0; i < 8; i++) history.record(i * 16, new Vector3(1, 0, 0), new Quaternion());
    assert.equal(history.estimate(120).velocity.length(), 0);
});

test("Rapier respects walls, updates collider size and restores its physical reset pose", async () => {
    const physics = await createPhysics();
    try {
        const item = physics.items[0];
        const initialMass = item.body.mass();
        const step = count => { for (let i = 0; i < count; i++) physics.step(1 / 60); };
        physics.grab(item);
        physics.setTarget({ position: new Vector3(-3.1, 2.4, 0.8), rotation: new Quaternion(), scale: 1 });
        step(80);
        assert.ok(item.body.translation().y > 2);
        physics.setTarget({ position: new Vector3(-8, 2.4, 0.8), rotation: new Quaternion(), scale: 1 });
        step(80);
        assert.ok(item.body.translation().x >= -LIMITS.x + 0.49);
        physics.setTarget({ position: new Vector3(-2, 2.5, 0.8), rotation: new Quaternion(), scale: 1 });
        step(80);
        physics.setTarget({ position: new Vector3(-2, 2.5, 0.8), rotation: new Quaternion(), scale: 1.65 });
        step(80);
        assert.ok(item.scale > 1.6);
        assert.ok(item.collider.shape.halfExtents.x > 0.88);
        assert.ok(item.body.mass() > initialMass * 3);
        physics.release(new Vector3(7, 0, 0));
        step(200);
        assert.ok(item.body.translation().y > 0.3);
        assert.ok(item.body.translation().x < LIMITS.x);
        physics.reset();
        assert.equal(physics.held, null);
        assert.equal(item.scale, 1);
        assert.ok(Math.abs(item.body.mass() - initialMass) < 0.01);
        assert.ok(distance(physics.pose(item).position, new Vector3(...item.at)) < 0.05);
    } finally {
        physics.dispose();
    }
});

test("a grabbed dynamic body pushes its neighbor, shrinks at contact and throws in world space", async () => {
    const physics = await createPhysics();
    let time = 0;
    const step = count => { for (let i = 0; i < count; i++) physics.step(1 / 60, time += 1000 / 60); };
    try {
        const item = physics.items[0];
        const neighbor = physics.items[3];
        item.body.setTranslation({ x: -1.7, y: 0.45, z: 0 }, true);
        neighbor.body.setTranslation({ x: -0.22, y: 0.53, z: 0 }, true);
        step(8);
        const start = neighbor.body.translation().x;
        physics.grab(item);
        physics.setTarget({ position: new Vector3(0.3, 0.45, 0), rotation: new Quaternion(), scale: 1 });
        step(42);
        assert.ok(neighbor.body.translation().x > start + 0.4);
        const pose = physics.pose(item);
        physics.setTarget({ ...pose, scale: 0.66 });
        step(45);
        assert.ok(item.scale < 0.68 && item.collider.shape.halfExtents.x < 0.4);

        const throwStart = physics.pose(item);
        physics.setTarget({ ...throwStart, position: throwStart.position.clone().add(new Vector3(-1.5, 2.3, -1.4)),
            rotation: new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 1.4) });
        step(9);
        const motion = physics.throwMotion(time);
        assert.ok(motion.velocity.x < -0.5 && motion.velocity.y > 0.5 && motion.velocity.z < -0.5);
        assert.ok(motion.angular.y > 0.5);
        const releasedAt = physics.pose(item).position;
        physics.release(motion.velocity, motion.angular);
        step(6);
        const after = physics.pose(item).position;
        assert.ok(after.x < releasedAt.x && after.y > releasedAt.y && after.z < releasedAt.z);
        step(180);
        const settled = physics.pose(item).position;
        assert.ok(settled.y > 0.2 && settled.y < 0.8);
        assert.ok(Math.abs(settled.x) < LIMITS.x && Math.abs(settled.z) < LIMITS.z);
    } finally {
        physics.dispose();
    }
});


test("release carries all five directions, and a falling body rebounds from the floor", async () => {
    const physics = await createPhysics();
    const item = physics.items[0];
    let time = 0;
    const step = () => physics.step(1 / 60, time += 1000 / 60);
    try {
        for (const [x, y, z] of [[-1.6, 0, 0], [1.6, 0, 0], [0, 0, 1.5], [0, 0, -1.5], [0, 1.45, 0]]) {
            physics.reset();
            item.body.setTranslation({ x: -0.5, y: 2, z: 0 }, true);
            step();
            const pose = physics.pose(item);
            const direction = new Vector3(x, y, z);
            physics.grab(item);
            physics.setTarget({ ...pose, position: pose.position.clone().add(direction) });
            for (let i = 0; i < 13; i++) step();
            const motion = physics.throwMotion(time);
            assert.ok(motion.velocity.dot(direction) > 2);
            const released = physics.pose(item).position;
            physics.release(motion.velocity, motion.angular);
            for (let i = 0; i < 5; i++) step();
            assert.ok(physics.pose(item).position.sub(released).dot(direction) > 0.08);
        }
        physics.reset();
        item.body.setTranslation({ x: 0, y: 3.2, z: 0 }, true);
        let rebound = false;
        let previous = 0;
        for (let i = 0; i < 112; i++) {
            step();
            const velocity = item.body.linvel().y;
            if (previous < -2 && velocity > 0.25) rebound = true;
            previous = velocity;
        }
        assert.ok(rebound);
    } finally {
        physics.dispose();
    }
});
