import { BoxGeometry, BufferGeometry, EdgesGeometry, LineBasicMaterial, LineSegments, Vector3 } from "./vendor/three/build/three.module.min.js";
import { INTENT } from "./settings.mjs";

export class Service {
    constructor(view) {
        this.view = view;
        this.bench = view.bench;
        this.scene = view.scene;
        this.panel = this.bench.parts.find(part => part.id === "panel");
        this.removed = new Map();
        this.guide = new LineSegments(new EdgesGeometry(new BoxGeometry()),
            new LineBasicMaterial({color:0x9ae1d8, depthTest:false, transparent:true, opacity:.75}));
        this.guide.visible = false;
        this.guide.renderOrder = 3;
        this.bench.root.add(this.guide);
        this.links = new LineSegments(new BufferGeometry(),new LineBasicMaterial({
            color:0x8fc9c1, transparent:true, opacity:.72, depthTest:false,
        }));
        this.links.visible = false;
        this.links.frustumCulled = false;
        this.links.renderOrder = 2;
        this.bench.root.add(this.links);
        this.linkPoints = [new Vector3(),new Vector3(),new Vector3(),new Vector3()];
    }

    clear() {
        this.cancel();
        this.side = null;
        this.fault = null;
        this.mode = null;
        this.removed.clear();
        this.connections(null);
    }

    flip() {
        this.side = "bottom";
        this.mode = "study";
        this.view.level = this.bench.tray;
        this.view.selection = this.bench.cover;
        this.view.show();
    }

    inside() {
        const {tray, cover} = this.bench;
        this.side = "inside";
        this.removed.set(cover, cover.home.clone().add(new Vector3(6.22,.14,0)));
        this.view.path = [];
        this.view.level = tray;
        this.connections(null);
        this.view.selection = null;
        this.view.show();
    }

    setMode(mode) {
        if (this.fault && this.fault.kind === mode && !this.fault.checked) return;
        if (mode === "power" || mode === "heat") {
            this.inside();
            const part = mode === "power" ? this.bench.plug : this.bench.cooler;
            this.removed.set(part, part.home.clone().add(mode === "power"
                ? new Vector3(-.58,.60,.72) : new Vector3(.28,.65,-1.2)));
            this.fault = {kind:mode,part,checked:false,tested:false};
            this.view.selection = part;
            this.view.show();
        }
        this.mode = mode;
        this.connections(this.view.selection);
        this.view.highlight(null, true);
    }

    connections(part) {
        this.linkParts = [];
        this.links.visible = false;
        if (!part || this.mode !== "study") return;
        const routes = {
            cooler:["tim","radiator"], tim:["cooler","die"], cpu:["ram","vrm"],
            plug:["socket","battery"], battery:["plug"], ram:["cpu"], ssd:["cpu"],
            socket:["plug"], fan:["radiator"],
        };
        const targets = (routes[part.id] ?? []).map(id => this.bench.parts.find(p => p.id === id));
        this.linkParts = targets.filter(target => this.view.targets.some(
            mesh => mesh.userData.inspectionOwner === target)).map(target => [part,target]);
        this.updateConnections();
    }

    updateConnections() {
        const pairs = this.linkParts;
        if (!pairs?.length) return;
        this.links.visible = true;
        for (const [i,pair] of pairs.entries()) {
            for (const [j,part] of pair.entries()) {
                const point = part.body.getWorldPosition(this.linkPoints[i*2+j]);
                this.bench.root.worldToLocal(point);
            }
        }
        const pos = this.links.geometry.getAttribute("position");
        if (!pos) this.links.geometry.setFromPoints(this.linkPoints);
        else {
            this.linkPoints.forEach((p,i) => pos.setXYZ(i,p.x,p.y,p.z));
            pos.needsUpdate = true;
        }
        this.links.geometry.setDrawRange(0,2*pairs.length);
    }

    get status() {
        const fault = this.fault;
        if (!fault) return this.side === "bottom" ? "Крепёж освобождён в симуляции. Захвати крышку и отведи её в сторону." :
            this.mode === "seat" ? "Подведи снятую деталь к контуру и разожми пальцы." : "";
        if (fault.checked) return fault.kind === "power" ? "Симуляция · цепь питания замкнута." :
            "Симуляция · путь от кристалла к радиатору восстановлен.";
        if (!this.removed.has(fault.part)) return "Симуляция · деталь на месте. Запусти проверку.";
        if (fault.tested) return "Симуляция · проверка не пройдена. Верни подсвеченную деталь в гнездо.";
        return fault.kind === "power" ? "Симуляция · штекер батареи вышел из колодки питания." :
            "Симуляция · теплосъёмник не прижат к кристаллу.";
    }

    check() {
        if (!this.fault) return;
        this.fault.checked = !this.removed.has(this.fault.part);
        this.fault.tested = true;
        this.view.highlight(null, true);
    }

    visible(part) {
        return !["deck","display"].some(id => {
            for (let p = part; p; p = p.parent) if (p.id === id) return true;
            return false;
        });
    }

    get inChassis() {
        return Boolean(this.side && this.view.level === this.bench.tray);
    }

    position(part) {
        return this.removed.get(part) ?? part.home;
    }

    canMove(part) {
        if (!this.inChassis) return false;
        if (this.side === "bottom") return part === this.bench.cover;
        return [this.bench.cooler, this.bench.plug, this.bench.cover].includes(part);
    }

    action(part) {
        if (!this.view.level) return "flip";
        if (this.canMove(part)) return "move";
        if (this.inChassis && part === this.bench.board && !this.removed.has(this.bench.cooler)) return "board";
        const children = this.bench.parts.some(p => p.parent === part);
        return part !== this.view.level && children ? "open" : "select";
    }

    start(hand, hit, time) {
        const {part, contact} = hit;
        const action = this.action(part);
        const grip = {part, action, id:hand.id, side:hand.side, point:hand.point, marker:hand.point, time,
            pointer:hand.pointer, lastHand:hand.point, travel:0};
        this.grip = grip;
        if (action !== "move") return;
        this.scene.viewGoal = null;
        this.scene.stopOrbit();
        grip.position = part.node.position.clone();
        const world = part.node.getWorldPosition(new Vector3());
        grip.depth = this.scene.depth(contact);
        grip.offset = world.sub(this.scene.project(hand.point,grip.depth));
        // Retain the exact ray contact for a direct hit and a stable offset for near hits.
        grip.bias = {x:0, y:0};
        this.placeGuide(grip);
    }

    placeGuide(grip) {
        const {part} = grip;
        this.guide.position.copy(this.bench.root.worldToLocal(part.node.parent.localToWorld(part.home.clone())));
        this.guide.scale.set(...part.size);
        this.guide.visible = this.side === "inside";
        this.guide.material.color.setHex(0x91cacc);
    }

    cancel() {
        const grip = this.grip;
        if (grip?.action === "flip") this.closeLid(0);
        if (grip?.position) {
            grip.part.node.position.copy(grip.position);
            this.bench.dirty();
        }
        this.grip = null;
        this.guide.visible = false;
    }

    advance(hands, time) {
        const grip = this.grip;
        if (!grip) return null;
        let hand = hands.find(h => h.id === grip.id);
        const other = hands.length === 1 && hands[0];
        if (!hand && grip.paused && grip.side && other?.side === grip.side && other.closed && !other.edge &&
            Math.hypot(other.point.x-grip.lastHand.x,other.point.y-grip.lastHand.y) < .075) {
            grip.id = other.id;
            hand = other;
        }
        if ((!hand?.pointer || grip.paused) && time-grip.time > INTENT.lossMs) {
            this.cancel();
            return {type:"cancel"};
        }
        if (hand?.edge === "release") return this.finish(grip);
        if (!hand?.closed) {
            grip.paused = true;
            return {type:"paused", grip};
        }
        grip.time = time;
        grip.lastHand = hand.point;
        if (grip.paused) {
            if (grip.bias) {
                grip.bias.x = grip.marker.x - hand.point.x;
                grip.bias.y = grip.marker.y - hand.point.y;
            }
            if (!grip.position) grip.point = hand.point;
            grip.paused = false;
            return {type:"held", grip};
        }
        const dx = hand.point.x-grip.point.x, dy = hand.point.y-grip.point.y;
        const pixels = Math.hypot(dx*this.scene.width, dy*this.scene.height);
        if (!grip.position) {
            grip.travel = Math.max(grip.travel, pixels);
            if (grip.action === "flip") this.closeLid(Math.min(1,pixels/this.pullDistance));
            grip.marker = hand.point;
            return {type:"held", grip};
        }
        const point = {
            x: hand.point.x+grip.bias.x,
            y: hand.point.y+grip.bias.y,
        };
        // Move the contact along the same viewing ray while clearing the mating surface.
        const lift = this.side === "inside" && !this.removed.has(grip.part)
            ? Math.min(.28, grip.travel*.0037) : 0;
        const world = this.scene.project(point, grip.depth + lift);
        grip.part.node.position.copy(grip.part.node.parent.worldToLocal(world.clone().add(grip.offset)));
        grip.marker = point;
        grip.travel = Math.max(grip.travel,pixels);
        const near = this.nearSeat(grip);
        this.guide.material.color.setHex(near ? 0x76f5af : 0x91cacc);
        this.bench.dirty();
        return {type:"held", grip};
    }

    get pullDistance() {
        return Math.max(19,Math.min(this.scene.width,this.scene.height)*.048);
    }

    closeLid(fraction) {
        this.panel.node.rotation.x = 1.77*fraction;
        this.bench.dirty();
    }

    nearSeat(grip) {
        const home = grip.part.node.parent.localToWorld(grip.part.home.clone());
        const desired = this.scene.screenPoint(home);
        const actual = this.scene.screenPoint(grip.part.node.getWorldPosition(new Vector3()));
        const gap = Math.hypot((desired.x-actual.x)*this.scene.width, (desired.y-actual.y)*this.scene.height);
        const lateral = grip.part.node.parent.localToWorld(grip.part.home.clone().add(new Vector3(grip.part.size[0]/2,0,0)));
        const size = Math.abs(this.scene.screenPoint(lateral).x-desired.x)*this.scene.width;
        return gap <= Math.max(24, Math.min(48, size*.55));
    }

    finish(grip) {
        this.grip = null;
        this.guide.visible = false;
        const pulled = grip.travel >= this.pullDistance;
        if (grip.action === "flip") {
            if (pulled) this.flip();
            else this.closeLid(0);
        }
        if (grip.action === "open" && pulled) this.view.open();
        if (grip.action === "board" && pulled) return {type:"blocked"};
        if (grip.action !== "move") return {type:"end"};
        const {part} = grip;
        if (!pulled) part.node.position.copy(grip.position);
        else if (this.side === "bottom") this.inside();
        else if (this.nearSeat(grip)) {
            if (part === this.bench.cover) {
                if (this.removed.size === 1) this.view.reset();
                else {
                    part.node.position.copy(grip.position);
                    this.bench.dirty();
                    return {type:"blocked"};
                }
            } else {
                this.removed.delete(part);
                part.node.position.copy(part.home);
            }
        } else {
            this.removed.set(part, part.node.position.clone());
            if (this.fault?.part === part) {
                this.fault.checked = false;
                this.fault.tested = false;
            }
            this.view.bounds.expandByObject(part.body);
        }
        this.bench.dirty();
        return {type:"end"};
    }

    marker(result) {
        const {grip} = result;
        return {
            id:grip.id, point:grip.marker, closed:true, holding:true, paused:result.type === "paused",
            progress:grip.position ? 0 : Math.min(1,grip.travel/this.pullDistance),
        };
    }
}
