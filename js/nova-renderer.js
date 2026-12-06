"use strict";

// The desktop OLED lenses use a rounded-box distance field and additive light.
class NovaRenderer {
    static #lensAliases = {
        error: "sad", worried: "sad", bored: "melancholy", tired: "melancholy",
        attentive: "curious", wake: "idle", wink: "idle", pull: "idle", success: "idle",
    };

    constructor(canvas) {
        this.ctx = canvas.getContext("2d", { alpha: false });
        this.cache = new Map();
    }

    lens(expression) {
        const mode = NovaRenderer.#lensAliases[expression] ?? expression;
        if (this.cache.has(mode)) return this.cache.get(mode);

        const shapes = {
            surprise: [39, 53, 35],
            sleep: [43, 7, 7],
            angry: [46, 14, 10],
            sad: [41, 36, 25],
            melancholy: [43, 35, 28],
            suspicious: [43, 29, 17],
            curious: [40, 48, 29],
        };
        const [halfWidth, halfHeight, radius] = shapes[mode] ?? [43, 42, 27];
        const size = 192;
        const texture = document.createElement("canvas");
        texture.width = size;
        texture.height = size;
        const context = texture.getContext("2d");
        const image = context.createImageData(size, size);
        const pixels = image.data;

        for (let row = 0; row < size; row += 1) {
            const y = row - size / 2;
            const qy = Math.abs(y) - halfHeight + radius;
            for (let column = 0; column < size; column += 1) {
                const x = column - size / 2;
                const qx = Math.abs(x) - halfWidth + radius;
                let distance = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;

                if (mode === "angry") distance = Math.max(distance, -8 + 0.18 * x - y);
                if (mode === "sad") distance = Math.max(distance, (-9 - 0.28 * x - 0.004 * x * x - y) / Math.hypot(1, 0.28 + 0.008 * x));
                if (mode === "melancholy") distance = Math.max(distance, -6 - y);
                if (mode === "suspicious") distance = Math.max(distance, -(0.12 * x + 12) - y);

                const body = 1 / (1 + Math.exp(NovaMotion.clamp(distance / 2.2, -60, 60)));
                const halo = 0.11 * Math.exp(-(Math.max(0, distance) ** 2) / (2 * 13 ** 2));
                const intensity = Math.min(1, body * 0.87 + halo);
                const shade = 0.89 + 0.11 * Math.exp(-((x + 13) ** 2 + (y + 17) ** 2) / (2 * 35 ** 2));
                const green = 255 * intensity * shade;
                const offset = (row * size + column) * 4;
                pixels[offset] = pixels[offset + 2] = Math.floor(green * (0.02 + 0.05 * body));
                pixels[offset + 1] = Math.floor(green);
                pixels[offset + 3] = 255;
            }
        }

        context.putImageData(image, 0, 0);
        this.cache.set(mode, texture);
        return texture;
    }

    drawEyes(frame, centres, chase) {
        const ctx = this.ctx;
        const { time, angerAge, openings, offsets, motion } = frame;
        const bob = motion ? Math.sin(time * 1.9) * 0.9 : 0;
        ctx.globalCompositeOperation = "lighter";
        for (const [mode, opacity] of frame.layers) {
            if (opacity <= 0.001) continue;
            const lens = this.lens(mode);
            const angry = mode === "angry";
            const sad = mode === "sad" || mode === "error" || mode === "worried";
            const melancholy = mode === "melancholy" || mode === "bored" || mode === "tired";
            const tremble = motion && angry ? 1.5 + 2.8 * Math.exp(-angerAge * 1.6) : 0;
            for (let side = 0; side < centres.length; side += 1) {
                const [x, y] = centres[side];
                const opening = mode === "sleep" ? 1 : Math.max(0.05, openings[side]);

                ctx.save();
                ctx.translate(x + chase + Math.sin(time * 43 + side) * tremble, y + bob + Math.sin(time * 37 + side * 0.7) * tremble);
                ctx.scale(1, opening);

                if (angry && motion) ctx.rotate(Math.sin(time * 5 + side) * 0.035);
                if (sad && motion) {
                    ctx.scale(1, 1 + 0.035 * Math.sin(time * 1.5 + side * 0.2));
                }
                if (melancholy) {
                    ctx.translate(0, side === 0 ? -5 : 9 + (motion ? 1.5 * Math.sin(time * 1.1) : 0));
                    ctx.rotate(side === 0 ? (motion ? -0.015 * Math.sin(time * 1.1) : 0) : 0.2 + (motion ? 0.025 * Math.sin(time * 1.1) : 0));
                }
                if (mode === "sleep" && motion) ctx.scale(1, 1 + 0.05 * Math.sin(time * 0.8));
                if (mode === "pull") {
                    const [dx, dy] = offsets[side];
                    const distance = Math.hypot(dx, dy);
                    const angle = Math.atan2(dy, dx);
                    ctx.rotate(angle);
                    ctx.scale(1 + distance / 400, 1 - distance / 700);
                    ctx.rotate(-angle);
                }
                if (mode === "curious") ctx.scale(side === 0 ? 0.9 : 1.06, side === 0 ? 0.83 : 1.08);
                if (mode === "attentive" && motion) {
                    const interest = Math.sin(time * 2.4 + side * 0.45);
                    ctx.translate(0, interest * 1.3);
                    ctx.scale(1 + 0.012 * interest, 1 + 0.018 * interest);
                }
                if (mode === "success") {
                    const lift = motion ? Math.sin(Math.PI * Math.min(1, frame.stateAge / 0.7)) : 0.65;
                    ctx.translate(0, -4 * lift);
                    ctx.scale(1 + 0.03 * lift, 1 + 0.09 * lift);
                }
                if ((angry || sad) && side === 1) ctx.scale(-1, 1);

                ctx.globalAlpha = opacity * (mode === "tired" ? 0.85 : 1);
                ctx.drawImage(lens, -96, -96);
                ctx.restore();
            }
        }
        ctx.globalCompositeOperation = "source-over";
    }

    drawDetails({ layers, time, motion }) {
        const ctx = this.ctx;
        for (const [mode, opacity] of layers) {
            if (mode === "sleep") {
                for (let index = 0; index < 3; index += 1) {
                    const phase = ((motion ? time * 0.37 : 0.4) + index / 3) % 1;
                    ctx.font = (13 + phase * 9) + "px sans-serif";
                    ctx.fillStyle = "rgba(140,240,156," + Math.sin(phase * Math.PI) * opacity * 0.75 + ")";
                    ctx.fillText(index < 2 ? "z" : "Z", 365 + phase * 35, 90 - phase * 70);
                }
            }
            if (mode === "thinking") {
                for (let index = 0; index < 3; index += 1) {
                    const alpha = (motion ? 0.25 + 0.65 * Math.max(0, Math.sin(time * 4 - index * 0.9)) : 0.6) * opacity;
                    ctx.fillStyle = "rgba(120,230,138," + alpha + ")";
                    ctx.beginPath();
                    ctx.arc(222 + index * 18, 178, 3, 0, Math.PI * 2);
                    ctx.fill();
                }
            }
        }
    }

    glow(path, width, alpha) {
        const ctx = this.ctx;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        for (const [spread, strength] of [[7, 0.025], [3, 0.1], [0, 0.8]]) {
            ctx.beginPath();
            path(ctx);
            ctx.lineWidth = width + spread;
            ctx.strokeStyle = "rgba(110,237,140," + alpha * strength + ")";
            ctx.stroke();
        }
    }

    line(points, width, alpha) {
        this.glow((ctx) => {
            ctx.moveTo(...points[0]);
            for (const position of points.slice(1)) ctx.lineTo(...position);
        }, width, alpha);
    }

    drawScene(scene) {
        if (!scene) return;
        const [x, y] = scene.point;
        const { age, alpha } = scene;

        if (scene.kind === "star") {
            if (age < 1.1 || age > 2.7) this.line([[x + 17, y - 22], [x + 6, y - 8]], 1.3, alpha * 0.5);
            this.glow((ctx) => {
                for (let index = 0; index < 8; index += 1) {
                    const angle = -Math.PI / 2 + index * Math.PI / 4;
                    const radius = index % 2 === 0 ? 9 : 3.2;
                    const point = [x + Math.cos(angle) * radius, y + Math.sin(angle) * radius];
                    if (index === 0) ctx.moveTo(...point);
                    else ctx.lineTo(...point);
                }
                ctx.closePath();
            }, 1.8, alpha);
        } else if (scene.kind === "bug") {
            this.glow((ctx) => ctx.arc(x, y, 5, 0, Math.PI * 2), 1.6, alpha);
            for (let index = 0; index < 3; index += 1) {
                const dx = (index - 1) * 4;
                const wiggle = Math.sin(age * 30 + index) * 2;
                this.line([[x + dx, y], [x + dx - 3, y - 6 - wiggle]], 1, alpha * 0.8);
                this.line([[x + dx, y], [x + dx + 3, y + 6 + wiggle]], 1, alpha * 0.8);
            }
            this.line([[x + 4, y - 2], [x + 9, y - 5], [x + 11, y - 4]], 1, alpha);
        } else {
            const ctx = this.ctx;
            ctx.beginPath();
            ctx.roundRect(x, y, 126, 55, 6);
            ctx.fillStyle = "rgba(1,4,2," + alpha * 0.9 + ")";
            ctx.fill();
            this.glow((path) => path.roundRect(x, y, 126, 55, 6), 1.4, alpha);
            this.line([[x + 1, y + 13], [x + 125, y + 13]], 1, alpha * 0.7);
            for (let index = 0; index < 3; index += 1) {
                this.glow((path) => path.arc(x + 10 + index * 8, y + 7, 1.6, 0, Math.PI * 2), 1.1, alpha * 0.85);
            }
        }
    }

    draw(frame) {
        const ctx = this.ctx;
        const { width, height, eyeCentres, clamp } = NovaMotion;
        const centres = eyeCentres(frame.gaze, frame.lookStrength, frame.offsets);
        let chase = 0;
        if (frame.scene?.kind === "window" && frame.scene.age > 2.5) {
            // In the browser the fleeing mini-window leads the lenses to the canvas edge.
            chase = 81 * Math.sin(Math.PI * clamp((frame.scene.age - 2.5) / 1.7, 0, 1));
        }

        ctx.fillStyle = "#000";
        ctx.fillRect(0, 0, width, height);
        this.drawEyes(frame, centres, chase);
        this.drawDetails(frame);
        this.drawScene(frame.scene);
    }
}
