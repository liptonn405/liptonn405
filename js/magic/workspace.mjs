import { GestureIntent } from "./intent.mjs";
import { GrabController } from "./grab.mjs";
import { Workbench } from "./workbench.mjs";
import { InputProfile } from "./profile.mjs";
import { INTENT } from "./settings.mjs";
import { clamp } from "./depth.mjs";
import { Vector3, Quaternion } from "./vendor/three/build/three.module.min.js";

const $ = (id) => document.getElementById(id);
const titles = {
    move: "Перемещение",
    inspect: "Осмотр",
    explode: "Разборка",
    assemble: "Сборка",
    thermal: "Тепловой сканер",
    xray: "Рентген",
    repair: "Учебная неисправность",
    signals: "Логические сигналы",
    measure: "Измерение",
};
const instructions = {
    explode: "Две руки на устройстве или ползунок меняют расстояние между деталями.",
    assemble: "Подведи модуль к его контуру и отпусти. Для мыши доступна сборка устройства целиком.",
    thermal: "Цвет показывает расчётную температуру при заданной нагрузке.",
    signals: "Импульсы показывают условные связи компонентов.",
    xray: "Полупрозрачная крышка открывает кристалл. Медный слой — сигналы, синий — питание.",
    measure: "Отметь две точки на поверхности. Расстояние измеряется в единицах модели.",
    repair: "Проверь виртуальное охлаждение, извлеки неисправный вентилятор и установи замену.",
};
const repairLabels = {
    fault: "Найден дефект вентилятора. Извлеки его из гнезда.",
    extracted: "Модуль извлечён. Выдай запасную деталь.",
    replacement: "Запасной вентилятор готов. Верни его в подсвеченное гнездо.",
    installed: "Модуль установлен. Запусти проверку.",
    passed: "Проверка пройдена. Виртуальная система запущена.",
};
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export class Workspace {
    constructor(scene, physics, on, notice) {
        this.scene = scene;
        this.stage = scene.stage;
        this.notice = notice;
        this.labelPosition = new Vector3();
        let storage;
        try {
            storage = window.localStorage;
        } catch {}
        this.profile = new InputProfile(document.querySelector("main.lab").dataset.profile, storage);
        this.intent = new GestureIntent();
        this.bench = new Workbench(scene, notice);
        this.physical = new GrabController(scene, physics);
        const projection = Object.create(scene);
        projection.hit = (point) => this.bench.hit(point);
        projection.near = (point, item) => this.bench.hit(point) === item;
        this.engineer = new GrabController(projection, this.bench);
        this.reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
        this.engineering = true;
        this.sceneMode(true);
        this.prefs = [...document.querySelectorAll("[data-pref]")];
        this.syncPrefs();
        for (const el of this.prefs)
            on(el, "change", () => {
                this.cancel();
                const p = this.profile.value,
                    key = el.dataset.pref;
                p[key] = el.type === "range" ? Number(el.value) : el.type === "checkbox" ? el.checked : el.value;
                this.profile.save();
            });
        on($("lab-mode"), "change", () => {
            this.cancel();
            this.sceneMode($("lab-mode").value === "engineering");
        });
        on($("tools"), "click", () => (this.menu ? this.closeMenu() : this.openMenu({ x: 0.5, y: 0.38 })));
        on($("tool-menu"), "click", (event) => {
            const tool = event.target.closest("[data-tool]")?.dataset.tool;
            if (tool) this.choose(tool);
        });
        on($("tool-back"), "click", () => this.back());
        on($("undo"), "click", () => this.undo());
        on($("view-reset"), "click", () => {
            this.cancel();
            scene.resetView(this.engineering);
        });
        on($("help"), "click", () => {
            $("tutorial").hidden = !$("tutorial").hidden;
        });
        on($("dismiss-help"), "click", () => {
            $("tutorial").hidden = true;
            this.profile.value.trained = true;
            this.profile.save();
        });
        $("tutorial").hidden = this.profile.value.trained;
        on($("forget"), "click", () => {
            this.cancel();
            this.profile.reset();
            this.syncPrefs();
            this.notice("Индивидуальные настройки удалены.");
        });
        on($("calibrate"), "click", () => {
            this.cancel();
            if (this.profile.samples) {
                this.notice(
                    this.profile.finish()
                        ? "Калибровка сохранена."
                        : "Недостаточно измерений. Включи камеру и повтори.",
                );
            } else {
                this.profile.start();
                this.notice(
                    "Покажи ведущую руку в центре, проведи до удобных границ и сведи пальцы. Затем нажми «Завершить».",
                );
            }
            $("calibrate").textContent = this.profile.samples ? "Завершить калибровку" : "Калибровка";
        });
        on($("spread"), "input", (e) => this.bench.layout(+e.target.value / 100));
        on($("assemble-steps"), "click", () => {
            this.bench.startAssembly(this.profile.value.smart);
            this.hud();
        });
        on($("assemble-all"), "click", () => {
            this.bench.record();
            this.bench.assemblyStep = null;
            this.bench.powered = false;
            this.bench.layout(0);
            this.hud();
            this.notice("Детали возвращаются в штатные гнёзда.");
        });
        on($("load"), "input", (e) => {
            this.bench.load = +e.target.value / 100;
        });
        on($("cooling"), "change", (e) => {
            this.bench.cooling = e.target.checked;
        });
        on($("pcb-layer"), "change", (e) => {
            this.bench.layer = e.target.value;
            this.bench.dirty();
        });
        on($("signal-route"), "change", (e) => {
            this.bench.route = e.target.value;
        });
        on($("pulse"), "click", () => {
            this.bench.running = !this.bench.running;
            $("pulse").textContent = this.bench.running ? "Пауза" : "Продолжить";
        });
        on($("repair-action"), "click", () => this.diagnose());
        on($("repair-reset"), "click", () => {
            this.bench.record();
            this.bench.repair = null;
            this.bench.layout(0);
            this.hud();
        });
        on($("inspect-inside"), "click", () => {
            const b = this.bench,
                selected = b.selected;
            this.choose("explode", selected === b.lid ? b.cpu : selected);
        });
        on($("turn-screw"), "click", () => this.bench.unlockScrew());
        on($("seat-fan"), "click", () => {
            const b = this.bench,
                p = b.fan,
                delta = p.node.position.clone().sub(p.home);
            if (Math.hypot(delta.x, delta.z) > 0.3 || p.node.quaternion.angleTo(new Quaternion()) > 0.3) {
                this.notice("Сначала совмести вентилятор с контуром гнезда.");
                return;
            }
            b.record();
            p.node.position.y = p.home.y;
            b.snap(p);
            this.hud();
        });
        on(this.stage, "wheel", (e) => {
            if (e.target.closest("aside,button,select,input")) return;
            e.preventDefault();
            const grab = this.control.grab;
            if (grab) {
                if (grab.owners.includes("mouse")) {
                    grab.depth = clamp(grab.depth - e.deltaY * 0.005, -4, 5);
                    const rect = this.stage.getBoundingClientRect();
                    this.control.update(
                        [
                            {
                                id: "mouse",
                                point: {
                                    x: (e.clientX - rect.left) / rect.width,
                                    y: (e.clientY - rect.top) / rect.height,
                                },
                                closed: true,
                            },
                        ],
                        performance.now(),
                    );
                }
                return;
            }
            const dist = scene.camera.position.distanceTo(scene.focus);
            scene.frameView(scene.focus, clamp(dist * Math.exp(clamp(e.deltaY, -150, 150) * 0.002), 2.1, 29));
        });
        on(document, "keydown", (e) => {
            if (e.key === "Escape") {
                e.preventDefault();
                this.back();
            }
            if (e.key.toLowerCase() === "z" && (e.ctrlKey || e.metaKey) && this.engineering) {
                e.preventDefault();
                this.undo();
            }
        });
    }
    get control() {
        return this.engineering ? this.engineer : this.physical;
    }
    syncPrefs() {
        for (const el of this.prefs) {
            const value = this.profile.value[el.dataset.pref];
            if (el.type === "checkbox") el.checked = value;
            else el.value = value;
        }
    }
    sceneMode(engineering) {
        this.engineering = engineering;
        this.bench.root.visible = engineering;
        for (const mesh of this.scene.meshes) mesh.visible = !engineering;
        $("scene-title").textContent = engineering ? "Системная плата" : "Физический стенд";
        $("scene-mode").textContent = engineering ? "Схематическая модель" : "Свободный телекинез";
        $("tools").hidden = $("undo").hidden = !engineering;
        $("part-label").hidden = true;
        this.scene.resetView(engineering);
        this.hud();
    }
    diagnose() {
        const b = this.bench;
        b.record();
        if (!b.repair) {
            b.repair = "fault";
            b.selected = b.fan;
        } else if (b.repair === "extracted") {
            b.repair = "replacement";
            b.fan.node.quaternion.identity();
            b.fan.node.scale.setScalar(1);
        } else if (b.repair === "installed") b.repair = "passed";
        b.dirty();
        this.hud();
        this.notice(repairLabels[b.repair]);
    }
    cancel() {
        if (this.mouseTurn) this.bench.release();
        this.scene.stopOrbit();
        this.control.cancel();
        this.orbit = null;
        this.intent.reset();
        this.spreadGesture = null;
        this.mouseTurn = null;
        this.closeMenu();
    }
    undo() {
        this.cancel();
        this.bench.undo();
        this.hud();
    }
    back() {
        if (this.menu) {
            this.closeMenu();
            return;
        }
        if (this.control.grab && this.engineering) {
            this.undo();
            return;
        }
        this.cancel();
        if (this.engineering) this.choose("move");
    }
    choose(tool, branch = null) {
        this.cancel();
        this.bench.setTool(tool, this.profile.value.smart, branch);
        this.intent.cooldown(performance.now());
        this.hud();
    }
    hud() {
        const b = this.bench,
            tool = b.tool,
            hud = $("tool-hud");
        hud.hidden = !this.engineering || tool === "move";
        if (hud.hidden) return;
        const path = [];
        for (let item = b.selected; item; item = item.parent) path.unshift(item.name);
        $("tool-title").textContent = titles[tool] + (tool === "inspect" ? " · " + path.join(" / ") : "");
        $("turn-screw").hidden = !(b.selected === b.fastener || b.selected === b.fan);
        $("seat-fan").hidden = b.repair !== "replacement";
        $("inspect-inside").hidden = !b.parts.some((p) => p.parent === b.selected) && b.selected !== b.lid;
        $("tool-info").textContent =
            tool === "inspect"
                ? b.selected.name + " · " + b.selected.info
                : tool === "repair" && b.repair
                  ? repairLabels[b.repair]
                  : instructions[tool];
        if (tool === "assemble" && b.nextPart)
            $("tool-info").textContent = "Установи модуль «" + b.nextPart.name + "» в подсвеченное гнездо.";
        if (tool === "assemble" && b.powered)
            $("tool-info").textContent = "Сборка завершена. Условное питание включено.";
        for (const panel of hud.querySelectorAll("[data-panel]")) panel.hidden = panel.dataset.panel !== tool;
        $("repair-action").textContent = b.repair === "extracted" ? "Выдать замену" : "Проверить модель";
        $("spread").value = Math.round(b.opening * 100);
    }
    openMenu(point) {
        if (!this.engineering || this.control.grab) return;
        this.closeMenu();
        const el = $("tool-menu");
        el.hidden = false;
        this.menu = true;
        const w = this.stage.clientWidth,
            h = this.stage.clientHeight,
            mw = el.offsetWidth,
            mh = el.offsetHeight;
        const x = point.x * w,
            y = point.y * h;
        el.style.left = clamp(x + (x < w / 2 ? 18 : -mw - 18), 4, w - mw - 4) + "px";
        el.style.top = clamp(y - mh / 2, 4, h - mh - 4) + "px";
        $("tools").setAttribute("aria-expanded", "true");
        el.querySelector('[data-tool="inspect"]').disabled = !this.bench.selected;
        this.menuOpened = performance.now();
        this.menuAway = null;
        this.intent.reset();
        this.scene.viewGoal = null;
    }
    closeMenu() {
        this.menu = false;
        $("tool-menu").hidden = true;
        $("tools").setAttribute("aria-expanded", "false");
        this.aim?.el.classList.remove("aimed");
        this.aim = null;
    }
    handElement(point) {
        const r = this.stage.getBoundingClientRect();
        return document.elementFromPoint(r.left + point.x * r.width, r.top + point.y * r.height);
    }
    consumeUI(hand, time) {
        const el = this.handElement(hand.point)?.closest(
            "#tool-menu button,#tool-hud button,#tool-hud input,#tool-hud select",
        );
        if (el !== this.aim?.el) {
            this.aim?.el.classList.remove("aimed");
            this.aim = el ? { el, since: time } : null;
            el?.classList.add("aimed");
        }
        if (el && this.aim)
            el.style.setProperty(
                "--dwell",
                Math.round(clamp((time - this.aim.since) / INTENT.menuDwellMs, 0, 1) * 100) + "%",
            );
        if (el && this.aim && time - this.aim.since > INTENT.menuDwellMs && hand.edge === "pinch") {
            if (el.type === "range") {
                const r = el.getBoundingClientRect(),
                    s = this.stage.getBoundingClientRect();
                el.value =
                    +el.min + clamp((s.left + hand.point.x * s.width - r.left) / r.width, 0, 1) * (el.max - el.min);
                el.dispatchEvent(new Event("input"));
            } else if (el.tagName === "SELECT") {
                el.selectedIndex = (el.selectedIndex + 1) % el.options.length;
                el.dispatchEvent(new Event("change"));
            } else el.click();
            return true;
        }
        if (this.menu && !el) {
            this.menuAway ??= time;
            if (time - this.menuAway > 1800) {
                this.closeMenu();
                this.intent.cooldown(time);
                return true;
            }
        } else this.menuAway = null;
        if (this.menu && !el && hand.edge === "pinch" && time - this.menuOpened > 350) this.closeMenu();
        return Boolean(el || this.menu || this.handElement(hand.point)?.closest("#tool-hud"));
    }
    input(hands, time, fromCamera) {
        const c = this.control,
            b = this.bench,
            p = this.profile;
        if (fromCamera) {
            hands = hands
                .filter((h) => h.reliable)
                .map((h) => {
                    if (p.samples) p.sample(h);
                    return { ...h, point: p.map(h.point) };
                });
            if (p.leading) hands.sort((a, b) => Number(b.side === p.leading) - Number(a.side === p.leading));
        }
        const h = hands.find((hand) => hand.edge === "pinch") ?? hands[0];
        if (fromCamera && h && !c.grab && !this.orbit && !this.menu) {
            p.observe(h, time);
            c.tuning = p.tuning();
        }
        if (p.samples && fromCamera) {
            c.update([], time);
            return;
        }
        if (h && fromCamera && !c.grab && !this.orbit && !this.spreadGesture && this.consumeUI(h, time)) {
            c.update(
                hands.map((a) => ({ ...a, edge: null })),
                time,
            );
            c.state = "menu";
            return;
        }
        if (this.menu) {
            if (!h && time - this.menuOpened > 900) this.closeMenu();
            return;
        }
        if (!h) {
            this.intent.reset();
            this.orbit = null;
        }
        if (this.orbit) {
            const owner = hands.find((a) => a.id === this.orbit.id);
            if (!owner?.closed) {
                this.orbit = null;
            } else {
                const previous = this.orbit.point,
                    moved = distance(owner.point, previous);
                if (
                    this.orbit.active ||
                    (moved > INTENT.orbitTravel && time - this.orbit.time > INTENT.orbitDelayMs)
                ) {
                    if (
                        !this.orbit.active &&
                        (this.engineering ? b.hit(previous, false) : this.scene.hit(previous))
                    ) {
                        this.orbit = null;
                        return;
                    }
                    this.scene.queueOrbit(owner.point.x - previous.x, owner.point.y - previous.y);
                    this.orbit.point = owner.point;
                    this.orbit.active = true;
                }
                c.state = "orbit";
                c.markers = [{ ...owner, holding: true }];
                return;
            }
        }
        const hit =
            h?.edge === "pinch" && !c.grab && !this.spreadGesture
                ? this.engineering
                    ? b.hit(h.point)
                    : this.scene.hit(h.point)
                : null;
        if (h && !c.grab && !this.spreadGesture && h.edge === "pinch") {
            this.intent.reset();
            if (this.engineering && b.tool === "measure") {
                b.measure(h.point);
                return;
            }
            if (!hit) {
                this.orbit = { id: h.id, point: h.point, time };
                this.scene.viewGoal = null;
                return;
            }
            this.scene.viewGoal = null;
            this.scene.stopOrbit();
            p.confirm(h);
        }
        if (this.engineering && !c.grab && !this.spreadGesture && fromCamera) {
            const command = this.intent.neutral(h, time, b.tool !== "move");
            if (command === "menu") {
                this.openMenu(h.point);
                return;
            }
            if (command === "back") {
                this.back();
                return;
            }
        }
        // In layout mode both hands address the assembly instead of scaling a single module.
        if (this.engineering && b.tool === "explode" && (this.spreadGesture || c.grab)) {
            if (!this.spreadGesture) {
                const first = hands.find((a) => c.grab.owners.includes(a.id));
                const second = hands.find((a) => a.edge === "pinch" && a.id !== first?.id && b.hit(a.point));
                if (first?.closed && second) {
                    this.spreadGesture = {
                        part: c.grab.item,
                        ids: [first.id, second.id],
                        span: distance(first.point, second.point),
                        opening: b.opening,
                    };
                    c.cancel();
                    b.record();
                }
            }
            if (this.spreadGesture) {
                const pair = this.spreadGesture.ids.map((id) => hands.find((a) => a.id === id));
                if (pair.every((a) => a?.closed)) {
                    b.layout(
                        this.spreadGesture.opening +
                            (distance(pair[0].point, pair[1].point) - this.spreadGesture.span) * 2.5,
                        false,
                    );
                    $("spread").value = Math.round(b.opening * 100);
                    c.state = "layout";
                    c.markers = pair.map((a) => ({ ...a, holding: true }));
                    return;
                }
                const part = this.spreadGesture.part;
                this.spreadGesture = null;
                const remaining = pair.find((a) => a?.closed);
                if (remaining && pair.some((a) => a?.edge === "release")) c.begin(part, remaining, time);
            }
        }
        const previous = c.grab,
            owner = hands.find((a) => previous?.owners.includes(a.id));
        if (this.engineering && this.intent.lock(owner, time)) {
            c.cancel();
            this.notice("Поза зафиксирована.");
            return;
        }
        if (
            this.engineering &&
            b.held &&
            fromCamera &&
            previous?.owners.length === 1 &&
            owner?.closed &&
            c.state !== "tracking_lost"
        ) {
            // Integrate small deltas from a fixed grip; changing gain cannot move a stationary part.
            const grip = previous.precision;
            if (grip && grip.id === owner.id && !hands.some((h) => h.id !== owner.id && h.edge === "pinch")) {
                const dt = clamp(time - grip.time, 1, 160);
                const speed = (distance(owner.point, grip.raw) * 1000) / dt;
                const gain =
                    INTENT.precisionGain + (1 - INTENT.precisionGain) * clamp(speed / INTENT.precisionSpeed, 0, 1);
                const point = {
                    x: grip.point.x + (owner.point.x - grip.raw.x) * gain,
                    y: grip.point.y + (owner.point.y - grip.raw.y) * gain,
                };
                previous.precision = { id: owner.id, raw: owner.point, point, time };
                hands = hands.map((h) => (h === owner ? { ...h, point } : h));
            } else previous.precision = { id: owner.id, raw: owner.point, point: owner.point, time };
        } else if (previous) previous.precision = null;
        c.update(hands, time);
        if (this.intent.palm && !c.grab) {
            const marker = c.markers.find((m) => m.id === this.intent.palm.id);
            if (marker) marker.progress = clamp((time - this.intent.palm.time) / INTENT.openPalmMs, 0, 1);
        }
        if (this.engineering && b.hover !== c.hover) {
            b.hover = c.hover;
            b.dirty();
        }
        if (previous && !c.grab) {
            this.intent.cooldown(time);
            if (this.engineering && owner?.edge === "release" && ["assemble", "repair"].includes(b.tool))
                b.snap(previous.item);
            this.hud();
        }
    }
    render(time, elapsed) {
        this.bench.effects = this.profile.value.effects && !this.reducedMotion;
        this.scene.effects = this.profile.value.effects && !this.reducedMotion;
        this.scene.stepView(this.reducedMotion ? 5000 : elapsed);
        if (!this.engineering) return;
        this.bench.tick(elapsed);
        const label = $("part-label"),
            b = this.bench,
            part = b.held || b.hover || (b.tool === "inspect" ? b.selected : null);
        label.hidden = !part || this.menu;
        if (!label.hidden) {
            const q = part.node.getWorldPosition(this.labelPosition).project(this.scene.camera);
            const txt = part.name + (b.tool === "thermal" ? " · " + Math.round(part.temp) + "°" : "");
            if (label.textContent !== txt) label.textContent = txt;
            label.style.left =
                clamp((q.x * 0.5 + 0.5) * this.scene.width + 13, 4, this.scene.width - label.offsetWidth - 5) +
                "px";
            label.style.top = clamp((0.5 - q.y * 0.5) * this.scene.height - 25, 5, this.scene.height - 26) + "px";
        }
    }
    mouseRotate(hand) {
        const b = this.bench;
        if (!this.mouseTurn) {
            if (!b.inspectState) {
                const target = b.hit(hand.point);
                if (!target) return;
                b.selected = target;
            }
            this.mouseTurn = { point: hand.point, rot: b.pose(b.selected).rotation };
            b.grab(b.selected);
        }
        const turn = this.mouseTurn,
            pose = b.pose(b.selected);
        pose.rotation
            .copy(new Quaternion().setFromAxisAngle(this.scene.up, (hand.point.x - turn.point.x) * 5))
            .multiply(new Quaternion().setFromAxisAngle(this.scene.right, (hand.point.y - turn.point.y) * 5))
            .multiply(turn.rot);
        b.setTarget(pose);
    }
}
