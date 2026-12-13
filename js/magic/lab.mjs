import { Diagnostics, MarkerInterpolation } from "./diagnostics.mjs";
import { Workspace } from "./workspace.mjs";
import { HandIdentity, pointerToScreen, TRACKING_STALL } from "./gestures.mjs";
import { createPhysics } from "./physics.mjs";
import { LabScene } from "./scene.mjs";
import { INTENT } from "./settings.mjs";
import { CameraTracking } from "./tracking.mjs";

const stage = document.querySelector("#lab-stage");
const video = stage.querySelector("video");
const preview = stage.querySelector(".lab-preview");
const stencil = stage.querySelector(".lab-skeleton");
const ink = stencil.getContext("2d");
const start = document.querySelector("#lab-start");
const stop = document.querySelector("#lab-stop");
const reset = document.querySelector("#lab-reset");
const previewToggle = document.querySelector("#lab-preview-toggle");
const cameraLabel = document.querySelector("#lab-camera");
const handsLabel = document.querySelector("#lab-hands");
const gestureLabel = document.querySelector("#lab-gesture");
const message = document.querySelector("#lab-message");

const connections = [
    [0, 1, 2, 3, 4], [0, 5, 6, 7, 8], [5, 9, 10, 11, 12], [9, 13, 14, 15, 16], [13, 17, 18, 19, 20], [17, 0],
];
const cameraStates = {
    idle: "Выключена", permission: "Доступ", loading: "Загрузка модели", active: "Активна", error: "Ошибка",
};
const gestures = {
    orbit:"Вращение сцены", layout:"Раскрытие", menu:"Выбор инструмента", idle: "—", hover: "Наведение", grab_one: "Захват", grab_two: "Две руки", release: "Отпущен", tracking_lost: "Потеря руки",
};

function showSkeleton(hands) {
    if (hands.length && video.videoWidth) {
        const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
        const width = Math.max(1, Math.round(video.clientWidth * ratio));
        const height = Math.max(1, Math.round(width * video.videoHeight / video.videoWidth));
        if (stencil.width !== width || stencil.height !== height) {
            stencil.width = width;
            stencil.height = height;
        }
    }
    const { width, height } = stencil;
    ink.clearRect(0, 0, width, height);
    ink.lineWidth = 2;
    for (const hand of hands) {
        const color = hand.id % 2 ? "#9ef4c5" : "#acdfff";
        ink.globalAlpha = hand.opacity ?? 1;
        ink.setLineDash(hand.estimated || hand.recovered?.size ? [3,2] : []);
        ink.strokeStyle = color;
        ink.fillStyle = color;
        ink.beginPath();
        for (const bone of connections) {
            let connected=false;
            for(const index of bone){
                if(hand.unseen?.has(index)){connected=false;continue;}
                const point=hand.landmarks[index];
                if(connected)ink.lineTo(point.x*width,point.y*height);
                else ink.moveTo(point.x*width,point.y*height);
                connected=true;
            }
        }
        ink.stroke();
        ink.beginPath();
        for (const [index,point] of hand.landmarks.entries()) {
            if(hand.unseen?.has(index))continue;
            const x = point.x * width;
            const y = point.y * height;
            ink.moveTo(x + 2, y);
            ink.arc(x, y, 2, 0, Math.PI * 2);
        }
        ink.fill();
        if (hand.closed) {
            const a=hand.landmarks[4], b=hand.landmarks[8];
            ink.beginPath(); ink.arc((a.x+b.x)*width/2,(a.y+b.y)*height/2,4,0,Math.PI*2); ink.stroke();
        }
    }
    ink.globalAlpha=1;
    ink.setLineDash([]);
}

const retry=document.getElementById("lab-retry");
retry.addEventListener("click",()=>location.reload());

async function mount() {
    let physics;
    let scene;
    try {
        if (!window.WebGL2RenderingContext || !stage.querySelector(".lab-world").getContext("webgl2")) {
            throw new DOMException("", "WebGLUnavailable");
        }
        physics = await createPhysics();
        scene = new LabScene(stage, physics.items);
    } catch (error) {
        scene?.dispose();
        physics?.dispose();
        retry.hidden=false;
        cameraLabel.textContent = "Недоступна";
        cameraLabel.dataset.state = "error";
        message.textContent = error.name === "WebGLUnavailable"
            ? "Браузер не поддерживает WebGL 2. Включи аппаратное ускорение или открой лабораторию в другом браузере."
            : "Не удалось запустить 3D-сцену. Обнови страницу или попробуй другой браузер.";
        return;
    }

    const lifetime = new AbortController();
    const on = (target, type, listener) => target.addEventListener(type, listener, { signal: lifetime.signal, passive:false });
    const identity = new HandIdentity();

    const diagnostics = new Diagnostics(document.querySelector("#lab-diagnostics"));
    const interpolation = new MarkerInterpolation();
    let frameId;
    let contextLost=false;
    let frameTime;
    let lastTracking;
    const pointers = new Map();
    let activeState = "idle";
    let lastMessage;

    let trackingHands = 0;
    let waitingForTracking = false;
    let displayedGrab = null;
    const recentPoses=new Map();
    let transientUntil=0, statsAt=0, lastMeasured=0, quality="—", graphicsClock=0, slow=0, fast=0;
    let workspace;
    try {
        workspace = new Workspace(scene, physics, on, text => {
            transientUntil = text ? performance.now() + 3600 : 0;
            setMessage(text);
        });
    } catch (error) {
        lifetime.abort();
        physics.dispose();
        scene.dispose();
        retry.hidden = false;
        setMessage("Не удалось загрузить модель. Перезапусти лабораторию.");
        console.error(error);
        return;
    }


    function applyHands(hands, time, fromCamera = false) {
        workspace.input(hands,time,fromCamera);
        const markers = workspace.control.markers;
        for (const marker of markers) marker.anchored = true;
        interpolation.update(markers, time, fromCamera);
    }

    function showHandCount(count) {
        diagnostics.hands = count;
        if (count === trackingHands) return;
        trackingHands = count;
        handsLabel.textContent = count + " / 2";
    }

    function setMessage(text) {
        if (text === lastMessage) return;
        lastMessage = text;
        message.textContent = text;
    }

    function cancelInput(closeMenu = false) {
        pointers.clear();
        workspace.cancel({closeMenu});
        interpolation.update([], performance.now());
        identity.clear();
        lastTracking = null;
        waitingForTracking = false;
        recentPoses.clear();
        gestureLabel.textContent = "—";
        showHandCount(0);
        showSkeleton([]);
    }

    function updatePreview() {
        preview.hidden = workspace.engineering || activeState !== "active";
        preview.dataset.visible = String(previewToggle.checked);
        preview.setAttribute("aria-hidden", String(!previewToggle.checked));
    }

    function setCamera(state, text) {
        activeState = state;
        if(state==="active")lastMeasured=performance.now();
        if((state==="idle" || state==="error") && workspace.profile.samples){
            workspace.profile.samples=null;
            document.getElementById("calibrate").textContent="Калибровка";
        }
        cameraLabel.dataset.state = state;
        cameraLabel.textContent = cameraStates[state];
        start.disabled = state !== "idle" && state !== "error";
        stop.disabled = !start.disabled;
        start.hidden = workspace.engineering || start.disabled;
        stop.hidden = workspace.engineering || stop.disabled;
        if (state === "idle") text = "";
        scene.setTrackingQuality(state === "active");
        if (state !== "active") cancelInput();
        else stage.focus({ preventScroll: true });
        updatePreview();
        setMessage(text);
    }

    const camera = new CameraTracking(video, setCamera, (result, time) => {
        if (workspace.engineering || activeState !== "active" || !camera.enabled) return;
        lastTracking = performance.now();
        waitingForTracking = false;
        if(!workspace.control.grab)identity.profile=workspace.profile.tuning();
        const hands = identity.update(result, time, video.videoWidth / video.videoHeight);
        showHandCount(hands.length);
        applyHands(hands, lastTracking, true);
        if (workspace.engineering) return;
        if (previewToggle.checked && workspace.profile.value.skeleton) {
            for (const hand of hands) {
                const previous = recentPoses.get(hand.id);
                const interval = previous ? lastTracking - previous.time : 0;
                recentPoses.set(hand.id, {
                    hand, time: lastTracking, interval,
                    previous: interval > 0 && interval < INTENT.poseHoldMs ? previous.hand.landmarks : null,
                    display: hand.landmarks.map(point => ({...point})),
                });
            }
        }
        quality=result.estimated ? "Оценка по последнему кадру" : hands.some(h=>!h.reliable || h.recovered.size) ? "Частично восстановлена" : hands.length ? "Измерена" : "Нет измерения";
        if(hands.some(h=>h.reliable))lastMeasured=lastTracking;
        const grab=workspace.control;
        const detail = grab.hint || (hands.length || grab.state === "tracking_lost" ? "" : lastTracking-lastMeasured>3500 ? "Рук пока не видно. Проверь освещение или продолжи мышью после выключения камеры." : "Покажи ладонь перед камерой.");
        if(lastTracking>transientUntil && !workspace.profile.samples) setMessage(detail);
    }, diagnostics, scene.trackingGPU);

    function pointerHand(event, closed, edge = null) {
        const rect = stage.getBoundingClientRect();
        const point = pointerToScreen({
            x: (event.clientX - rect.left) / rect.width,
            y: (event.clientY - rect.top) / rect.height,
        });
        const id = event.pointerType === "mouse" ? "mouse" : "touch-" + event.pointerId;
        return { id, point, edge, closed, pointer: true };
    }

    function sendPointers(event, edge = null) {
        const hand = pointerHand(event, edge !== "release", edge);
        pointers.set(event.pointerId, hand);
        applyHands([...pointers.values()], performance.now());
        // Edges belong to a single input event, even if only the other finger moves next.
        if (hand.closed) pointers.set(event.pointerId, { ...hand, edge: null });
        else pointers.delete(event.pointerId);
    }

    const interactive = "aside,button,input,select,#tool-menu";
    on(stage, "pointerdown", event => {
        if (event.target.closest(interactive) || camera.enabled || event.button !== 0 || pointers.size >= 2) return;
        if (workspace.menu) {
            workspace.closeMenu();
            stage.focus({preventScroll:true});
            return;
        }
        stage.focus({ preventScroll: true });
        stage.setPointerCapture(event.pointerId);
        event.preventDefault();
        if (event.shiftKey && workspace.engineering && !workspace.guided && !pointers.size) {
            const hand = pointerHand(event, true);
            workspace.mouseRotate(hand);
            if (workspace.mouseTurn) pointers.set(event.pointerId, hand);
        } else if (!workspace.mouseTurn) sendPointers(event, "pinch");
    });
    on(stage, "pointermove", event => {
        if (camera.enabled) return;
        if (pointers.has(event.pointerId)) {
            if (!event.buttons) cancelInput();
            else if (workspace.mouseTurn) workspace.mouseRotate(pointerHand(event, true));
            else sendPointers(event);
        } else if (!pointers.size && event.pointerType !== "touch") {
            const hands = event.target.closest(interactive) ? [] : [pointerHand(event, false)];
            applyHands(hands, performance.now());
        }
    });
    on(stage, "pointerup", event => {
        if (!pointers.has(event.pointerId)) return;
        if (workspace.mouseTurn) {
            workspace.mouseTurn = null;
            workspace.bench.release();
            pointers.clear();
        } else sendPointers(event, "release");
        if (!pointers.size && event.pointerType === "touch") applyHands([], performance.now());
    });
    on(stage, "pointerleave", () => {
        if (!camera.enabled && !pointers.size) applyHands([], performance.now());
    });
    on(stage, "lostpointercapture", event => {
        if (pointers.has(event.pointerId)) cancelInput();
    });
    on(stage, "pointercancel", event => {
        if (pointers.has(event.pointerId)) cancelInput();
    });
    on(document.getElementById("lab-mode"), "change", () => {
        if (workspace.engineering) camera.stop(false);
        cancelInput(true);
        setCamera("idle", "");
    });
    on(window, "blur", () => {
        cancelInput();
    });
    on(start, "click", () => { if (!workspace.engineering) camera.start(); });
    on(stop, "click", () => camera.stop());
    on(reset, "click", () => {
        cancelInput(true);
        if (workspace.engineering) {
            workspace.choose("move");
            workspace.navigate("reset");
        } else {
            physics.reset();
            scene.resetView(false);
        }
        setMessage("");
        stage.focus({preventScroll: true});
    });
    on(previewToggle, "change", () => {
        if (!previewToggle.checked) {
            showSkeleton([]);
            recentPoses.clear();
        }
        updatePreview();
    });

    const observer = new ResizeObserver(() => {
        scene.resize();
        cancelInput();
        if (workspace.engineering && workspace.guided) workspace.inspection.frame();
    });
    observer.observe(stage);

    function draw(time) {
        if (time > transientUntil && activeState === "idle") setMessage("");
        const grab=workspace.control;
        const trackingAge = lastTracking == null ? 0 : time - lastTracking;
        if (!workspace.engineering && trackingAge > TRACKING_STALL) {
            cancelInput();
            setMessage("Распознавание ждёт новые кадры с камеры.");
        } else if (!workspace.engineering && trackingAge > 300 && !waitingForTracking) {
            waitingForTracking = true;
            grab.pauseTracking();
            interpolation.update(grab.markers, time, true);
            showHandCount(0);
        }
        if(activeState==="active" && previewToggle.checked && workspace.profile.value.skeleton){
            const poses=[];
            for(const [id,entry] of recentPoses){
                const age=time-entry.time;
                if(age>INTENT.lossMs){recentPoses.delete(id);continue;}
                const held=age>INTENT.poseHoldMs || entry.time!==lastTracking;
                // Project at most a fraction of one measured interval, then hold.
                const ahead=!held && entry.previous ? Math.min(.35,Math.max(0,age)/entry.interval) : 0;
                for(let i=0;i<21;i++){
                    const current=entry.hand.landmarks[i],old=entry.previous?.[i] ?? current;
                    entry.display[i].x=current.x+Math.max(-.008,Math.min(.008,(current.x-old.x)*ahead));
                    entry.display[i].y=current.y+Math.max(-.008,Math.min(.008,(current.y-old.y)*ahead));
                }
                poses.push({...entry.hand,landmarks:entry.display,estimated:held,opacity:held ? Math.min(.72,(INTENT.lossMs-age)/260) : 1});
            }
            showSkeleton(poses);
        } else if (recentPoses.size) {
            recentPoses.clear();
            showSkeleton([]);
        }
        const elapsed = frameTime == null ? 0 : time - frameTime;
        const physicsStart = performance.now();
        const alpha = workspace.engineering ? 1 : physics.step(elapsed / 1000, time);
        const physicsMs = performance.now() - physicsStart;
        frameTime = time;
        const grabState = grab.grab || workspace.inspection.service.grip ? grab.state : null;
        if (grabState !== displayedGrab) {
            displayedGrab = grabState;
            if (grabState) stage.dataset.grab = grabState;
            else delete stage.dataset.grab;
        }
        const label = gestures[grab.state];
        if (gestureLabel.textContent !== label) gestureLabel.textContent = label;
        workspace.render(time,elapsed);
        const markers = workspace.engineering ? [] : interpolation.frame(time);
        if(time-statsAt>400){
            const p=workspace.profile;
            const leading=({left:"левая",right:"правая"})[p.leading] ?? "авто";
            diagnostics.write("profile",(p.value.adapt ? "Адаптивный" : "Ручной")+" · "+leading);
            let poseQuality = quality;
            if (time - lastMeasured > INTENT.lossMs) poseQuality = "Нет руки";
            else if (trackingAge > INTENT.poseHoldMs) poseQuality = "Оценка по последнему кадру";
            diagnostics.write("quality", activeState === "active" ? poseQuality : "—");
            diagnostics.write("age",lastTracking===null ? "—" : String(Math.round(trackingAge)));
            diagnostics.write("graphics",scene.renderer.getPixelRatio().toFixed(2)+"×");
            statsAt=time;
        }
        if(elapsed>0){
            slow=elapsed>30 ? slow+elapsed : Math.max(0,slow-elapsed);
            fast=elapsed<20 ? fast+elapsed : 0;
            if(time-graphicsClock>2500 && (slow>1800 || fast>7500)){
                const dpr=scene.renderer.getPixelRatio(),cap=scene.pixelRatioCap;
                const next=slow>1800 ? Math.max(.65,dpr-.2) : Math.min(cap,dpr+.12);
                if(next!==dpr){scene.renderer.setPixelRatio(next);scene.resize();}
                slow=fast=0;graphicsClock=time;
            }
        }
        scene.render(alpha, grab.grab?.item, grab.hover, markers, interpolation.dirty, time,
            physics.held ? physics.target : null, grab.state === "tracking_lost");
        diagnostics.frame(time, elapsed, physicsMs, activeState === "active");
        frameId = requestAnimationFrame(draw);
    }

    on(stage.querySelector(".lab-world"),"webglcontextlost",event=>{
        event.preventDefault();contextLost=true;camera.stop();cancelAnimationFrame(frameId);
        start.disabled=stop.disabled=reset.disabled=true;retry.hidden=false;
        setMessage("Графический контекст потерян. Обнови страницу для повторного запуска.");
    });
    on(document, "visibilitychange", () => {
        if(contextLost)return;
        if (document.hidden) {
            cancelAnimationFrame(frameId);
            frameTime = null;
            camera.suspend();
            cancelInput();
        } else {
            diagnostics.resume(performance.now());
            frameId = requestAnimationFrame(draw);
            camera.resume();
        }
    });
    on(window, "pagehide", () => {
        camera.stop(false);
        cancelAnimationFrame(frameId);
        observer.disconnect();
        lifetime.abort();
        scene.dispose();
        physics.dispose();
    });
    window.addEventListener("pageshow", event => {
        if (event.persisted) window.location.reload();
    }, { once: false });

    setCamera("idle", "");
    reset.disabled = false;
    if (!document.hidden) frameId = requestAnimationFrame(draw);
}

mount();
