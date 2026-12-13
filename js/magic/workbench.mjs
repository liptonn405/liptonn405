import * as T from "./vendor/three/build/three.module.min.js";
import { makeHardware } from "./hardware.mjs";
import { clamp } from "./depth.mjs";
import { toNdc } from "./gestures.mjs";

const unit = new T.Quaternion();
const coordinates = new T.Vector3(),
    local = new T.Vector3();
const heatColor = new T.Color();
export function fitsSocket(positionError, angle, scale) {
    return positionError < 0.34 && angle < 0.3 && Math.abs(1 - scale) < 0.15;
}
export class Workbench {
    constructor(scene, notify) {
        this.scene = scene;
        this.notify = notify;
        Object.assign(this, makeHardware());
        scene.world.add(this.root);
        this.selected = this.cpu;
        this.opening = 0;
        this.tool = "move";
        this.undoStack = [];
        this.load = 0.45;
        this.cooling = true;
        this.running = true;
        this.route = "all";
        this.phase = 0;
        this.pickables = [];
        this.toolPosition = new T.Vector3();
        for (const part of this.parts) {
            part.temp = 28;
            part.node.traverse((mesh) => {
                if (!mesh.isMesh || mesh.userData.pick) return;
                let owner = mesh.parent;
                while (owner && !owner.userData.part) owner = owner.parent;
                mesh.userData.pick = owner.userData.part;
                this.pickables.push(mesh);
            });
        }
        this.guide = new T.LineSegments(
            new T.EdgesGeometry(new T.BoxGeometry()),
            new T.LineBasicMaterial({ color: 0x7affbb }),
        );
        this.portal = new T.Mesh(
            new T.TorusGeometry(1, 0.009, 6, 80),
            new T.MeshBasicMaterial({ color: 0x64cddd }),
        );
        this.portal.rotation.x = -Math.PI / 2;
        this.ruler = new T.Line(
            new T.BufferGeometry().setFromPoints([new T.Vector3(), new T.Vector3()]),
            new T.LineBasicMaterial({ color: 0xf8d78e, depthTest: false }),
        );
        this.root.add(this.guide, this.portal, this.ruler);
        this.success = new T.LineSegments(
            this.guide.geometry,
            new T.LineBasicMaterial({ color: 0x80ffc2, transparent: true }),
        );
        this.success.visible = false;
        this.root.add(this.success);
        this.guide.visible = this.portal.visible = this.ruler.visible = false;
        this.ruler.frustumCulled = false;
    }
    dirty() {
        this.scene.resized = true;
    }
    snapshot() {
        return {
            parts: this.parts.map((p) => [p.node.position.clone(), p.node.quaternion.clone(), p.node.scale.x]),
            opening: this.opening,
            repair: this.repair,
            assemblyStep: this.assemblyStep,
            powered: this.powered,
            selected: this.selected,
            layer: this.layer,
        };
    }
    startAssembly(smart = true) {
        this.record();
        this.assemblyOrder = [
            this.board,
            this.cpu,
            this.parts.find((p) => p.id === "die"),
            this.lid,
            ...["ram", "ssd", "gpu"].map((id) => this.parts.find((p) => p.id === id)),
            this.fan,
            this.fastener,
        ];
        this.assemblyStep = 0;
        this.powered = false;
        this.layout(1);
        // Nested packages travel with their parent during guided assembly.
        for (const {p, pos} of this.animation) if (!this.assemblyOrder.includes(p)) pos.copy(p.home);
        if (smart) this.frameLayout();
    }
    get nextPart() {
        return this.assemblyOrder?.[this.assemblyStep];
    }
    record() {
        this.undoStack.push(this.snapshot());
        if (this.undoStack.length > 24) this.undoStack.shift();
    }
    restore(state) {
        this.animation = null;
        this.parts.forEach((p, i) => {
            const [pos, q, scale] = state.parts[i];
            p.node.position.copy(pos);
            p.node.quaternion.copy(q);
            p.node.scale.setScalar(scale);
        });
        Object.assign(this, {
            opening: state.opening,
            repair: state.repair,
            assemblyStep: state.assemblyStep,
            powered: state.powered,
            selected: state.selected,
            layer: state.layer,
        });
        this.dirty();
    }
    undo() {
        if (this.inspectState && this.undoStack.length <= this.inspectUndoDepth) {
            this.leaveInspection();
            this.tool = "move";
            this.notify("Осмотр завершён.");
            return;
        }
        const previous = this.undoStack.pop();
        if (previous) this.restore(previous);
        this.notify(previous ? "Последнее действие отменено." : "История действий пуста.");
    }
    unlockScrew() {
        this.record();
        const p = this.fastener,
            loose = p.node.position.y > p.home.y + 0.1;
        p.node.position.copy(p.home);
        p.node.quaternion.identity();
        if (!loose) {
            p.node.position.y += 0.32;
            p.node.rotateY(Math.PI * 0.75);
        }
        this.dirty();
        this.notify(loose ? "Винт закреплён." : "Винт выведен из крепления.");
    }

    hit(point, magnetic = true) {
        this.root.updateWorldMatrix(true, true);
        const ray = this.scene.ray;
        const pick = (dx, dy) => {
            ray.setFromCamera(
                toNdc({ x: point.x + dx / this.scene.width, y: point.y + dy / this.scene.height }),
                this.scene.camera,
            );
            const hits = ray.intersectObjects(this.pickables, false);
            return hits.find(
                (h) =>
                    h.object.visible &&
                    (!this.inspectState || this.inBranch(h.object.userData.pick, this.selected)) &&
                    !(this.tool === "xray" && h.object.userData.pick === this.lid),
            )?.object.userData.pick;
        };
        const direct = pick(0, 0);
        if (direct || !magnetic) return direct ?? null;
        if (this.hover && this.hover !== this.tray && this.hover !== this.board) {
            const reach = 11;
            for (const [dx, dy] of [
                [reach, 0],
                [-reach, 0],
                [0, reach],
                [0, -reach],
            ])
                if (pick(dx, dy) === this.hover) return this.hover;
        }
        for (const [dx, dy] of [
            [-7, 0],
            [7, 0],
            [0, -7],
            [0, 7],
        ]) {
            const p = pick(dx, dy);
            if (p) return p;
        }
        return null;
    }
    contact(point, part) {
        const ray = this.scene.ray;
        ray.setFromCamera(toNdc(point), this.scene.camera);
        return ray.intersectObject(part.node, true).find(hit =>
            hit.object.visible && hit.object.userData.pick === part)?.point;
    }
    inBranch(part, ancestor) {
        for (let p = part; p; p = p.parent) if (p === ancestor) return true;
        return false;
    }
    pose(part) {
        return {
            position: part.node.getWorldPosition(new T.Vector3()),
            rotation: part.node.getWorldQuaternion(new T.Quaternion()),
            scale: part.node.scale.x,
        };
    }
    grab(part) {
        this.animation = null;
        this.record();
        this.held = part;
        if (this.tool === "assemble" && this.assemblyStep != null) {
            const index = this.assemblyOrder.indexOf(part);
            if (index >= 0 && index < this.assemblyStep) this.assemblyStep = index;
        }
        if (!this.inspectState) this.powered = false;
        if (!this.inspectState) this.selected = part;
        this.scene.viewGoal = null;
        if (this.repair === "fault" && part === this.fan) this.notify("Извлеки вентилятор из гнезда.");
    }
    setTarget(pose) {
        if (!this.held) return;
        const node = this.held.node,
            parent = node.parent;
        node.position.copy(parent.worldToLocal(pose.position.clone()));
        node.quaternion.copy(parent.getWorldQuaternion(new T.Quaternion()).invert().multiply(pose.rotation));
        node.scale.setScalar(pose.scale);
        if (this.held === this.fan && this.repair === "fault" && node.position.distanceTo(this.fan.home) > 0.5)
            this.repair = "extracted";
        this.dirty();
    }
    resetMotion() {}
    pauseHeld() {}
    throwMotion() {
        return null;
    }
    release() {
        this.held = null;
        this.guide.visible = false;
        this.dirty();
    }
    snap(part) {
        if (this.tool === "assemble" && this.nextPart && part !== this.nextPart) {
            this.notify("Следующий модуль: " + this.nextPart.name + ".");
            return false;
        }
        if (
            !fitsSocket(
                part.node.position.distanceTo(part.home),
                part.node.quaternion.angleTo(unit),
                part.node.scale.x,
            )
        )
            return false;
        part.node.position.copy(part.home);
        part.node.quaternion.identity();
        part.node.scale.setScalar(1);
        if (this.tool === "assemble" && this.nextPart === part) {
            this.assemblyStep++;
            this.powered = !this.nextPart;
        }
        if (part === this.fan && this.repair === "replacement") this.repair = "installed";
        if (this.effects) {
            const pos = this.pose(part);
            this.success.position.copy(pos.position);
            this.success.quaternion.copy(pos.rotation);
            this.success.scale
                .copy(part.node.getWorldScale(local))
                .multiply(coordinates.fromArray(part.size))
                .multiplyScalar(1.05);
            this.successAge = 0;
            this.success.visible = true;
        }
        this.notify(
            this.powered ? "Сборка завершена. Виртуальная плата запущена." : "Модуль установлен в своё гнездо.",
        );
        this.dirty();
        return true;
    }
    frameLayout() {
        // Compute the destination bounds before easing; never chase a moving hand.
        if (!this.animation) return;
        const previous = this.animation.map(({ p }) => p.node.position.clone());
        this.animation.forEach(({ p, pos }) => p.node.position.copy(pos));
        this.tray.node.updateWorldMatrix(true, true);
        const box = new T.Box3().setFromObject(this.board.node);
        this.animation.forEach(({ p }, i) => p.node.position.copy(previous[i]));
        this.tray.node.updateWorldMatrix(true, true);
        this.scene.fitBounds(box, 1.32);
    }
    layout(amount, animate = true, branch = null) {
        this.opening = clamp(amount, 0, 1);
        this.animation = this.parts
            .filter((p) => !branch || (p !== branch && this.inBranch(p, branch)))
            .map((p) => ({ p, pos: p.home.clone().addScaledVector(p.offset, this.opening) }));
        if (!animate) this.advanceLayout(1);
        this.dirty();
    }
    advanceLayout(alpha) {
        let moving = false;
        for (const { p, pos } of this.animation) {
            p.node.position.lerp(pos, alpha);
            p.node.quaternion.slerp(unit, alpha);
            p.node.scale.lerp(local.setScalar(1), alpha);
            if (
                p.node.position.distanceToSquared(pos) > 1e-6 ||
                p.node.quaternion.angleTo(unit) > 0.002 ||
                Math.abs(1 - p.node.scale.x) > 0.002
            )
                moving = true;
        }
        if (!moving) {
            for (const {p, pos} of this.animation) {
                p.node.position.copy(pos);
                p.node.quaternion.identity();
                p.node.scale.setScalar(1);
            }
            this.animation = null;
        }
        this.dirty();
    }
    inspect(smart) {
        this.inspectState = {
            state: this.snapshot(),
            focus: this.scene.focus.clone(),
            pos: this.scene.camera.position.clone(),
        };
        const part = this.selected;
        part.node.position.y += 0.58;
        const center = part.node.getWorldPosition(new T.Vector3());
        if (smart) {
            this.scene.fitBounds(new T.Box3().setFromObject(part.node), 1.65);
        }
        this.inspectState.visibility = new Map();
        this.tray.node.traverse(mesh => {
            if (!mesh.geometry) return;
            this.inspectState.visibility.set(mesh, mesh.visible);
            mesh.visible = mesh.visible && this.inBranch(mesh.userData.pick ?? mesh.userData.inspectionOwner, part);
        });
        this.portal.visible = true;
        this.portal.position.copy(center);
        this.portal.position.y -= 0.12;
        this.portal.scale.setScalar(Math.max(...part.size) * 0.85);
    }
    leaveInspection() {
        const session = this.inspectState;
        if (!session) return;
        this.inspectState = null;
        for (const [mesh, visible] of session.visibility) mesh.visible = visible;
        this.restore(session.state);
        this.undoStack.length = Math.min(this.undoStack.length, this.inspectUndoDepth);
        this.scene.viewGoal = { focus: session.focus, position: session.pos };
        this.portal.visible = false;
    }
    setTool(tool, smart = true, branch = null) {
        this.leaveInspection();
        this.release();
        this.measureStart = null;
        this.ruler.visible = false;
        this.animation = null;
        this.tool = tool;
        if (tool === "explode") {
            this.powered = false;
            this.assemblyStep = null;
        }
        if (tool === "inspect") {
            this.inspectUndoDepth = this.undoStack.length;
            this.inspect(smart);
        }
        if (tool === "explode") {
            this.record();
            this.layout(1, true, branch);
            if (smart) this.frameLayout();
        }
        if (tool === "assemble")
            this.notify("Совмести деталь с контуром и отпусти. Можно собрать всю модель кнопкой.");
        this.dirty();
    }
    measure(point) {
        const hit = this.hit(point, false);
        if (!hit) return;
        const contact = this.scene.ray.intersectObject(hit.node, true)[0]?.point;
        if (!contact) return;
        if (!this.measureStart) {
            this.measureStart = contact;
            this.ruler.visible = false;
            this.notify("Отметь вторую точку на поверхности.");
        } else {
            const end = contact,
                start = this.measureStart;
            this.ruler.geometry.setFromPoints([start, end]);
            this.ruler.visible = true;
            this.measureStart = null;
            this.notify("Расстояние: " + start.distanceTo(end).toFixed(2) + " ед. модели.");
        }
        this.dirty();
    }
    tick(dt) {
        if (this.success.visible) {
            this.successAge += dt;
            this.success.material.opacity = clamp(1 - this.successAge / 480, 0, 1);
            this.success.visible = this.effects && this.successAge < 480;
            this.dirty();
        }
        if (this.animation) this.advanceLayout(1 - Math.exp(-dt / 105));
        if (
            this.appliedTool !== this.tool ||
            this.appliedSelection !== this.selected ||
            this.appliedHover !== this.hover ||
            this.appliedRepair !== this.repair
        ) {
            this.appliedTool = this.tool;
            this.appliedSelection = this.selected;
            this.appliedHover = this.hover;
            this.appliedRepair = this.repair;
            this.dirty();
        }
        if (this.portal.visible) {
            this.selected.node.getWorldPosition(this.portal.position);
            this.portal.position.y -= 0.14;
        }
        const elapsed = Math.min(dt, 100) / 1000;
        const thermal = this.tool === "thermal",
            signals = this.tool === "signals",
            xray = this.tool === "xray";
        const guidePart =
            this.tool === "assemble" ? (this.nextPart ?? this.held) : this.tool === "repair" ? this.held : null;
        this.guide.visible = Boolean(guidePart);
        if (guidePart) {
            const part = guidePart,
                parent = part.node.parent;
            this.guide.position.copy(parent.localToWorld(coordinates.copy(part.home)));
            parent.getWorldQuaternion(this.guide.quaternion);
            this.guide.scale.copy(parent.getWorldScale(local)).multiply(coordinates.fromArray(part.size));
            this.guide.visible = true;
        }
        for (const p of this.parts) {
            const m = p.body.material;
            const translucency = p.id === "bumps" ? .46 : p.id === "dielectric" ? .60 : 1;
            const opacity = xray && (p === this.lid || p === this.board || p === this.laminate) ? .15 : translucency;
            const transparent = opacity < 1;
            if (m.transparent !== transparent) {
                m.transparent = transparent;
                m.needsUpdate = true;
            }
            m.opacity = opacity;
            m.depthWrite = !m.transparent;
            m.color.copy(p.original);
            if (thermal) {
                const power = { cpu: 53, die: 62, compound: 45, gpu: 49, ram: 19, ssd: 24 }[p.id] ?? 9;
                const target = 24 + power * this.load * (this.cooling ? 0.76 : 1.35);
                p.temp += (target - p.temp) * (1 - Math.exp(-elapsed / 2));
                m.color.copy(heatColor.setHSL(0.62 - 0.62 * clamp((p.temp - 24) / 65, 0, 1), 0.85, 0.49));
            }
            if (this.tool === "repair" && p === this.fan && this.repair === "fault") m.color.setHex(0xf06744);
            m.emissive.setHex(
                this.powered && p === this.lid
                    ? 0x226b58
                    : p === this.held
                      ? (this.paused ? 0xdc8236 : 0x266c5c)
                      : p === this.hover
                        ? 0x255e71
                        : 0x000000,
            );
        }
        this.layers.forEach((layer, i) => {
            layer.position.y = xray ? -0.22 - i * 0.24 : 0;
            layer.visible =
                (!this.inspectState || this.inBranch(layer.userData.pick, this.selected)) &&
                (!xray || !this.layer || this.layer === "all" || this.layer === String(i));
            const artwork = layer.userData.artwork;
            if (artwork) {
                artwork.position.y = layer.position.y - 0.042;
                artwork.visible = layer.visible;
            }
        });
        if (signals && this.running && this.effects) this.phase = (this.phase + elapsed * 0.64) % 1;
        for (const { target, line, dot } of this.routes) {
            line.visible = dot.visible = signals && (this.route === "all" || this.route === target.id);
            if (!line.visible) continue;
            const a = this.cpu.node.getWorldPosition(this.toolPosition),
                b = target.node.getWorldPosition(local);
            const mid = (a.x + b.x) / 2,
                y = Math.max(a.y, b.y) + 0.27;
            const points = line.geometry.attributes.position;
            points.setXYZ(0, a.x, a.y, a.z);
            points.setXYZ(1, mid, y, a.z);
            points.setXYZ(2, mid, y, b.z);
            points.setXYZ(3, b.x, b.y, b.z);
            points.needsUpdate = true;
            const step = this.phase * 3,
                index = Math.min(2, Math.floor(step));
            dot.position
                .fromBufferAttribute(points, index)
                .lerp(coordinates.fromBufferAttribute(points, index + 1), step - index);
            line.material.opacity =
                this.selected === this.cpu || this.selected === target || this.selected === this.board ? 1 : 0.35;
            line.material.transparent = true;
        }
        if (this.effects && this.cooling && (thermal || this.repair === "passed" || this.powered))
            this.rotor.rotation.y += elapsed * 8;
        if (thermal || signals || this.held || this.repair === "passed" || this.powered)
            this.scene.contentDirty = true;
    }
}
