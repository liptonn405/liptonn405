import { Diagnostics, MarkerInterpolation } from "./diagnostics.mjs";
import { GrabController } from "./grab.mjs";
import { HandIdentity, pointerToScreen, TRACKING_STALL } from "./gestures.mjs";
import { createPhysics } from "./physics.mjs";
import { LabScene } from "./scene.mjs";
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
    idle: "—", hover: "Наведение", grab_one: "Захват", grab_two: "Две руки", release: "Отпущен", tracking_lost: "Потеря руки",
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
        ink.strokeStyle = color;
        ink.fillStyle = color;
        ink.beginPath();
        for (const bone of connections) {
            const first = hand.landmarks[bone[0]];
            ink.moveTo(first.x * width, first.y * height);
            for (let index = 1; index < bone.length; index++) {
                const point = hand.landmarks[bone[index]];
                ink.lineTo(point.x * width, point.y * height);
            }
        }
        ink.stroke();
        ink.beginPath();
        for (const point of hand.landmarks) {
            const x = point.x * width;
            const y = point.y * height;
            ink.moveTo(x + 2, y);
            ink.arc(x, y, 2, 0, Math.PI * 2);
        }
        ink.fill();
    }
}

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
        physics?.dispose();
        cameraLabel.textContent = "Недоступна";
        cameraLabel.dataset.state = "error";
        message.textContent = error.name === "WebGLUnavailable"
            ? "Браузер не поддерживает WebGL 2. Включи аппаратное ускорение или открой лабораторию в другом браузере."
            : "Не удалось запустить 3D-сцену. Обнови страницу или попробуй другой браузер.";
        return;
    }

    const lifetime = new AbortController();
    const on = (target, type, listener) => target.addEventListener(type, listener, { signal: lifetime.signal });
    const identity = new HandIdentity();
    const grab = new GrabController(scene, physics);
    const diagnostics = new Diagnostics(document.querySelector("#lab-diagnostics"));
    const interpolation = new MarkerInterpolation();
    let frameId;
    let frameTime;
    let lastTracking;
    let mouseId = null;
    let activeState = "idle";
    let lastMessage;
    let defaultMessage = "";
    let trackingHands = 0;
    let waitingForTracking = false;
    let displayedGrab = null;
    let skeletonMissingSince = null;

    function applyHands(hands, time, fromCamera = false) {
        grab.update(hands, time);
        interpolation.update(grab.markers, time, fromCamera);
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

    function cancelInput() {
        mouseId = null;
        grab.cancel();
        interpolation.update([], performance.now());
        identity.clear();
        lastTracking = null;
        waitingForTracking = false;
        skeletonMissingSince = null;
        gestureLabel.textContent = "—";
        showHandCount(0);
        showSkeleton([]);
    }

    function updatePreview() {
        preview.hidden = activeState !== "active";
        preview.dataset.visible = String(previewToggle.checked);
        preview.setAttribute("aria-hidden", String(!previewToggle.checked));
        camera.setPreviewVisible(previewToggle.checked);
    }

    function setCamera(state, text) {
        activeState = state;
        cameraLabel.dataset.state = state;
        cameraLabel.textContent = cameraStates[state];
        start.disabled = state !== "idle" && state !== "error";
        stop.disabled = !start.disabled;
        defaultMessage = text;
        scene.setTrackingQuality(state === "active");
        if (state !== "active") cancelInput();
        else stage.focus({ preventScroll: true });
        updatePreview();
        setMessage(text);
    }

    const camera = new CameraTracking(video, setCamera, (result, time) => {
        lastTracking = performance.now();
        waitingForTracking = false;
        const hands = identity.update(result, time, video.videoWidth / video.videoHeight);
        showHandCount(hands.length);
        applyHands(hands, lastTracking, true);
        if (previewToggle.checked) {
            if (hands.length) {
                showSkeleton(hands);
                skeletonMissingSince = null;
            } else skeletonMissingSince ??= lastTracking;
        }
        const detail = grab.hint || (grab.state === "tracking_lost" ? "Рука скрылась. Удерживаем последнюю безопасную позу."
            : grab.state === "grab_one" ? "Поверни кисть для вращения или двигай рукой для перемещения."
            : hands.length ? "Наведи маркер на предмет и соедини пальцы." : "Руки не найдены. Покажи ладонь перед камерой.");
        setMessage(detail);
    }, diagnostics, scene.supportsTrackingGPU());

    function mouseHand(event, closed, edge = null) {
        const rect = stage.getBoundingClientRect();
        const point = pointerToScreen({ x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height });
        return { id: "mouse", point, edge, closed };
    }

    on(stage, "pointerdown", event => {
        if (camera.enabled || event.button !== 0 || mouseId !== null) return;
        stage.focus({ preventScroll: true });
        applyHands([mouseHand(event, true, "pinch")], performance.now());
        if (!grab.grab) return;
        event.preventDefault();
        mouseId = event.pointerId;
    });
    on(window, "pointermove", event => {
        if (camera.enabled) return;
        if (mouseId !== null && event.pointerId !== mouseId) return;
        if (mouseId === null && !stage.contains(event.target)) return;
        if (mouseId !== null && event.buttons === 0) {
            cancelInput();
            return;
        }
        applyHands([mouseHand(event, mouseId !== null)], performance.now());
    });
    on(window, "pointerup", event => {
        if (event.pointerId !== mouseId) return;
        mouseId = null;
        applyHands([mouseHand(event, false, "release")], performance.now());
    });
    on(stage, "pointerleave", () => {
        if (!camera.enabled && mouseId === null) {
            grab.cancel();
            interpolation.update([], performance.now());
        }
    });
    on(window, "pointercancel", event => {
        if (event.pointerId === mouseId) cancelInput();
    });
    on(window, "blur", () => {
        if (mouseId !== null) cancelInput();
    });
    on(stage, "keydown", event => {
        if (event.key === "Escape") cancelInput();
    });
    on(start, "click", () => camera.start());
    on(stop, "click", () => camera.stop());
    on(reset, "click", () => {
        cancelInput();
        physics.reset();
        setMessage("Сцена сброшена. " + (activeState === "active" ? "Покажи открытую ладонь перед камерой." : defaultMessage));
    });
    on(previewToggle, "change", () => {
        if (!previewToggle.checked) {
            showSkeleton([]);
            skeletonMissingSince = null;
        }
        updatePreview();
    });

    const observer = new ResizeObserver(() => {
        scene.resize();
        cancelInput();
    });
    observer.observe(stage);

    function draw(time) {
        const trackingAge = lastTracking == null ? 0 : time - lastTracking;
        if (trackingAge > TRACKING_STALL) {
            cancelInput();
            setMessage("Распознавание ждёт новые кадры с камеры.");
        } else if (trackingAge > 300 && !waitingForTracking) {
            waitingForTracking = true;
            grab.pauseTracking();
            showHandCount(0);
            skeletonMissingSince ??= lastTracking + 300;
        }
        if (skeletonMissingSince !== null && time - skeletonMissingSince >= 160) {
            showSkeleton([]);
            skeletonMissingSince = null;
        }
        const elapsed = frameTime == null ? 0 : time - frameTime;
        const physicsStart = performance.now();
        const alpha = physics.step(elapsed / 1000, time);
        const physicsMs = performance.now() - physicsStart;
        frameTime = time;
        const grabState = grab.grab ? grab.state : null;
        if (grabState !== displayedGrab) {
            displayedGrab = grabState;
            if (grabState) stage.dataset.grab = grabState;
            else delete stage.dataset.grab;
        }
        const label = gestures[grab.state];
        if (gestureLabel.textContent !== label) gestureLabel.textContent = label;
        const markers = interpolation.frame(time);
        scene.render(alpha, grab.grab?.item, grab.hover, markers, interpolation.dirty, time);
        diagnostics.frame(time, elapsed, physicsMs, activeState === "active");
        frameId = requestAnimationFrame(draw);
    }

    on(document, "visibilitychange", () => {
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

    setCamera("idle", "Камера выключена. Запусти её или перетаскивай предметы мышью.");
    reset.disabled = false;
    if (!document.hidden) frameId = requestAnimationFrame(draw);
}

mount();
