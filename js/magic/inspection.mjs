import { Box3, Vector3 } from "./vendor/three/build/three.module.min.js";
import { clamp } from "./depth.mjs";

// Each level exposes its immediate assemblies. Decorative meshes inherit their owner's label.
export class Inspection {
    constructor(bench) {
        this.bench = bench;
        this.scene = bench.scene;
        this.level = null;
        this.selection = null;
        this.visuals = [];
        bench.tray.node.traverse(object => {
            if (!object.geometry) return;
            let owner = object.parent;
            while (!owner.userData.part) owner = owner.parent;
            object.userData.inspectionOwner = owner.userData.part;
            this.visuals.push(object);
        });
        this.path = [];
        this.opening = 0;
    }

    get choices() {
        if (!this.level) return [this.bench.tray];
        const children = this.bench.parts.filter(p => p.parent === this.level);
        if (this.level !== this.bench.board) children.push(this.level);
        return children;
    }

    title(part) {
        if (part === this.bench.tray && !this.level) return "Ноутбук";
        if (part === this.level) {
            return {
                cpu: "Подложка процессора", ram: "Плата модуля", ssd: "Плата накопителя",
                laminate: "Стеклотекстолит", battery: "Корпус батареи", cooler: "Тепловая трубка и основание",
                display: "Шарнир", vrm: "Основание модуля", fan: "Корпус вентилятора",
            }[part.id] ?? part.name;
        }
        return part.name;
    }

    get target() {
        return this.selection ?? (!this.level ? this.bench.tray : null);
    }

    get canOpen() {
        return Boolean(this.target && this.target !== this.level && this.bench.parts.some(p => p.parent === this.target));
    }

    open() {
        if (!this.canOpen) return false;
        this.path.push({level:this.level, selection:this.selection});
        this.level = this.target;
        this.selection = null;
        this.show();
        return true;
    }

    back() {
        const previous = this.path.pop();
        if (!previous) return false;
        Object.assign(this, previous);
        this.show();
        return true;
    }

    reset() {
        this.path = [];
        this.level = this.selection = null;
        this.show();
    }

    owner(part) {
        if (!this.level) return this.bench.tray;
        if (part === this.level) return part === this.bench.board ? this.bench.laminate : part;
        while (part && part.parent !== this.level) part = part.parent;
        return part;
    }

    hit(point) {
        const ray = this.scene.ray;
        ray.setFromCamera({x:point.x * 2 - 1, y:1 - point.y * 2}, this.scene.camera);
        const first = ray.intersectObjects(this.targets, false)[0];
        if (!first) return null;
        return this.owner(first.object.userData.inspectionOwner);
    }

    highlight(hover) {
        if (this.hover === hover && this.lit === this.selection) return;
        this.hover = hover;
        this.lit = this.selection;
        for (const part of this.bench.parts) {
            const owner = this.owner(part);
            const color = owner && owner === hover ? 0x24535d : owner && owner === this.selection ? 0x173e48 : 0;
            part.body.material.emissive.setHex(color);
        }
        this.scene.contentDirty = true;
    }

    show() {
        const b = this.bench;
        // Keep the exterior thin and expand component heights in close-up views.
        const exterior = !this.level || this.level === b.tray;
        b.root.scale.set(1, exterior ? .246 : 1, exterior ? .92 : 1);
        b.screen.scale.y = 1 / b.root.scale.y;
        b.root.position.y = this.level === b.laminate ? 1.25 : 0;
        const visible = object => !this.level || b.inBranch(object.userData.inspectionOwner, this.level);
        for (const object of this.visuals) object.visible = visible(object);
        this.targets = this.visuals.filter(object => object.visible && object.isMesh);
        b.animation = b.parts.map(p => {
            const pos = p.home.clone();
            if (p.parent === this.level && this.level && this.level !== b.board) {
                pos.add(p.offset);
            }
            return {p, pos};
        });
        // Frame the final pose once. Applying the transforms temporarily also handles nested parts.
        const current = b.parts.map(p => p.node.position.clone());
        for (const p of b.parts) {
            p.node.scale.setScalar(1);
            p.node.quaternion.identity();
        }
        b.animation.forEach(({p,pos}) => p.node.position.copy(pos));
        b.root.updateWorldMatrix(true,true);
        const bounds = new Box3();
        for (const mesh of this.targets) {
            if (mesh.isInstancedMesh && !mesh.boundingBox) mesh.computeBoundingBox();
            if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
            bounds.union((mesh.boundingBox ?? mesh.geometry.boundingBox).clone().applyMatrix4(mesh.matrixWorld));
        }
        b.parts.forEach((p,i) => p.node.position.copy(current[i]));
        b.root.updateWorldMatrix(true,true);
        this.bounds = bounds;
        this.chassis = exterior;
        if (!this.chassis) this.opening = 1;
        this.frame();
        this.hover = this.lit = undefined;
        this.highlight(null);
        b.dirty();
    }

    advance(elapsed, immediate) {
        const b = this.bench;
        if (!b.animation) return;
        if (!this.chassis) {
            b.advanceLayout(immediate ? 1 : 1 - Math.exp(-elapsed / 103));
            return;
        }
        // Reverse the same path for assembly. Slide the deck clear before lifting the board.
        const target = this.level ? 1 : 0;
        const step = immediate ? 1 : elapsed / 860;
        this.opening += clamp(target - this.opening, -step, step);
        const phase = (start, end) => {
            const t = clamp((this.opening - start) / (end - start), 0, 1);
            return t * t * (3 - 2 * t);
        };
        for (const part of b.parts) {
            const pos = part.node.position.copy(part.home);
            if (part.parent !== b.tray) continue;
            if (part.id === "deck" || part.id === "display") {
                // Lift the lip above the sockets before moving sideways.
                pos.y += .72 * (phase(0, .12) - phase(.42, .54));
                pos.addScaledVector(part.offset, phase(.12, .42));
            } else {
                const lift = part.id === "cooler" ? phase(0.47, 0.71) : phase(0.71, 0.93);
                pos.y += part.offset.y * lift;
                const slide = part.id === "cooler" ? phase(0.64, 0.94) : phase(0.92, 1);
                pos.x += part.offset.x * slide;
                pos.z += part.offset.z * slide;
            }
        }
        if (this.opening === target) {
            b.animation = null;
            // The lid and shell completely occlude these assemblies when closed.
            if (!this.level) {
                for (const mesh of this.visuals) {
                    const owner = mesh.userData.inspectionOwner;
                    if ((b.inBranch(owner, b.board) && !owner.id.startsWith("io")) || b.inBranch(owner, b.battery) || b.inBranch(owner, b.cooler))
                        mesh.visible = false;
                }
                this.targets = this.targets.filter(mesh => mesh.visible);
            }
        }
        b.dirty();
    }

    frame() {
        const scene = this.scene;
        // Fit from a repeatable angle even after an orbit, including portrait viewports.
        const stacked = this.level && /^(cpu|ram|dram[0-9]+|ssd|nand|battery|laminate)$/.test(this.level.id);
        const direction = stacked ? new Vector3(1, 2.65, 8)
            : this.level && this.level.id !== "display"
            ? new Vector3(0.75, 9, 5.6)
            : new Vector3(4.2, 4.1, 8.6);
        direction.normalize();
        const right = new Vector3().crossVectors(scene.camera.up, direction).normalize();
        const up = new Vector3().crossVectors(direction,right);
        const center = this.bounds.getCenter(new Vector3());
        const halfHeight = Math.tan(scene.camera.fov * Math.PI / 360);
        const margin = scene.camera.aspect < 0.8 ? 1.13 : scene.height < 500 ? 1.9 : stacked ? 1.59 : 1.49;
        let distance = 0.45;
        for (const x of [this.bounds.min.x,this.bounds.max.x])
            for (const y of [this.bounds.min.y,this.bounds.max.y])
                for (const z of [this.bounds.min.z,this.bounds.max.z]) {
                    const point = new Vector3(x,y,z).sub(center);
                    const extent = Math.max(Math.abs(point.dot(up)), Math.abs(point.dot(right)) / scene.camera.aspect);
                    distance = Math.max(distance,point.dot(direction) + extent * margin / halfHeight);
                }
        this.fitDistance = distance;
        scene.frameView(center,distance,direction);
    }

    zoom(distance) {
        this.scene.frameView(this.scene.focus,clamp(distance,this.fitDistance * 0.34,this.fitDistance * 2.4));
    }
}
