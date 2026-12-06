export const INPUT = {
    cursorDeadZone: 0.005,
    nearSmoothingMs: 30,
    fastSmoothingMs: 9,
    markerBlendMs: 12,
    markerGraceMs: 145,
    depthSensitivity: 5.2,
    depthDeadZone: 0.035,
    depthSmoothingMs: 76,
    maxDepthOffset: 3.3,
    wristSmoothingMs: 65,
    wristDeadZone: 0.045,
    scaleDeadZone: 0.025,
    scaleSmoothingMs: 62,
    minScale: 0.5,
    maxScale: 2.5,
};

export const MOTION = {
    throwGain: 1,
    maxThrowSpeed: 10,
    maxSpinSpeed: 6,
    sampleWindowMs: 145,
};

export const TRACKER = {
    delegate: "CPU",
    maxFrameSide: 480,
    minFrameMs: 30,
};
