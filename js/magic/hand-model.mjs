const vendor = new URL("./vendor/mediapipe/", import.meta.url);

export async function makeHandModel(delegate) {
    const { FilesetResolver, HandLandmarker } = await import("./vendor/mediapipe/vision_bundle.mjs");
    const files = await FilesetResolver.forVisionTasks(new URL("wasm", vendor).href);
    return HandLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetPath: new URL("hand_landmarker.task", vendor).href, delegate },
        runningMode: "VIDEO",
        numHands: 2,
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.55,
        minTrackingConfidence: 0.55,
    });
}
