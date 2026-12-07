// MediaPipe 0.10.21 uses importScripts for its WASM loader in a worker.
let model;
let initializing = false;

self.onmessage = async ({ data }) => {
    if (data.type === "init" && !initializing) {
        initializing = true;
        try {
            const { makeHandModel } = await import("./hand-model.mjs");
            model = await makeHandModel(data.delegate);
            model.detectForVideo(new OffscreenCanvas(192, 144), 0);
            self.postMessage({ type: "ready", delegate: data.delegate });
        } catch {
            self.postMessage({ type: "error" });
        }
        return;
    }
    if (data.type !== "frame") return;
    const { bitmap, timestamp, epoch } = data;
    try {
        const start = performance.now();
        const result = model.detectForVideo(bitmap, timestamp);
        const inferenceMs = performance.now() - start;
        self.postMessage({ type: "result", result, timestamp, epoch, inferenceMs });
    } catch {
        self.postMessage({ type: "error" });
    } finally {
        bitmap.close();
    }
};
