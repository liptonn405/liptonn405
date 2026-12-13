import { Inspection } from "./inspection.mjs";
import { GestureIntent, InspectionGesture } from "./intent.mjs";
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
    explode: "Ползунок меняет расстояние между деталями.",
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
        this.inspection = new Inspection(this.bench);
        this.handView = new InspectionGesture();
        this.guided = true;
        this.physical = new GrabController(scene, physics);
        const projection = Object.create(scene);
        projection.renderedPose = item => this.bench.pose(item);
        projection.hit = point => this.bench.hit(point, false);
        projection.contact = (point, item) => this.bench.contact(point, item);
        projection.near = (point, item) => this.bench.hit(point) === item;
        this.engineer = new GrabController(projection, this.bench);
        const motion = matchMedia("(prefers-reduced-motion: reduce)");
        this.reducedMotion = motion.matches;
        on(motion, "change", () => { this.reducedMotion = motion.matches; });
        this.engineering = true;
        this.sceneMode(true);
        this.scene.stepView(5000);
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
            if (!this.guided) this.choose("move");
            this.sceneMode($("lab-mode").value === "engineering");
            this.stage.focus({preventScroll: true});
        });
        on($("open-part"), "click", () => this.navigate("open"));
        on($("step-back"), "click", () => this.navigate("back"));
        on($("part-choice"), "change", e => this.selectPart(this.inspection.choices.find(p => p.id === e.target.value)));
        on($("tools"), "click", () => (this.menu ? this.closeMenu() : this.openMenu({ x: 0.5, y: 0.38 })));
        on($("tool-menu"), "click", (event) => {
            const tool = event.target.closest("[data-tool]")?.dataset.tool;
            if (tool === "more") this.openMenu({x:.5,y:.45},true);
            else if (tool?.startsWith("lab-")) this.guidedMode(tool.slice(4));
            else if (tool === "move" && this.guided) this.closeMenu();
            else if (tool) this.choose(tool);
        });
        on($("verify-fault"), "click", () => {
            this.inspection.service.check();
            this.refreshNavigation();
        });
        on($("tool-back"), "click", () => this.back());
        on($("undo"), "click", () => this.undo());
        on($("view-reset"), "click", () => {
            this.cancel();
            if (this.engineering && this.guided) this.inspection.frame();
            else scene.resetView(this.engineering);
        });
        on($("help"), "click", () => {
            $("tutorial").hidden = !$("tutorial").hidden;
            $("help").setAttribute("aria-expanded", String(!$("tutorial").hidden));
            if (!$("tutorial").hidden) $("dismiss-help").focus();
        });
        on($("dismiss-help"), "click", () => {
            $("tutorial").hidden = true;
            $("help").setAttribute("aria-expanded", "false");
            $("help").focus();
            this.profile.value.trained = true;
            this.profile.save();
        });
        $("tutorial").hidden = true;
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
            if (this.engineering && this.guided) {
                const distance = (scene.viewGoal?.position ?? scene.camera.position).distanceTo(scene.focus);
                this.inspection.zoom(distance * Math.exp(clamp(e.deltaY,-150,150)*0.002));
                return;
            }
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
            if (e.target === this.stage && this.engineering && this.guided) {
                if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                    e.preventDefault();
                    this.scene.queueOrbit(0, e.key === "ArrowUp" ? 0.05 : -0.05);
                    return;
                }
                if (e.shiftKey && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
                    e.preventDefault();
                    this.scene.queueOrbit(e.key === "ArrowRight" ? 0.05 : -0.05, 0);
                    return;
                }
                const choices = this.inspection.choices;
                const delta = {ArrowRight:1, ArrowLeft:-1}[e.key];
                if (delta) {
                    e.preventDefault();
                    const index = choices.indexOf(this.inspection.selection);
                    const start = index < 0 && delta < 0 ? 0 : index;
                    this.control.hover = null;
                    this.selectPart(choices[(start + delta + choices.length) % choices.length]);
                    return;
                }
                if (e.key === "Enter") { e.preventDefault(); this.navigate("open"); return; }
                if (["+", "=", "-"].includes(e.key)) {
                    e.preventDefault();
                    this.inspection.zoom(scene.camera.position.distanceTo(scene.focus)*(e.key === "-" ? 1.2 : 1/1.2));
                    return;
                }
                if (e.key.toLowerCase() === "r") { e.preventDefault(); $("lab-reset").click(); return; }
            }
            if (e.key === "Escape") {
                e.preventDefault();
                if (!$("tutorial").hidden) $("dismiss-help").click();
                else this.back();
            }
            if (!this.guided && e.key.toLowerCase() === "z" && (e.ctrlKey || e.metaKey) && this.engineering) {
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
        $("pinch-hint").textContent = engineering ? "Щипок · выбор" : "Щипок · захват";
        $("drag-hint").textContent = engineering ? "Тяни · разбор" : "Вести · перенос";
        $("drag-icon").textContent = engineering ? "⟳" : "✥";
        this.bench.root.visible = engineering;
        for (const mesh of this.scene.meshes) mesh.visible = !engineering;
        $("scene-title").textContent = engineering ? "Системная плата" : "Физический стенд";
        $("scene-mode").textContent = engineering ? "Схематическая модель" : "Свободный телекинез";
        $("tools").hidden = $("undo").hidden = !engineering;
        $("part-label").hidden = true;
        this.scene.resetView(engineering);
        this.scene.guides.forEach(o => o.visible = !engineering);
        this.scene.floor.material = engineering ? this.scene.shadowSurface : this.scene.floorSurface;
        this.scene.world.fog.density = engineering ? 0.012 : 0.038;
        if (engineering && this.guided) this.inspection.show();
        this.refreshNavigation();
        this.hud();
    }
    selectPart(part) {
        this.inspection.selection = part ?? null;
        this.inspection.highlight(this.control.hover);
        this.inspection.service.connections(part);
        this.refreshNavigation();
    }
    navigate(action) {
        this.cancel();
        this.inspection[action]();
        this.stage.focus({preventScroll: true});
        this.refreshNavigation();
    }
    refreshNavigation() {
        const view = this.inspection;
        const active = this.engineering && this.guided;
        $("navigation").hidden = !active;
        $("tools").hidden = !active;
        $("undo").hidden = !this.engineering || this.guided;
        $("part-label").hidden = true;
        if (!active) return;
        const service = view.service;
        const dragHint = !view.level ? "Тяни · переворот"
            : service.inChassis && service.side === "bottom" ? "Тяни · снять крышку"
            : service.inChassis && service.mode === "seat" ? "Тяни к контуру" : "Тяни · разбор";
        $("drag-hint").textContent = dragHint;
        $("verify-fault").hidden = !service.fault || !service.inChassis;
        $("verify-fault").textContent = service.fault?.checked ? "Проверено" : "Проверить";
        $("scene-title").textContent = view.level === this.bench.tray ? "Корпус" : view.level?.name ?? "Ноутбук";
        $("open-part").hidden = !view.canOpen;
        $("open-part").textContent = !view.level ? "Разобрать ноутбук" : view.target === this.bench.board ? "Изучить плату" : "Развести слои";
        $("step-back").hidden = !view.level || (service.inChassis && service.side === "inside");
        $("step-back").textContent = service.side === "bottom" ? "Назад" : view.level === this.bench.tray ? "Собрать" : "← Назад";
        const choice = $("part-choice");
        choice.hidden = !view.level;
        choice.replaceChildren(new Option("Выбрать деталь", ""), ...view.choices.map(p => new Option(view.title(p), p.id)));
        choice.value = view.selection?.id ?? "";
        const text = view.selection && (view.level ? view.selection.info : "Захвати ноутбук и потяни, чтобы перевернуть. Нижняя крышка откроет доступ к плате.");
        $("selection-info").textContent = (service.inChassis && service.status) || text || "";
        if (view.level === this.bench.cpu || view.level?.id === "die")
            $("selection-info").textContent = "Учебное увеличение · " + ($("selection-info").textContent || "разрез припаянного чипа");
    }
    aimAction(hands, hand, time) {
        const c = this.control;
        const idle = !c.grab && !this.inspection.service.grip && !this.orbit && !this.handView.drag && !this.handView.pair && !this.menu;
        const button = idle && hand && hands.filter(h => h.closed).length < 2
            ? this.handElement(hand.point)?.closest("#lab-mode, #lab-reset, #navigation button, #part-choice")
            : null;
        if (!button && !this.action) return false;
        if (this.action?.button !== button || this.action?.id !== hand?.id ||
            (this.action && time - this.action.last > INTENT.sampleGapMs)) {
            this.action?.button.classList.remove("aimed");
            this.action = button ? {button, id: hand.id, start: time, last: time} : null;
            $("aim-hint").textContent = button ? "Заполни кольцо" : "Навести";
            button?.classList.add("aimed");
        }
        if (!button) return false;
        this.action.last = time;
        const dwell = ["lab-mode", "lab-reset", "step-back"].includes(button.id) ? 260 : 125;
        const progress = clamp((time - this.action.start) / dwell, 0, 1);
        c.hover = null;
        c.state = "menu";
        if (this.engineering && this.guided) this.inspection.highlight(null);
        c.markers = hands.map(h => ({...h, holding: false, progress: h.id === hand.id ? progress : 0}));
        if (progress === 1 && hand.edge === "pinch") {
            if (button.id === "lab-mode") {
                button.value = this.engineering ? "physics" : "engineering";
                button.dispatchEvent(new Event("change"));
            } else if (button.id === "part-choice") {
                const items = this.inspection.choices;
                this.selectPart(items[(items.indexOf(this.inspection.selection) + 1) % items.length]);
            } else button.click();
        }
        return true;
    }
    guidedInput(hands, time, fromCamera) {
        const view = this.inspection;
        const service = view.service;
        const control = this.control;
        const edge = hands.find(h => h.edge === "pinch");
        const hand = edge ?? hands[0];
        if (service.grip) {
            const event = service.advance(hands, time);
            if (event?.grip) {
                control.markers = fromCamera ? [service.marker(event)] : [];
                const state = event.type === "paused" ? "tracking_lost" : "grab_one";
                if (state !== control.state) view.highlight(null,true);
                control.state = state;
                return;
            }
            control.state = "idle";
            control.markers = [];
            view.highlight(null,true);
            if (event?.type === "blocked") this.notice(view.selection === this.bench.cover
                ? "Верни компоненты перед установкой крышки." : "Сними теплосъёмник перед осмотром процессора.");
            this.intent.cooldown(time);
            this.refreshNavigation();
            return;
        }
        if (fromCamera && !this.handView.drag && !this.handView.pair && hand?.pose === "palm") {
            const cmd = this.intent.neutral(hand,time,Boolean(view.path.length || service.side === "bottom"));
            if (cmd === "menu") { this.openMenu(hand.point); return; }
            if (cmd === "back") { this.navigate("back"); return; }
        } else this.intent.reset();
        const hit = hand && !this.handView.drag && !this.handView.pair ? view.pick(hand.point,true) : null;
        if (edge && hit && hands.filter(h => h.closed).length === 1) {
            this.scene.stopOrbit();
            this.selectPart(hit.part);
            service.start(edge, hit, time);
            if (fromCamera) this.profile.confirm(edge);
            control.state = "grab_one";
            control.markers = fromCamera ? [service.marker({grip:service.grip})] : [];
            view.highlight(hit.part,true);
            return;
        }
        const gesture = this.handView.update(hands,time,this.scene.camera.aspect,
            this.scene.camera.position.distanceTo(this.scene.focus));
        if (gesture?.type === "select" && !fromCamera) this.selectPart(null);
        if (gesture?.type === "rotate") this.scene.queueOrbit(gesture.dx, gesture.dy);
        if (gesture?.type === "zoom") view.zoom(gesture.distance);
        control.hover = hit?.part ?? null;
        view.highlight(control.hover);
        if (this.handView.lostAt != null) {
            control.markers = control.markers.map(m => ({...m, paused: true}));
        } else control.markers = fromCamera ? hands.map(h => ({...h, holding: h.closed})) : [];
        if (this.intent.palm && control.markers.length)
            control.markers[0].progress = clamp((time - this.intent.palm.time) / INTENT.openPalmMs,0,1);
        if (this.handView.lostAt != null) control.state = "tracking_lost";
        else if (this.handView.pair) control.state = "grab_two";
        else if (this.handView.drag?.active) control.state = "orbit";
        else control.state = control.hover ? "hover" : "idle";
    }

    guidedMode(mode) {
        this.cancel();
        this.inspection.service.setMode(mode);
        this.refreshNavigation();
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
        this.handView.reset();
        this.inspection.service.cancel();
        if (this.guided && this.engineering) this.inspection.highlight(null);
        this.action?.button.classList.remove("aimed");
        this.action = null;
        $("aim-hint").textContent = "Навести";
        this.control.cancel();
        this.orbit = null;
        this.intent.reset();
        this.mouseTurn = null;
        this.closeMenu();
    }
    undo() {
        this.cancel();
        this.bench.undo();
        if (this.bench.tool === "move") this.choose("move");
        else this.hud();
    }
    back() {
        if (this.menu) {
            this.closeMenu();
            return;
        }
        if (this.engineering && this.guided) { this.navigate("back"); return; }
        if (this.control.grab && this.engineering) {
            this.undo();
            return;
        }
        this.cancel();
        if (this.engineering) this.choose("move");
    }
    choose(tool, branch = null) {
        this.cancel();
        if (this.guided && tool !== "move") {
            this.guided = false;
            this.bench.selected = this.inspection.selection ?? this.bench.board;
            this.bench.root.scale.setScalar(1);
            this.bench.screen.scale.y = 1;
            this.bench.root.position.y = 0;
            this.scene.floor.visible = true;
            this.scene.orbitRange = null;
            this.inspection.service.connections(null);
            this.bench.layout(0,false);
            this.bench.hover = null;
            this.bench.opening = 0;
        }
        if (this.bench.tool !== "move") this.notice("");
        this.bench.setTool(tool, this.profile.value.smart, branch);
        $("pinch-hint").textContent = tool === "move" ? "Щипок · выбор" : tool === "measure" ? "Щипок · точка" : "Щипок · захват";
        $("drag-hint").textContent = tool === "move" ? "Вести · поворот" : "Вести · перенос";
        if (tool === "move") {
            this.guided = true;
            const b = this.bench;
            b.repair = b.assemblyStep = b.hover = null;
            b.powered = b.success.visible = false;
            b.undoStack.length = 0;
            b.tick(0);
            this.inspection.show();
        }
        this.refreshNavigation();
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
    openMenu(point, advanced = !this.guided) {
        if (!this.engineering || this.control.grab) return;
        this.closeMenu();
        const el = $("tool-menu");
        for (const button of el.querySelectorAll("[data-tool]")) {
            button.hidden = !advanced
                ? !(button.dataset.tool.startsWith("lab-") || ["move","more"].includes(button.dataset.tool))
                : button.dataset.tool.startsWith("lab-") || button.dataset.tool === "more";
        }
        el.dataset.list = String(!advanced);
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
                .filter((h) => h.reliable && !h.estimated)
                .map((h) => {
                    if (p.samples) p.sample(h);
                    return { ...h, point: p.map(h.point) };
                });
            if (p.leading) hands.sort((a, b) => Number(b.side === p.leading) - Number(a.side === p.leading));
        }
        const h = hands.find((hand) => hand.edge === "pinch") ?? hands[0];
        if (fromCamera && h && !c.grab && !this.inspection.service.grip && !this.orbit && !this.menu) {
            p.observe(h, time);
            c.tuning = p.tuning();
        }
        if (p.samples && fromCamera) {
            c.update([], time);
            return;
        }
        if (fromCamera && this.aimAction(hands, h, time)) return;
        if (this.engineering && this.guided && !this.menu) {
            this.guidedInput(hands,time,fromCamera);
            return;
        }
        if (h && fromCamera && !c.grab && !this.orbit && this.consumeUI(h, time)) {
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
            h?.edge === "pinch" && !c.grab
                ? this.engineering
                    ? b.hit(h.point, false)
                    : this.scene.hit(h.point)
                : null;
        if (h && !c.grab && h.edge === "pinch") {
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
        if (this.engineering && !c.grab && fromCamera) {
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
        const previous = c.grab,
            owner = hands.find((a) => previous?.owners.includes(a.id));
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
        if (this.guided) {
            this.inspection.advance(elapsed, this.reducedMotion);
            this.inspection.service.updateConnections();
        } else {
            this.bench.paused = this.control.state === "tracking_lost";
            if (this.reducedMotion && this.bench.animation) this.bench.advanceLayout(1);
            this.bench.tick(elapsed);
        }
        const label = $("part-label"),
            b = this.bench,
            part = this.guided ? this.inspection.service.grip?.part ?? this.control.hover ?? this.inspection.selection :
                b.held || b.hover || (b.tool === "inspect" ? b.selected : null);
        label.hidden = !part || this.menu;
        if (!label.hidden) {
            const txt = (this.guided ? this.inspection.title(part) : part.name) + (b.tool === "thermal" ? " · " + Math.round(part.temp) + "°" : "");
            if (label.textContent !== txt) label.textContent = txt;
            // Project the package corners so a close-up label sits beside the
            // actual silicon. Reuse one vector as the camera or part rotates.
            const {width, height, camera} = this.scene;
            const {geometry, matrixWorld} = part.body;
            part.body.updateWorldMatrix(true, false);
            if (!geometry.boundingBox) geometry.computeBoundingBox();
            const {min, max} = geometry.boundingBox;
            let left = width, right = 0, top = height, bottom = 0;
            for (let i=0; i<8; i++) {
                const q = this.labelPosition.set(i&1 ? min.x : max.x, i&2 ? min.y : max.y, i&4 ? min.z : max.z)
                    .applyMatrix4(matrixWorld).project(camera);
                const x = (q.x+1)*width/2, y = (1-q.y)*height/2;
                left = Math.min(left,x);
                right = Math.max(right,x);
                top = Math.min(top,y);
                bottom = Math.max(bottom,y);
            }
            const w = label.offsetWidth;
            const beside = right+w+16 < width || left > w+16;
            const x = !beside ? (left+right-w)/2 : right+w+16 < width ? right+10 : left-w-10;
            const y = beside ? (top+bottom)/2-12 : top-32;
            label.style.left = clamp(x, 5, width-w-5) + "px";
            label.style.top = clamp(y, 65, height-132) + "px";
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
