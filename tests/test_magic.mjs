import test from "node:test";
import assert from "node:assert/strict";
import { Quaternion, Vector3 } from "../js/magic/vendor/three/build/three.module.min.js";
import { HandIdentity, Pinch, palmOrientation, pointerToScreen, toNdc } from "../js/magic/gestures.mjs";
import { InspectionGesture } from "../js/magic/intent.mjs";
import { Inspection } from "../js/magic/inspection.mjs";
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
    assert.notEqual(update(850, [["Left", 0.52]])[0].id, left.id);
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
    cursor.update([mark(2, 0.29)], 180, true);
    assert.deepEqual(cursor.frame(185).map(marker => [marker.id, marker.colorId]), [[2, 1]]);
    assert.ok(cursor.visible[0].point.x<.24);
    cursor.update([mark(2, 0.30)], 210, true);
    const resumed = cursor.frame(217)[0].point.x;
    assert.ok(resumed > 0.2 && resumed < 0.30);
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
    tracker.enabled = true;
    tracker.lastPublished = -Infinity;
    const sent = [];
    tracker.transferFrame = frame => {
        tracker.busy = { frame, epoch:tracker.epoch, started:performance.now() };
        sent.push(frame);
    };
    const origin = performance.now();
    tracker.schedule();
    for (const [number, delay] of [[1, 32], [2, 64], [3, 96]]) {
        const time = origin + delay;
        callback(time + 5, { presentedFrames:number, presentationTime:time, captureTime:time - 5 });
    }
    assert.deepEqual(sent, [{ timestamp: origin+32, capturedAt: origin+27 }]);
    worker.onmessage({ data: { type: "result", epoch: 0, timestamp:origin+32, result: { landmarks: [] }, inferenceMs: 42 } });
    assert.deepEqual(sent, [{ timestamp: origin+32, capturedAt: origin+27 }, { timestamp: origin+96, capturedAt: origin+91 }]);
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
    assert.equal(update(310, 0.12), "pinch");
    assert.equal(update(344, 0.12), null);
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
    control.update([], 490);
    assert.equal(control.grab, null);
    assert.deepEqual(physics.released, { velocity: undefined, angular: undefined });
    control.update([hand(2, 0.25, 0.45)], 500);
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

test("remote new detections keep their own cursor after a disappearance", () => {
    const interpolation = new MarkerInterpolation();
    interpolation.update([{ id: 1, point: { x: 0.14, y: 0.4 } }], 10, true);
    interpolation.update([], 90, true);
    interpolation.update([{ id: 2, point: { x: 0.84, y: 0.51 } }], 140, true);
    const second = interpolation.frame(145).find((marker) => marker.id === 2);
    assert.equal(second.colorId, 2);
    assert.equal(second.point.x, 0.84);
});

test("hand orientation follows a continuous half-turn and rejects an isolated flipped basis", async () => {
    const { PoseFilter } = await import("../js/magic/pose.mjs");
    const filter = new PoseFilter(),
        axis = new Vector3(0, 1, 0);
    for (let i = 0; i <= 30; i++) {
        const expected = new Quaternion().setFromAxisAngle(axis, (i * Math.PI) / 30);
        const actual = filter.rotation(expected, 33);
        assert.ok(actual.angleTo(expected) < 0.05);
    }
    assert.equal(filter.rotation(new Quaternion(), 33), null);
    const restored = filter.rotation(new Quaternion().setFromAxisAngle(axis, Math.PI), 33);
    assert.ok(restored.angleTo(new Quaternion().setFromAxisAngle(axis, Math.PI)) < 0.05);
});

test("edge-on projection cannot start a pinch and missing measurements cancel pending edges", () => {
    const tracker = new HandIdentity();
    const update = (time, ratio, edgeOn = false) => {
        const points = landmarks(0.5, ratio);
        if (edgeOn) points.forEach((p) => (p.x = 0.5 + (p.x - 0.5) * 0.02));
        return tracker.update({ landmarks: [points] }, time, 1)[0];
    };
    update(0, 0.7);
    update(70, 0.7);
    update(105, 0.1, true);
    assert.equal(update(185, 0.1, true).edge, null);
    tracker.update({ landmarks: [] }, 210, 1);
    assert.equal(update(260, 0.1).edge, null);
    assert.equal(update(277, 0.1).edge, null);
    assert.equal(update(349, 0.1).edge, "pinch");
});

test("profile calibration stores only bounded settings and isolates accounts", async () => {
    const { InputProfile } = await import("../js/magic/profile.mjs");
    const storage = new Map();
    const db = {
        getItem: (k) => storage.get(k),
        setItem: (k, v) => storage.set(k, v),
        removeItem: (k) => storage.delete(k),
    };
    const a = new InputProfile("alpha", db),
        b = new InputProfile("beta", db);
    a.start();
    for (let i = 0; i < 60; i++)
        a.sample({
            id: 1,
            reliable: true,
            palmSize: 0.19,
            ratio: i % 3 === 0 ? 0.14 : 0.5,
            point: { x: 0.4 + i / 200, y: 0.6 },
        });
    assert.ok(a.finish());
    assert.ok(a.value.reach <= 1.65 && a.value.reach > 1);
    assert.ok(!JSON.stringify([...storage]).includes('"samples"'));
    assert.equal(b.value.reach, 1);
    a.confirm({ side: "left", reliable: true, ratio: 0.18 });
    assert.equal(new InputProfile("alpha", db).leading, "left");
    a.reset();
    assert.equal(new InputProfile("alpha", db).leading, null);
    assert.deepEqual(a.map({ x: 0.5, y: 0.5 }), { x: 0.5, y: 0.5 });
});

test("virtual sockets require compatible orientation, size and distance", async () => {
    const { fitsSocket } = await import("../js/magic/workbench.mjs");
    assert.ok(fitsSocket(0.04, 0.08, 1.02));
    for (const args of [
        [1, 0, 1],
        [0, 0.8, 1],
        [0, 0, 0.7],
    ])
        assert.ok(!fitsSocket(...args));
});

test("invalid or occluded joint is held relative to the wrist without moving neighboring joints", async () => {
    const { PoseFilter } = await import("../js/magic/pose.mjs");
    const filter = new PoseFilter(),
        a = landmarks(0.44, 0.55);
    filter.update(a, 33, 0.2, 1.33);
    const b = a.map((p) => ({ ...p, x: p.x + 0.005 }));
    b[8].y = -0.45;
    const pose = filter.update(b, 33, 0.2, 1.33);
    assert.ok(filter.recovered.has(8));
    assert.equal(pose[8].y, a[8].y);
    assert.ok(!filter.recovered.has(7));
});

test("engineering tools share one model, preserve nested transforms and restore inspection", async (t) => {
    const T = await import("../js/magic/vendor/three/build/three.module.min.js");
    const { Workbench } = await import("../js/magic/workbench.mjs");
    const prev = globalThis.document;
    globalThis.document = { createElement: () => ({ getContext: () => ({ fillText() {} }) }) };
    t.after(() => {
        if (prev) globalThis.document = prev;
        else delete globalThis.document;
    });
    const scene = {
        world: new T.Scene(),
        camera: new T.PerspectiveCamera(),
        focus: new T.Vector3(),
        fitBounds() {},
    };
    const b = new Workbench(scene, () => {});
    b.setTool("explode", false);
    b.advanceLayout(1);
    assert.ok(b.lid.node.position.distanceTo(b.lid.home) > 0.5);
    assert.equal(b.lid.node.parent, b.cpu.node);
    b.setTool("move");
    b.selected = b.cpu;
    const before = b.pose(b.cpu);
    b.setTool("inspect", false);
    assert.ok(b.pose(b.cpu).position.y > before.position.y);
    assert.equal(b.fan.body.visible, false);
    b.grab(b.cpu);
    const target = b.pose(b.cpu);
    target.position.x += 0.6;
    b.setTarget(target);
    b.release();
    b.setTool("xray");
    assert.ok(b.pose(b.cpu).position.distanceTo(before.position) < 1e-8);
    assert.ok(b.fan.body.visible);
    b.tick(20);
    assert.ok(b.lid.body.material.transparent);
    b.setTool("thermal");
    b.tick(100);
    assert.ok(b.cpu.temp > 28);
    b.setTool("signals");
    b.tick(30);
    assert.equal(b.lid.body.material.transparent, false);
    assert.ok(b.routes.every((r) => r.dot.visible));
    b.route = "ram";
    b.running = false;
    const phase = b.phase;
    b.tick(100);
    assert.equal(b.phase, phase);
    assert.deepEqual(
        b.routes.filter((r) => r.dot.visible).map((r) => r.target.id),
        ["ram"],
    );
    b.setTool("assemble");
    b.record();
    b.layout(0, false);
    assert.ok(b.lid.node.position.distanceTo(b.lid.home) < 1e-8);
    b.undo();
    assert.ok(b.lid.node.position.distanceTo(b.lid.home) > 0.5);
});

test("repair requires extraction, a replacement and a fitting release", async (t) => {
    const T = await import("../js/magic/vendor/three/build/three.module.min.js");
    const { Workbench } = await import("../js/magic/workbench.mjs");
    const original = globalThis.document;
    globalThis.document = { createElement: () => ({ getContext: () => ({ fillText() {} }) }) };
    t.after(() => {
        if (original) globalThis.document = original;
        else delete globalThis.document;
    });
    const b = new Workbench({ world: new T.Scene() }, () => {});
    b.setTool("repair", false);
    b.repair = "fault";
    b.grab(b.fan);
    const extracted = b.pose(b.fan);
    extracted.position.y += 1;
    b.setTarget(extracted);
    b.release();
    assert.equal(b.repair, "extracted");
    b.repair = "replacement";
    assert.equal(b.snap(b.fan), false);
    assert.ok(b.snap(b.cpu));
    assert.equal(b.repair, "replacement");
    b.fan.node.position.copy(b.fan.home);
    assert.ok(b.snap(b.fan));
    assert.equal(b.repair, "installed");
});

test("guided assembly only starts power after seating every required module in order", async (t) => {
    const T = await import("../js/magic/vendor/three/build/three.module.min.js");
    const { Workbench } = await import("../js/magic/workbench.mjs");
    const original = globalThis.document;
    globalThis.document = { createElement: () => ({ getContext: () => ({ fillText() {} }) }) };
    t.after(() => {
        if (original) globalThis.document = original;
        else delete globalThis.document;
    });
    const b = new Workbench({ world: new T.Scene() }, () => {});
    b.setTool("assemble", false);
    b.startAssembly(false);
    b.advanceLayout(1);
    assert.equal(b.nextPart, b.board);
    assert.equal(b.snap(b.cpu), false);
    for (const part of b.assemblyOrder) {
        b.grab(part);
        part.node.position.copy(part.home);
        b.release();
        assert.equal(b.nextPart, part);
        assert.ok(b.snap(part));
    }
    assert.ok(b.powered);
    b.grab(b.cpu);
    assert.equal(b.powered, false);
    assert.equal(b.nextPart, b.cpu);
    b.release();
    b.undo();
    assert.ok(b.powered);
});

test("open-palm menu and swipe require a reliable uninterrupted gesture outside the post-release cooldown", async () => {
    const { GestureIntent } = await import("../js/magic/intent.mjs");
    const intent = new GestureIntent();
    const palm = { id: 1, reliable: true, closed: false, pose: "palm", point: { x: 0.5, y: 0.4 } };
    intent.cooldown(0);
    assert.equal(intent.neutral(palm, 900, true), null);
    assert.equal(intent.neutral(palm, 1210, true), null);
    assert.equal(intent.neutral({ ...palm, reliable: false }, 1800, true), null);
    assert.equal(intent.neutral(palm, 1900, true), null);
    assert.equal(intent.neutral(palm, 2760, true), "menu");
    assert.equal(intent.neutral(palm, 2800, true), null);
    intent.neutral(palm, 4100, true);
    assert.equal(intent.neutral({ ...palm, point: { x: 0.88, y: 0.42 } }, 4280, true), "back");
    const fist = { ...palm, closed: true, pose: "fist" };
    assert.equal(intent.lock(fist, 4800), false);
    assert.equal(intent.lock({ ...fist, id: 2 }, 5120), false);
    assert.equal(intent.lock({ ...fist, id: 2 }, 5580), true);
});

test("120 synthetic frames of an open hand including six edge-on intervals produce no pinch", () => {
    const tracker = new HandIdentity();
    let pinches = 0;
    for (let i = 0; i < 120; i++) {
        const edgeOn = i >= 60 && i % 10 < 7,
            offset = Math.sin(i * 1.72) * 0.0019;
        const points = Array.from({ length: 21 }, () => ({ x: 0.5 + offset, y: 0.51, z: 0 }));
        points[0].y += 0.12;
        points[9].y -= 0.08;
        const span = edgeOn ? 0.005 : 0.2;
        points[5].x -= span / 2;
        points[17].x += span / 2;
        points[4].x -= (0.057 * span) / 0.2;
        points[8].x += (0.057 * span) / 0.2;
        const [h] = tracker.update({ landmarks: [points] }, i * 33, 1);
        if (h.edge === "pinch") pinches++;
    }
    assert.equal(pinches, 0);
});

test("a stale pending pinch and a foreshortened palm cannot select a part", () => {
    const pinch = new Pinch();
    pinch.update(0.8, 0);
    pinch.update(0.8, 70);
    pinch.update(0.1, 100);
    assert.equal(pinch.update(0.1, 360), null);
    assert.equal(pinch.update(0.1, 430), "pinch");

    const tracker = new HandIdentity();
    const points = landmarks(0.4, 0.12);
    points[5].x = points[17].x = 0.4;
    const [sideways] = tracker.update({landmarks: [points]}, 0, 1);
    assert.equal(sideways.reliable, false);
    const gesture = new InspectionGesture();
    for (const flags of [{estimated: true}, {reliable: false}]) {
        assert.equal(gesture.update([{...hand(1, 0.4, 0.5, "pinch"), ...flags}], 50, 1, 10), null);
        assert.ok(!gesture.drag);
    }
});

test("inspection preserves owners through jitter, a missing frame and reordered zoom samples", () => {
    const gesture = new InspectionGesture();
    const update = (time, ...hands) => gesture.update(hands, time, 1, 10);
    const first = (x, edge) => hand(1, x, 0.45, edge);
    const second = (x, edge) => hand(2, x, 0.45, edge);
    assert.equal(update(0, first(0.25, "pinch")).type, "select");
    assert.equal(update(60, first(0.255)), null);
    assert.equal(update(90, first(0.32)).type, "rotate");
    assert.equal(update(120), null);
    assert.equal(update(180, first(0.50)), null);
    assert.equal(update(250, first(0.52)).type, "rotate");
    assert.equal(update(280, second(0.75, "pinch"), first(0.25)), null);
    assert.equal(update(310, first(0.25), second(0.754)), null);
    assert.equal(update(350, second(0.875), first(0.125)).distance, 10 / 1.5);
    assert.equal(update(390, first(0.375), second(0.625)).distance, 20);
    assert.equal(update(430, second(0.6)), null);
    assert.equal(update(480, second(0.65), first(0.15)), null);
    assert.equal(update(510, first(0.15), second(0.4)).distance, 20);
    assert.equal(update(540), null);
    assert.equal(update(990, second(0.4), first(0.15)), null);
    assert.equal(gesture.pair, null);
    assert.equal(update(1010, second(0.7)), null);
});

test("touch separates tap, drag, cancellation and a simultaneous pinch", () => {
    const gesture = new InspectionGesture();
    const touch = (id, x, edge) => ({...hand(id, x, 0.5, edge), pointer: true});
    const update = (...hands) => gesture.update(hands, 50, 1, 5);
    assert.equal(update(touch(1, 0.2, "pinch")), null);
    assert.equal(update(touch(1, 0.2, "release")).type, "select");
    update(touch(1, 0.2, "pinch"));
    assert.equal(update(touch(1, 0.3)).type, "rotate");
    assert.equal(update(touch(1, 0.3, "release")), null);
    update(touch(1, 0.2, "pinch"));
    gesture.reset();
    assert.equal(update(touch(1, 0.2, "release")), null);
    assert.equal(update(touch(1, 0.2, "pinch"), touch(2, 0.8, "pinch")), null);
    assert.equal(update(touch(1, 0.3), touch(2, 0.7)).type, "zoom");
    assert.equal(update(touch(1, 0.3, "release"), touch(2, 0.7)), null);
    assert.equal(update(touch(2, 0.7, "release")), null);
});

test("laptop inspection isolates each assembly, restores the path and reassembles exactly", async t => {
    const T = await import("../js/magic/vendor/three/build/three.module.min.js");
    const { Workbench } = await import("../js/magic/workbench.mjs");
    const previous = globalThis.document;
    globalThis.document = {createElement: () => ({getContext: () => ({fillText() {}})})};
    t.after(() => {
        if (previous) globalThis.document = previous;
        else delete globalThis.document;
    });
    const scene = {
        world: new T.Scene(), camera: new T.PerspectiveCamera(40, 1.5, 0.1, 100),
        ray: new T.Raycaster(), height: 720,
        frameView(center, distance, direction) {
            this.camera.position.copy(center).addScaledVector(direction, distance);
            this.camera.lookAt(center);
            this.camera.updateMatrixWorld();
        },
    };
    const bench = new Workbench(scene, () => {});
    const view = new Inspection(bench);
    const part = id => bench.parts.find(p => p.id === id);
    const settle = () => {
        view.advance(16, true);
        bench.root.updateMatrixWorld(true);
        assert.ok(Number.isFinite(view.fitDistance));
        assert.ok(view.targets.length);
    };
    view.reset();
    settle();
    assert.equal(view.open(), true);
    view.advance(220, false);
    assert.ok(part("deck").node.position.x < 0);
    assert.deepEqual(bench.board.node.position, bench.board.home);
    settle();
    assert.ok(part("battery").node.position.y - part("battery").size[1] / 2 > 1);
    for (const path of [
        ["pcb", "cpu", "die", "metal"], ["pcb", "ram", "dram0", "memory0"],
        ["pcb", "ssd", "nand", "flash2"], ["pcb", "vrm", "coil0"],
        ["pcb", "laminate", "copper1"], ["pcb", "fan", "rotor"],
        ["cooler", "radiator"], ["battery", "bms"], ["deck", "keyboard"], ["display", "panel"],
    ]) {
        for (const id of path) {
            const choice = part(id);
            assert.ok(view.choices.includes(choice), id);
            assert.ok(choice.info && view.title(choice));
            assert.equal(view.owner(choice), choice);
            view.selection = choice;
            if (id === path.at(-1)) {
                assert.equal(view.open(), false);
                break;
            }
            assert.ok(view.open());
            settle();
            assert.equal(view.level, choice);
            assert.ok(view.targets.every(mesh => bench.inBranch(mesh.userData.inspectionOwner, choice)));
        }
        for (const id of path.slice(0, -1).reverse()) {
            assert.ok(view.back());
            settle();
            assert.equal(view.selection, part(id));
        }
    }
    assert.ok(view.back());
    settle();
    assert.equal(view.back(), false);
    assert.equal(view.level, null);
    for (const p of bench.parts) assert.deepEqual(p.node.position, p.home);
    assert.equal(view.hit({x: 0.5, y: 0.5}), bench.tray);
});

test("assembled packages occupy separate volumes and top-side lanes do not cross", async t => {
    const { makeHardware } = await import("../js/magic/hardware.mjs");
    const { Box3, Raycaster } = await import("../js/magic/vendor/three/build/three.module.min.js");
    const previous = globalThis.document;
    globalThis.document = {createElement: () => ({getContext: () => ({fillText() {}})})};
    t.after(() => {
        if (previous) globalThis.document = previous;
        else delete globalThis.document;
    });
    const {root, parts, board} = makeHardware();
    root.updateMatrixWorld(true);
    // Microscope-only geometry is visible as an expanded section with schematic thicknesses.
    const physical = parts.filter(part => !part.educational);
    const bounds = physical.map(p => new Box3().setFromObject(p.body));
    for (let i = 0; i < physical.length; ++i) {
        for (let j = i + 1; j < physical.length; ++j) {
            const size = bounds[i].clone().intersect(bounds[j]).getSize(new Vector3());
            assert.ok(Math.min(size.x, size.y, size.z) < 1e-5, physical[i].id + " overlaps " + physical[j].id);
        }
    }

    const ports = parts.filter(p => /^io[0-9]+$/.test(p.id));
    assert.equal(ports.length, 6);
    for (const port of ports) {
        const center = port.node.getWorldPosition(new Vector3());
        const side = Math.sign(center.x);
        const ray = new Raycaster(center.clone().setX(side*3.5), new Vector3(-side,0,0));
        const first = ray.intersectObject(root,true).find(h => h.object.isMesh)?.object;
        assert.ok(first && first.parent === port.node, port.id + " obstructed by side wall");
        assert.ok(Math.abs(center.x)-port.size[0]/2 < board.size[0]/2);
    }
    for (const part of parts.filter(p => /^(lid|die|copper[01]|flash[012])$/.test(p.id))) {
        assert.equal(Math.hypot(part.offset.x,part.offset.z),0,part.id);
    }
    const part = id => parts.find(p => p.id === id);
    assert.equal(part("lid"),undefined);
    assert.ok(part("bga").home.y < 0 && part("die").home.y > part("bumps").home.y);
    for (const id of ["transistors","contacts","dielectric","metal","passivation"]) {
        assert.equal(part(id).parent,part("die"));
        assert.ok(part(id).home.y < 0 && part(id).educational);
    }
    const lines = board.node.children.find(mesh => mesh.isLineSegments);
    const position = lines.geometry.attributes.position;
    const points = Array.from({length: position.count}, (_, i) => new Vector3().fromBufferAttribute(position, i));
    const side = (a, b, c) => (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
    for (let i = 0; i < points.length; i += 2) {
        const a = points[i], b = points[i + 1];
        for (let j = i + 2; j < points.length; j += 2) {
            const c = points[j], d = points[j + 1];
            const crosses = side(a, b, c) * side(a, b, d) < -1e-9 && side(c, d, a) * side(c, d, b) < -1e-9;
            assert.ok(!crosses, "crossing traces " + i / 2 + " and " + j / 2);
        }
    }
});

test("fast pinch and low-rate samples ignore a noisy opening, estimates and a missing frame", () => {
    for (const dt of [33, 100, 160]) {
        const tracker = new HandIdentity();
        const [control] = fixture();
        let t = 0;
        const feed = (ratio, estimated = false) => {
            const hands = tracker.update({landmarks: ratio == null ? [] : [landmarks(.7, ratio)], estimated}, t, 1);
            control.update(hands, t);
            t += dt;
            return hands[0]?.edge;
        };
        feed(.72); feed(.72); feed(.72);
        feed(.12);
        assert.equal(feed(.12), "pinch");
        assert.equal(control.state, "grab_one");
        feed(.78); feed(.21); feed(.34);
        feed(.76, true);
        assert.ok(control.markers[0].paused);
        feed(.15);
        assert.equal(control.state, "grab_one");
        feed(null); feed(.12); feed(.12);
        assert.equal(control.state, "grab_one");
        feed(.75); feed(.76); feed(.78);
        assert.equal(control.grab, null);
    }
});

test("a missed pinch cannot latch later, and an unrelated hand cannot take over", () => {
    const [control, physics] = fixture();
    control.scene.hit = p => p.x < .4 ? "object" : null;
    control.update([hand(1, .56, .5, "pinch")], 0);
    control.update([hand(1, .34, .5)], 50);
    assert.equal(control.grab, null);
    const sample = (id, x, edge, side="left") => ({...hand(id,x,.5,edge), side});
    control.update([sample(1, .32, "pinch")], 130);
    const before = physics.current.position.clone();
    control.update([sample(2, .32, null, "right")], 162);
    control.update([sample(3, .76)], 196);
    assert.equal(control.state, "tracking_lost");
    control.update([sample(4, .35)], 233);
    assert.deepEqual(control.grab.owners, [4]);
    assert.ok(distance(before, physics.current.position) < 1e-8);
    control.update([sample(4, .45)], 270);
    assert.ok(physics.current.position.x > before.x + .9);
    control.update([sample(4, .49, "release")], 900);
    assert.equal(control.grab, null);
    assert.equal(physics.released.velocity, undefined);
});

test("off-centre contact stays on the marker through rotation, depth, walls and a parked release", async t => {
    const T = await import("../js/magic/vendor/three/build/three.module.min.js");
    const {LabScene} = await import("../js/magic/scene.mjs");
    const physics = await createPhysics();
    t.after(() => physics.dispose());
    const item = physics.items[0];
    const mesh = new T.Mesh(new T.BoxGeometry(...item.size));
    mesh.position.copy(physics.pose(item).position);
    mesh.userData.item = item;
    mesh.updateMatrixWorld();
    const scene = Object.assign(Object.create(LabScene.prototype), {
        items: [item], meshes: [mesh], localContact: true,
        camera: new T.PerspectiveCamera(42, 1.5, .1, 100), ray: new T.Raycaster(),
        normal: new Vector3(0,0,1), plane: new T.Plane(),
    });
    scene.camera.position.set(0,2,10);
    scene.camera.updateMatrixWorld();
    const control = new GrabController(scene, physics);
    const origin = scene.screenPoint(mesh.position.clone().add(new Vector3(.26,.13,.515)));
    control.update([{...hand(1,origin.x,origin.y,"pinch"), palmSize:.18, orientation:new Quaternion()}], 0);
    const anchor = control.grab.local.clone();
    assert.ok(anchor.x > .25 && anchor.z > .51);
    for (let i=1; i<=60; ++i) {
        const x = .5 + .47 * Math.sin(i/8);
        const orientation = new Quaternion().setFromAxisAngle(new Vector3(0,1,0), i/65);
        control.update([{...hand(1,x,.45), orientation, palmSize:.18 + .025*Math.sin(i/12)}], i*33);
        physics.step(1/30,i*33);
        const pose = physics.pose(item);
        const point = scene.screenPoint(anchor.clone().applyQuaternion(pose.rotation).add(pose.position));
        const marker = control.markers[0].point;
        assert.ok(Math.hypot(point.x-marker.x, point.y-marker.y) < 1e-8);
        if (x > .4 && x < .6) assert.ok(Math.abs(x-marker.x)<1e-8);
    }
    const position = physics.pose(item).position;
    control.update([], 2500);
    for (let i=0;i<60;++i) physics.step(1/60);
    assert.ok(distance(position,physics.pose(item).position)<1e-5);
    physics.grab(item,true);
    physics.release();
    for (let i=0;i<25;++i) physics.step(1/60);
    assert.ok(physics.pose(item).position.y < position.y);
});

test("ending two-hand inspection continues orbit without selecting a second time", () => {
    const g = new InspectionGesture();
    const step = (time, ...hands) => g.update(hands,time,1,10);
    step(0, hand(1,.3,.4,"pinch"));
    step(40, hand(1,.3,.4), hand(2,.7,.4,"pinch"));
    assert.equal(step(80, hand(1,.32,.4),hand(2,.7,.4,"release")), null);
    assert.equal(step(145, hand(1,.38,.4)).type,"rotate");
});

test("service grip ignores a quick touch and cancels a long pause without moving the part", async () => {
    const {Service} = await import("../js/magic/service.mjs");
    const plate = {
        node: {rotation:{x:0}}, id:"panel",
    };
    const {Group} = await import("../js/magic/vendor/three/build/three.module.min.js");
    const bench = {root:new Group(),parts:[plate],dirty() {}};
    const view = {bench,scene:{width:1000,height:700},level:null,show() {}};
    const service = new Service(view);
    view.service = service;
    const open = time => service.start(hand(1,.45,.45,"pinch"),{part:{}},time);
    open(0);
    service.advance([hand(1,.452,.45)],40);
    service.advance([hand(1,.452,.45,"release")],90);
    assert.equal(service.side,undefined);
    assert.equal(plate.node.rotation.x,0);
    open(120);
    service.advance([hand(1,.52,.46)],160);
    assert.ok(plate.node.rotation.x > 1);
    assert.equal(service.advance([],200).type,"paused");
    assert.equal(service.advance([],650).type,"cancel");
    assert.equal(service.grip,null);
    assert.equal(plate.node.rotation.x,0);
});

test("tracking drops old and out-of-order results and invalidates the session on stop", () => {
    const frames = [];
    const video = {pause() {}};
    const tracker = new CameraTracking(video, () => {}, (_, timestamp) => frames.push(timestamp),
        {tracking() {}, setDelegate() {}});
    const now = performance.now();
    const publish = (timestamp, capturedAt = timestamp) => tracker.publish({landmarks:[]}, {timestamp,capturedAt}, 25);
    tracker.enabled = true;
    tracker.lastPublished = -Infinity;
    assert.equal(publish(now-200), false);
    assert.equal(publish(now-20), true);
    assert.equal(publish(now-30), false);
    const epoch = tracker.epoch;
    tracker.stop(false);
    assert.ok(tracker.epoch > epoch);
    assert.equal(publish(now), false);
    assert.deepEqual(frames, [now-20]);
});

test("GPU worker failure invalidates pending video frames and restarts with CPU", async () => {
    const tracker = new CameraTracking({}, () => {}, () => {}, {});
    tracker.backend = "worker";
    tracker.workerDelegate = "GPU";
    const calls = [];
    const oldWorker = {terminate: () => calls.push("terminated")};
    tracker.worker = oldWorker;
    tracker.busy = {epoch:0};
    tracker.latestFrame = {timestamp:8};
    tracker.startWorker = async (sequence, delegate) => {
        assert.equal(sequence, tracker.sequence);
        calls.push(delegate);
        tracker.worker = {delegate};
    };
    tracker.schedule = () => calls.push("scheduled");
    await tracker.workerFailed();
    assert.deepEqual(calls, ["terminated","CPU","scheduled"]);
    assert.equal(tracker.backend, "worker");
    assert.equal(tracker.epoch, 1);
    assert.equal(tracker.busy, null);
    assert.equal(tracker.latestFrame, null);
});
