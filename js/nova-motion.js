"use strict";

// Browser ports of EyeSprings, Personality and SecretScenes from desktop NOVA.
const NovaMotion = (() => {
    const width = 480;
    const height = 220;
    const gripLimit = 120;
    const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
    const between = (min, max) => min + Math.random() * (max - min);
    const smooth = (value) => {
        const part = clamp(value, 0, 1);
        return part * part * (3 - 2 * part);
    };

    function shuffle(items) {
        for (let index = items.length - 1; index > 0; index -= 1) {
            const other = Math.floor(Math.random() * (index + 1));
            [items[index], items[other]] = [items[other], items[index]];
        }
        return items;
    }

    function eyeCentres(gaze, strength, offsets) {
        return [157, 323].map((x, index) => [
            clamp(x + gaze[0] * (16 + 74 * strength) + offsets[index][0], 52, width - 52),
            clamp(110 + gaze[1] * (11 + 37 * strength) + offsets[index][1], 60, height - 60),
        ]);
    }

    class EyeSprings {
        constructor() {
            this.positions = [[0, 0], [0, 0]];
            this.velocities = [[0, 0], [0, 0]];
            this.held = null;
            this.target = [0, 0];
        }

        press(point, centres) {
            const distances = centres.map(([x, y]) => ((point[0] - x) / 58) ** 2 + ((point[1] - y) / 65) ** 2);
            const index = distances[0] <= distances[1] ? 0 : 1;
            this.held = distances[index] <= 1 ? index : null;
            this.origin = point;
            this.startOffset = (this.held === null ? [0, 0] : this.positions[index]).slice();
            this.target = this.startOffset;
            return this.held !== null;
        }

        move(point) {
            if (this.held === null) return false;

            const dx = point[0] - this.origin[0];
            const dy = point[1] - this.origin[1];
            const distance = Math.hypot(dx, dy);
            if (distance > gripLimit) {
                this.breakGrip([dx / distance, dy / distance]);
                return true;
            }

            const elastic = 58 * (1 - Math.exp(-distance / 58)) / Math.max(0.001, distance);
            this.target = [this.startOffset[0] + dx * elastic, this.startOffset[1] + dy * elastic];
            return false;
        }

        breakGrip(direction) {
            if (this.held === null) return false;
            const [dx, dy] = this.positions[this.held];
            const length = Math.hypot(dx, dy);
            const [x, y] = direction ?? (length > 0.01 ? [dx / length, dy / length] : [1, 0]);
            this.velocities[this.held][0] -= x * 220;
            this.velocities[this.held][1] -= y * 220;
            this.held = null;
            return true;
        }

        release() {
            const held = this.held !== null;
            this.held = null;
            return held;
        }

        advance(dt, mood) {
            let stiffness = 155;
            let damping = 18;
            if (mood === "playful") [stiffness, damping] = [175, 15];
            if (mood === "sleepy") [stiffness, damping] = [120, 19];

            const count = Math.max(1, Math.ceil(dt * 120));
            const step = dt / count;
            for (let iteration = 0; iteration < count; iteration += 1) {
                for (let index = 0; index < 2; index += 1) {
                    const target = this.held === index ? this.target : [0, 0];
                    const position = this.positions[index];
                    const velocity = this.velocities[index];
                    for (let axis = 0; axis < 2; axis += 1) {
                        velocity[axis] += ((target[axis] - position[axis]) * stiffness - velocity[axis] * damping) * step;
                        position[axis] += velocity[axis] * step;
                        if (Math.abs(position[axis]) < 0.015 && Math.abs(velocity[axis]) < 0.05) {
                            position[axis] = 0;
                            velocity[axis] = 0;
                        }
                    }
                }
            }
        }

        get moving() {
            return this.held !== null || this.positions.concat(this.velocities).some((pair) => pair.some((value) => Math.abs(value) > 0.04));
        }
    }

    const storageKey = "portfolio.nova.personality";
    const dayKey = (date = new Date()) => [date.getFullYear(), date.getMonth() + 1, date.getDate()].join("-");
    const validEvents = ["gentle", "click", "overpull", "commit", "push"];

    class Personality {
        constructor() {
            this.reset(dayKey());
            this.lastSave = 0;
            this.nextDayCheck = 0;
            try {
                const saved = JSON.parse(localStorage.getItem(storageKey));
                if (saved?.day === this.day) {
                    if (Number.isFinite(saved.base)) this.base = clamp(saved.base, 0.43, 0.7);
                    for (const kind of validEvents) {
                        const count = saved.counts?.[kind];
                        if (Number.isFinite(count) && count > 0) this.counts[kind] = Math.floor(count);
                    }
                    if (Number.isFinite(saved.minutes)) this.minutes = Math.max(0, saved.minutes);
                    if (Number.isFinite(saved.lastOverpull)) this.lastOverpull = Math.max(0, saved.lastOverpull);
                }
            } catch {
                // Storage can be disabled or unavailable for a local file.
            }
        }

        reset(day) {
            this.day = day;
            this.base = between(0.43, 0.7);
            this.counts = {};
            this.minutes = 0;
            this.lastOverpull = 0;
        }

        get energy() {
            const good = (this.counts.gentle || 0) + (this.counts.click || 0) * 0.25;
            const wins = (this.counts.commit || 0) + (this.counts.push || 0);
            const recovery = this.lastOverpull ? Math.exp(-Math.max(0, Date.now() - this.lastOverpull) / 90000) : 0;
            return clamp(this.base + 0.24 * Math.tanh(good / 7) + 0.14 * Math.tanh(wins / 4)
                - 0.22 * Math.tanh((this.counts.overpull || 0) / 3) * recovery
                - 0.2 * Math.tanh(this.minutes / 180), 0, 1);
        }

        get mood() {
            const energy = this.energy;
            return energy >= 0.65 ? "playful" : energy < 0.34 ? "sleepy" : "calm";
        }

        record(event) {
            this.counts[event] = (this.counts[event] || 0) + 1;
            if (event === "overpull") this.lastOverpull = Date.now();
        }

        advance(dt, now) {
            this.minutes += dt / 60;
            if (now >= this.nextDayCheck) {
                const day = dayKey();
                if (day !== this.day) this.reset(day);
                this.nextDayCheck = now + 60;
            }
            if (now - this.lastSave >= 30) this.save(now);
        }

        save(now) {
            this.lastSave = now;
            try {
                localStorage.setItem(storageKey, JSON.stringify({
                    day: this.day,
                    base: this.base,
                    counts: this.counts,
                    minutes: this.minutes,
                    lastOverpull: this.lastOverpull,
                }));
            } catch {
                // Mood remains live when persistent storage is unavailable.
            }
        }
    }

    const sceneDurations = { star: 4.4, bug: 4.8, window: 4.2 };

    function scenePosition(kind, age) {
        if (kind === "star") {
            if (age < 1.1) {
                const part = smooth(age / 1.1);
                return [448 - 117 * part, 18 + 139 * part];
            }
            if (age < 2.7) return [331, 157 + 2 * Math.sin(age * 5)];
            const part = smooth((age - 2.7) / 1.7);
            return [331 - 180 * part, 157 - 190 * part];
        }
        if (kind === "bug") {
            return [20 + 440 * Math.min(1, age / 4.8), 181 - 78 * Math.exp(-(((age - 2.45) / 0.48) ** 2)) + Math.sin(age * 9) * 2];
        }
        if (age < 1.2) return [25 + 120 * smooth(age / 1.2), 148];
        if (age < 2.5) return [145 + Math.sin((age - 1.2) * 7) * 10, 148];
        return [145 + 350 * smooth((age - 2.5) / 1.7), 148];
    }

    class SecretScenes {
        constructor(now) {
            this.bag = [];
            this.kind = null;
            this.next = now + between(60, 120);
        }

        cancel(now) {
            if (this.kind) {
                this.kind = null;
                this.next = now + between(180, 360);
            }
        }

        update(now, available) {
            if (this.kind && (!available || now - this.started >= sceneDurations[this.kind])) this.cancel(now);
            if (!this.kind && available && now >= this.next) {
                if (!this.bag.length) this.bag = shuffle(["star", "bug", "window"]);
                this.kind = this.bag.pop();
                this.started = now;
            }
            if (!this.kind) return null;

            const age = now - this.started;
            const isWindow = this.kind === "window";
            const [x, y] = scenePosition(this.kind, age);
            let mode = "curious";
            if (this.kind === "star" && age > 1.1 && age < 1.8) mode = "wink";
            if (this.kind === "bug" && age > 2.1 && age < 2.8) mode = "surprise";
            if (isWindow && age > 1.2 && age < 2.5) mode = "angry";

            return {
                kind: this.kind,
                age,
                mode,
                alpha: smooth(age / 0.25) * (1 - smooth((age - sceneDurations[this.kind] + 0.35) / 0.35)),
                point: [x, y],
                gaze: [clamp((x + (isWindow ? 55 : 0) - 240) / 170, -0.9, 0.9),
                    clamp(((isWindow ? 165 : y) - 110) / 75, -0.8, 0.8)],
            };
        }
    }

    return { width, height, clamp, between, smooth, shuffle, eyeCentres, EyeSprings, Personality, SecretScenes };
})();
