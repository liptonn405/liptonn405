// Reproduce the same cursor stream with: node tests/magic_cursor_replay.mjs [checkout]
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = pathToFileURL(resolve(process.argv[2] ?? ".") + "/");
const { HandIdentity } = await import(new URL("js/magic/gestures.mjs", root));
const { MarkerInterpolation } = await import(new URL("js/magic/diagnostics.mjs", root));
const tracker = new HandIdentity();
const drawn = new MarkerInterpolation();
const width = 1100, height = 707, aspect = 4 / 3;
const highQuantile = (values, q) => [...values].sort((a,b) => a-b)[Math.floor((values.length-1)*q)];

function worldPose(pointing) {
    const world = Array.from({length:21}, () => ({x:0,y:0,z:0}));
    world[0].y = .10;
    for (let finger = 0; finger < 4; ++finger) {
        const base = 5+4*finger;
        const x = (finger-1.5)*.04;
        for (let joint = 0; joint < 4; ++joint) {
            const folded = pointing && finger > 0;
            world[base+joint] = {x, y:(folded ? [0,-.05,-.035,.005][joint] : -joint*.036), z:0};
        }
    }
    world[4] = {x:.065,y:-.068,z:0};
    return world;
}

const idle = [], motion = [], frames = [];
let seed = 73;
function noise(scale) {
    seed = (Math.imul(1664525,seed)+1013904223) >>> 0;
    return scale * (seed/2**32-.5);
}

for (let i = 0; i < 200; ++i) {
    const time = i*33;
    const progress = Math.max(0,Math.min(1,(i-100)/10));
    const x = .30+.39*progress, y = .53-.12*progress;
    const jitterX = noise(.014), jitterY = noise(.012);
    const pts = Array.from({length:21}, () => ({x:1-x,y,z:0}));
    pts[0].y+=.12; pts[9].y-=.08;
    pts[5].x-=.09; pts[17].x+=.09;
    pts[4].x-=.067-jitterX; pts[8].x+=.067+jitterX;
    pts[4].y+=jitterY; pts[8].y+=jitterY;
    const result = {
        landmarks:i===105 || i===155 ? [] : [pts],
        worldLandmarks:[worldPose(i%6>=3)],
        handedness:[[{categoryName:"Left",score:.99}]],
    };
    const hands = tracker.update(result,time,aspect);
    drawn.update(hands.filter(hand => hand.reliable).map(hand=>({...hand,anchored:true})),time,true);
    const marker = drawn.frame(time+16)[0];
    if (!marker) continue;
    frames.push(marker.id);
    const error = Math.hypot((marker.point.x-x)*width,(marker.point.y-y)*height);
    if ((i >= 20 && i < 95) || i >= 128) idle.push(error);
    if (i > 100 && i <= 111 && result.landmarks.length) motion.push(error);
}
console.log(JSON.stringify({
    resolution:[width,height], sampleMs:33, idleSamples:idle.length, motionSamples:motion.length,
    idleRmsPx:Math.sqrt(idle.reduce((sum,e)=>sum+e**2,0)/idle.length),
    idleP95Px:highQuantile(idle,.95), movingP95Px:highQuantile(motion,.95),
    movingEquivalentLagMs:highQuantile(motion,.95)/(Math.hypot(.39*width,.12*height)/330),
    handIds:new Set(frames).size,
},null,2));
