export const INPUT = {
    cursorDeadZone: 0.0075,
    cursorJumpDistance: 0.12,
    nearSmoothingMs: 58,
    fastSmoothingMs: 6,
    markerSmoothingMs: 27,
    markerFastSmoothingMs: 15,
    markerGraceMs: 280,
    markerStallMs: 480,
    markerFadeMs: 70,
    markerJumpDistance: 0.16,
    markerMaxSpeed: 4.2,
    markerRecoverySpeed: 2.6,
    depthSensitivity: 5.2,
    depthDeadZone: 0.035,
    depthSmoothingMs: 76,
    maxDepthOffset: 3.3,
    maxWristRadiansPerMs: 0.016,
    wristSmoothingMs: 52,
    wristRotationGain: 2.2,
    wristRebindAngle: Math.PI / 2.5,
    wristDeadZone: 0.055,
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
    maxFrameSide: 384,
    minFrameMs: 20,
    maxQueueAgeMs: 80,
    maxResultAgeMs: 160,
};

export const INTENT = {
    poseHoldMs: 120, lossMs: 420, stallMs: 500,
    openPalmMs: 850, palmTravel: .045, afterReleaseMs: 1200,
    menuDwellMs: 140, orbitTravel: .012, orbitDelayMs: 45,
    pinchConfirmMs: 28, releaseConfirmMs: 62, sampleGapMs: 210,
    defaultPinch: .26, pinchHysteresis: .20,
};
