import { makeHandModel } from "./hand-model.mjs";
import { TRACKER, INTENT } from "./settings.mjs";

const ERRORS = {
    NotAllowedError: "Доступ к камере отклонён. Укажи разрешение для сайта в браузере или используй мышь.",
    SecurityError: "Браузер заблокировал доступ к камере. Проверь разрешения сайта.",
    NotFoundError: "Камера не найдена. Подключи её или используй мышь.",
    DevicesNotFoundError: "Камера не найдена. Подключи её или используй мышь.",
    NotReadableError: "Камера занята или недоступна. Закрой приложения, которые её используют.",
    OverconstrainedError: "Камера не поддерживает запрошенный режим. Попробуй другую камеру.",
    CameraTimeout: "Камера не ответила. Проверь разрешение и попробуй снова.",
    ModelTimeout: "Не успели загрузить модель рук. Попробуй запустить камеру ещё раз.",
};

function deadline(promise, seconds, name, dispose = () => {}) {
    return new Promise((resolve, reject) => {
        let expired = false;
        const timer = setTimeout(() => {
            expired = true;
            reject(new DOMException("", name));
        }, seconds * 1000);
        promise.then(value => {
            clearTimeout(timer);
            if (expired) dispose(value);
            else resolve(value);
        }, error => {
            clearTimeout(timer);
            reject(error);
        });
    });
}

const stopStream = stream => stream.getTracks().forEach(track => track.stop());

export class CameraTracking {
    constructor(video, onState, onFrame, diagnostics, preferGPU = false) {
        this.video = video;
        this.diagnostics = diagnostics;
        this.onState = onState;
        this.onFrame = onFrame;
        this.sequence = 0;
        this.enabled = false;
        this.previewVisible = true;
        this.epoch = 0;
        this.resizeFrames = true;
        this.preferGPU = preferGPU;
    }

    async start() {
        this.stop(false);
        if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
            this.onState("error", "Для камеры открой сайт через HTTPS или 127.0.0.1. Доступно управление мышью.");
            return;
        }
        const sequence = this.sequence;
        this.enabled = true;
        this.onState("permission", "Разреши браузеру использовать камеру.");
        let phase = "camera";
        try {
            const stream = await deadline(navigator.mediaDevices.getUserMedia({
                video: { facingMode: "user", width: { ideal: 480 }, height: { ideal: 360 }, frameRate: { ideal: 30 } },
                audio: false,
            }), 25, "CameraTimeout", stopStream);
            if (sequence !== this.sequence) {
                stopStream(stream);
                return;
            }
            this.stream = stream;
            for (const track of stream.getVideoTracks()) {
                track.addEventListener("ended", () => {
                    if (sequence !== this.sequence) return;
                    this.stop(false);
                    this.onState("error", "Камера отключилась. Запусти её снова или используй мышь.");
                }, { once: true });
            }
            this.video.srcObject = stream;
            await deadline(this.video.play(), 8, "CameraTimeout");
            if (sequence !== this.sequence) return;
            phase = "model";
            this.onState("loading", "Загружаем локальную модель распознавания рук…");
            await this.prepare(sequence);
            if (sequence !== this.sequence) return;
            this.lastFrame = null;
            this.latestFrame = null;
            this.lastCameraCount = null;
            this.lastResult = performance.now();
            this.lastTimestamp = -Infinity;
            this.onState("active", "Камера работает. Покажи руку перед объективом.");
            if (!document.hidden) this.schedule();
        } catch (error) {
            if (sequence !== this.sequence) return;
            this.stop(false);
            const fallback = phase === "model" ? "Модель рук не загрузилась. Попробуй снова или используй мышь."
                : "Не удалось запустить камеру. Попробуй снова или используй мышь.";
            this.onState("error", ERRORS[error.name] ?? fallback);
        }
    }

    async prepare(sequence) {
        if (typeof Worker === "function" && typeof OffscreenCanvas === "function" && typeof createImageBitmap === "function") {
            const delegates = this.preferGPU ? ["GPU", "CPU"] : ["CPU"];
            for (const delegate of delegates) {
                try {
                    await this.startWorker(sequence, delegate);
                    if (sequence === this.sequence) this.backend = "worker";
                    return;
                } catch {
                    if (sequence !== this.sequence) return;
                    this.worker?.terminate();
                    this.worker = null;
                }
            }
        }
        const previous = this.legacyQueue ?? Promise.resolve();
        const loading = previous.then(async () => {
            if (sequence !== this.sequence) return;
            const model = await makeHandModel("CPU");
            if (sequence !== this.sequence) {
                model.close();
                return;
            }
            this.model = model;
            this.backend = "main";
            this.diagnostics.setDelegate("CPU · основной поток");
        });
        this.legacyQueue = loading.catch(() => {});
        await deadline(loading, 22, "ModelTimeout");
    }

    startWorker(sequence, delegate) {
        const worker = new Worker(new URL("./tracking-worker.js", import.meta.url));
        this.worker = worker;
        const init = new Promise((resolve, reject) => {
            worker.onmessage = ({ data }) => {
                if (sequence !== this.sequence || worker !== this.worker) return;
                if (data.type === "ready") {
                    this.workerDelegate = delegate;
                    this.diagnostics.setDelegate(data.delegate + " · worker");
                    resolve();
                } else if (data.type === "error") {
                    if (this.backend === "worker") this.workerFailed();
                    else reject(new Error("Hand model worker failed"));
                } else if (data.type === "result") {
                    const frame = this.busy?.frame;
                    this.busy = null;
                    if (frame && data.epoch === this.epoch && !document.hidden) {
                        this.publish(data.result, frame, data.inferenceMs);
                    }
                    this.processLatestFrame();
                }
            };
            worker.onerror = event => {
                event.preventDefault();
                if (sequence !== this.sequence || worker !== this.worker) return;
                if (this.backend === "worker") this.workerFailed();
                else reject(new Error("Hand model worker failed"));
            };
            worker.postMessage({ type: "init", delegate });
        });
        return deadline(init, 12, "ModelTimeout");
    }

    trackingError() {
        this.stop(false);
        this.onState("error", "Распознавание остановилось. Попробуй снова или используй мышь.");
    }

    async workerFailed() {
        if (this.workerDelegate !== "GPU") return this.trackingError();
        const sequence = this.sequence;
        this.pause();
        this.worker.terminate();
        this.backend = null;
        this.busy = null;
        this.latestFrame = null;
        try {
            await this.startWorker(sequence, "CPU");
            if (sequence !== this.sequence) return;
            this.backend = "worker";
            this.lastResult = performance.now();
            this.schedule();
        } catch {
            if (sequence === this.sequence) this.trackingError();
        }
    }

    publish(result, frame, inferenceMs) {
        this.lastResult = performance.now();
        if(this.lastResult-frame.timestamp>INTENT.stallMs)return;
        this.diagnostics.tracking(inferenceMs, result.landmarks.length, this.lastResult - frame.capturedAt);
        this.onFrame(result, frame.timestamp);
    }

    async transferFrame(frame) {
        const worker = this.worker;
        const request = { epoch: this.epoch, frame };
        this.busy = request;
        let bitmap;
        try {
            const { videoWidth: width, videoHeight: height } = this.video;
            const ratio = Math.min(1, TRACKER.maxFrameSide / Math.max(width, height));
            if (this.resizeFrames && ratio < 1) {
                try {
                    bitmap = await createImageBitmap(this.video, {
                        resizeWidth: Math.round(width * ratio),
                        resizeHeight: Math.round(height * ratio),
                        resizeQuality: "low",
                    });
                } catch {
                    this.resizeFrames = false;
                }
            }
            if (!bitmap && worker === this.worker && this.epoch === request.epoch) bitmap = await createImageBitmap(this.video);
            if (worker === this.worker && this.epoch === request.epoch && !document.hidden) {
                worker.postMessage({ type: "frame", bitmap, timestamp: frame.timestamp, epoch: request.epoch }, [bitmap]);
                bitmap = null;
                return;
            }
        } catch {
            if (worker === this.worker && this.epoch === request.epoch) this.workerFailed();
        } finally {
            if (bitmap) bitmap.close();
        }
        if (this.busy === request) this.busy = null;
    }

    processLatestFrame() {
        const frame = this.latestFrame;
        if (!frame || this.busy || !this.backend || document.hidden) return;
        const minInterval = this.backend === "worker" ? TRACKER.minFrameMs : 56;
        if (frame.timestamp - this.lastTimestamp < minInterval) return;
        this.lastTimestamp = frame.timestamp;
        if (this.backend === "worker") {
            this.transferFrame(frame);
            return;
        }
        try {
            const begin = performance.now();
            const result = this.model.detectForVideo(this.video, frame.timestamp);
            this.publish(result, frame, performance.now() - begin);
        } catch {
            this.trackingError();
        }
    }

    schedule() {
        if (!this.backend || document.hidden || this.frameId != null) return;
        const frame = (time, metadata) => {
            this.frameId = null;
            if (!this.backend || document.hidden) return;
            const frameCount = metadata?.presentedFrames
                || this.video.getVideoPlaybackQuality?.().totalVideoFrames || this.video.webkitDecodedFrameCount;
            const frameKey = frameCount ? "f" + frameCount : metadata?.mediaTime ?? this.video.currentTime;
            if (this.video.readyState >= 2 && frameKey !== this.lastFrame) {
                this.lastFrame = frameKey;
                if (frameCount) this.diagnostics.camera(this.lastCameraCount ? Math.max(1, frameCount - this.lastCameraCount) : 1);
                this.lastCameraCount = frameCount;
                this.latestFrame = { timestamp: time, capturedAt: metadata?.captureTime ?? time };
                this.processLatestFrame();
            }
            if (this.busy && performance.now() - this.lastResult > 2500) this.workerFailed();
            this.schedule();
        };
        const useVideoClock = this.previewVisible && this.video.requestVideoFrameCallback;
        this.cancelFrame = useVideoClock ? id => this.video.cancelVideoFrameCallback(id) : id => window.cancelAnimationFrame(id);
        this.frameId = useVideoClock ? this.video.requestVideoFrameCallback(frame) : requestAnimationFrame(frame);
    }

    pause() {
        if (this.frameId == null) return;
        this.cancelFrame(this.frameId);
        this.frameId = null;
    }

    suspend() {
        this.pause();
        this.epoch++;
        this.latestFrame = null;
        this.lastResult = performance.now();
    }

    resume() {
        this.lastResult = performance.now();
        this.lastCameraCount = null;
        this.schedule();
    }

    setPreviewVisible(visible) {
        if (this.previewVisible === visible) return;
        this.pause();
        this.previewVisible = visible;
        this.lastCameraCount = null;
        this.schedule();
    }

    stop(announce = true) {
        this.sequence++;
        this.enabled = false;
        this.pause();
        if (this.stream) stopStream(this.stream);
        this.stream = null;
        this.worker?.terminate();
        this.worker = null;
        this.busy = null;
        this.latestFrame = null;
        this.backend = null;
        this.diagnostics.setDelegate(null);
        this.video.pause();
        this.video.srcObject = null;
        const model = this.model;
        this.model = null;
        model?.close();
        if (announce) this.onState("idle", "Камера выключена. Запусти её снова или перетаскивай предметы мышью.");
    }
}
