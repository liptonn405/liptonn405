"use strict";

const novaCompanion = (() => {
    const { width, height, clamp, between, smooth, shuffle, eyeCentres, EyeSprings, Personality, SecretScenes } = NovaMotion;
    const time = () => performance.now() / 1000;
    const priority = { ambient: 1, awake: 2, look: 3, thinking: 5, result: 5, angry: 6 };
    const sleepTimes = { playful: 60, calm: 40, sleepy: 28 };
    const emotionIntervals = { playful: [8, 15], calm: [12, 24], sleepy: [21, 36] };
    const emotionDurations = { playful: [1.2, 2.4], calm: [2.2, 3.5], sleepy: [3, 4.5] };
    const stateNames = {
        idle: "спокойствие", sleep: "сон", tired: "сонливость", wake: "пробуждение",
        curious: "любопытство", attentive: "внимание", thinking: "задумчивость",
        surprise: "удивление", sad: "недовольство", suspicious: "настороженность",
        melancholy: "меланхолия", angry: "злость", wink: "подмигивание", success: "доволен", pull: "игра",
    };
    const moodNames = { playful: "игривый", calm: "спокойный", sleepy: "сонный" };

    class Mind {
        constructor(now) {
            this.personality = new Personality();
            this.springs = new EyeSprings();
            this.secrets = new SecretScenes(now);
            this.started = this.lastTick = this.lastActivity = now;
            this.state = "idle";
            this.changed = this.angerStarted = now;
            this.from = [];
            this.gaze = [0, 0];
            this.lookStrength = 0;
            this.openings = [1, 1];
            this.nextBlink = now + between(2.5, 5);
            this.nextEmotion = now + between(10, 18);
            this.blinkStarted = null;
            this.randomBag = [];
            this.clicks = [];
            this.manualSleep = false;
            this.winkSide = 0;
            this.request("wake", now, 2.6, priority.awake);
        }

        request(mode, now, duration, level, target) {
            if (this.manualSleep || (this.reaction && now < this.reaction.until && this.reaction.level > level)) return false;
            if (level > priority.ambient) this.secrets.cancel(now);
            this.reaction = { mode, until: now + duration, level, target };
            return true;
        }

        wake(now, force = false) {
            this.lastActivity = now;
            if (force) {
                this.manualSleep = false;
                this.reaction = null;
            }
            if (!this.manualSleep && (force || this.state === "sleep" || this.state === "tired")) {
                this.request("wake", now, 1.4, priority.awake);
            }
        }

        sleep(now) {
            this.manualSleep = true;
            this.reaction = null;
            this.springs.release();
            this.secrets.cancel(now);
        }

        reset(now) {
            this.manualSleep = false;
            this.reaction = null;
            this.lastActivity = now;
            this.secrets.cancel(now);
        }

        click(now) {
            this.wake(now, this.manualSleep);
            this.personality.record("click");
            this.clicks = this.clicks.filter((stamp) => now - stamp < 2);
            this.clicks.push(now);
            if (this.clicks.length >= 5) {
                this.request("angry", now, 4, priority.angry);
                this.clicks.length = 0;
            } else {
                this.request("curious", now, 1.35, priority.look);
            }
        }

        overpull(now) {
            this.personality.record("overpull");
            this.request("angry", now, 4, priority.angry);
        }

        randomEmotion(now, mood) {
            if (!this.randomBag.length) {
                const first = mood === "sleepy" ? ["tired", "melancholy", "curious"] : ["curious", "melancholy", "suspicious"];
                this.randomBag = shuffle([...first, "sad", "wink", "surprise"]);
                if (this.randomBag.at(-1) === this.lastRandom) this.randomBag.reverse();
            }
            const mode = this.randomBag.pop();
            this.lastRandom = mode;
            this.winkSide = Math.random() < 0.5 ? 0 : 1;
            this.request(mode, now, mode === "wink" ? 1.1 : between(...emotionDurations[mood]), priority.ambient);
            this.nextEmotion = now + between(...emotionIntervals[mood]);
        }

        layers(now) {
            const blend = smooth((now - this.changed) / 0.28);
            if (!this.from.length || blend >= 1) return [[this.state, 1]];
            const blended = new Map(this.from.map(([mode, weight]) => [mode, weight * (1 - blend)]));
            blended.set(this.state, (blended.get(this.state) || 0) + blend);
            return [...blended].filter(([, weight]) => weight > 0.002);
        }

        change(mode, now) {
            if (mode === this.state) return;
            this.from = this.layers(now);
            this.state = mode;
            this.changed = now;
            if (mode === "angry") this.angerStarted = now;
            if (["sleep", "wake", "wink"].includes(mode)) this.blinkStarted = null;
        }

        updateOpenings(now, mood, motion) {
            let opening = 1;
            const elapsed = now - this.changed;
            if (!motion) {
                this.blinkStarted = null;
            } else if (this.state === "wake") {
                opening = 0.05 + 0.95 * smooth(elapsed / 1.25);
            } else if (this.state === "wink") {
                const closed = elapsed < 0.18 ? smooth(elapsed / 0.18) : 1 - smooth((elapsed - 0.27) / 0.3);
                this.openings = [1, 1];
                this.openings[this.winkSide] = 1 - 0.95 * closed;
                return;
            } else if (this.state !== "sleep") {
                if (this.blinkStarted === null && now >= this.nextBlink) this.blinkStarted = now;
                if (this.blinkStarted !== null) {
                    const blink = now - this.blinkStarted;
                    if (blink < 0.11) opening = 1 - 0.95 * smooth(blink / 0.11);
                    else if (blink < 0.15) opening = 0.05;
                    else if (blink < 0.31) opening = 0.05 + 0.95 * smooth((blink - 0.15) / 0.16);
                    else {
                        this.blinkStarted = null;
                        const pace = mood === "playful" ? 0.85 : mood === "sleepy" ? 1.2 : 1;
                        this.nextBlink = now + between(3, 6) * pace;
                    }
                }
            }
            this.openings = [opening, opening];
        }

        updateGaze(now, dt, scene, motion) {
            if (!motion) {
                this.gaze = [0, 0];
                this.lookStrength = 0;
                return;
            }

            const age = now - this.started;
            const following = !this.chatThinking && Boolean(this.reaction?.target) && this.springs.held === null;
            let target = [0.55 * Math.sin(age * 0.45), 0.16 * Math.sin(age * 0.31)];
            switch (this.state) {
                case "sleep": target = [0, 0.25]; break;
                case "angry": target = [0, -0.1]; break;
                case "sad": target = [0, 0.1]; break;
                case "thinking": target = [this.chatThinking ? -0.38 : 0.65, -0.5]; break;
                case "wake": target = [0.6 * Math.sin((now - this.changed) * 3), -0.1]; break;
                case "curious": target = [0.55, -0.35]; break;
                case "suspicious": target = [-0.55, 0]; break;
                case "tired":
                case "melancholy": target = [-0.35 + 0.12 * Math.sin(age * 0.65), 0.22]; break;
                case "pull": target = this.gaze; break;
            }
            if (following) target = this.reaction.target;
            if (scene) target = scene.gaze;

            const alpha = 1 - Math.exp(-dt * (following ? 15 : 8));
            for (let axis = 0; axis < 2; axis += 1) this.gaze[axis] += (target[axis] - this.gaze[axis]) * alpha;
            const strength = this.springs.held !== null ? this.lookStrength : scene ? 0.55 : following || this.chatThinking ? 1 : 0;
            this.lookStrength += (strength - this.lookStrength) * (1 - Math.exp(-dt * 12));
        }

        tick(now, motion) {
            const dt = clamp(now - this.lastTick, 0, 0.35);
            this.lastTick = now;
            this.personality.advance(dt, now);
            const mood = this.personality.mood;
            if (this.springs.moving) this.springs.advance(dt, mood);
            if (this.reaction && now >= this.reaction.until) this.reaction = null;

            const idle = now - this.lastActivity;
            const sleepAfter = sleepTimes[mood];
            const base = this.manualSleep || idle >= sleepAfter ? "sleep" : idle >= sleepAfter - 6 ? "tired" : "idle";
            const resting = base === "idle" && !this.chatThinking && !this.reaction && !this.pressed && !this.springs.moving;
            this.scene = this.secrets.update(now, motion && resting && idle >= 3);
            if (resting && !this.scene && now >= this.nextEmotion) this.randomEmotion(now, mood);

            let mode = this.reaction?.mode ?? this.scene?.mode ?? base;
            if (this.chatThinking) mode = this.springs.held === null ? "thinking" : "pull";
            else if (this.manualSleep) mode = "sleep";
            else if (this.springs.held !== null) mode = "pull";
            this.change(mode, now);
            this.updateOpenings(now, mood, motion);
            this.updateGaze(now, dt, this.scene, motion);

            return {
                layers: this.layers(now),
                openings: this.openings,
                gaze: this.gaze,
                offsets: this.springs.positions,
                lookStrength: this.lookStrength,
                angerAge: now - this.angerStarted,
                stateAge: now - this.changed,
                time: now - this.started,
                scene: this.scene,
                motion,
            };
        }

        frameRate(now, motion) {
            if (!motion) return 4;
            if (this.state === "sleep" && now - this.changed >= 0.35) return 4;
            if (this.chatThinking || this.reaction || this.scene || this.springs.moving || this.blinkStarted !== null
                || now - this.changed < 0.35 || now + 0.055 >= this.nextBlink) return 60;
            return 20;
        }
    }

    const robot = document.getElementById("nova");
    const face = robot.querySelector(".nova-face");
    const about = document.getElementById("nova-about");
    const message = robot.querySelector(".nova-message");
    const motionPreference = matchMedia("(prefers-reduced-motion: reduce)");
    const renderer = new NovaRenderer(face.querySelector("canvas"));
    const mind = new Mind(time());
    let inView = false;
    let frameId = null;
    let tickId = null;
    let drawn = -Infinity;
    let lastPointer;
    let nextApproach = 0;
    let nextSurprise = 0;
    let nextElementLook = 0;
    let lastElement;
    let press;
    let messageId;
    let lastMessage;
    let messageAt = -Infinity;
    let welcomeName = robot.dataset.welcomeName;
    let welcomeReactionAt = null;
    delete robot.dataset.welcomeName;
    const visible = () => inView && !document.hidden;

    function clearThought() {
        clearTimeout(messageId);
        message.textContent = "";
        message.removeAttribute("data-visible");
    }

    function think(text, duration = 3000) {
        const now = time();
        if (mind.chatThinking || !visible() || (text === lastMessage && now - messageAt < 12)) return;
        lastMessage = text;
        messageAt = now;
        message.textContent = text;
        message.dataset.visible = "";
        clearTimeout(messageId);
        messageId = setTimeout(clearThought, duration);
    }

    function setChatThinking(active) {
        mind.chatThinking = active;
        const now = time();
        mind.lastActivity = now;
        if (active) {
            mind.secrets.cancel(now);
            clearThought();
        }
        redraw();
    }

    function cancelDraw() {
        cancelAnimationFrame(frameId);
        clearTimeout(tickId);
        frameId = tickId = null;
    }

    function publishState() {
        const mood = mind.personality.mood;
        if (robot.dataset.state !== mind.state) robot.dataset.state = mind.state;
        if (robot.dataset.mood !== mood) robot.dataset.mood = mood;
        const scene = mind.scene?.kind;
        if (scene) {
            if (robot.dataset.scene !== scene) robot.dataset.scene = scene;
        } else if (robot.hasAttribute("data-scene")) {
            delete robot.dataset.scene;
        }
    }

    function paint(stamp) {
        frameId = tickId = null;
        if (!visible()) return;

        const now = stamp / 1000;
        const motion = !motionPreference.matches;
        if (welcomeReactionAt !== null && now >= welcomeReactionAt) {
            welcomeReactionAt = null;
            mind.request("success", now, 2.1, priority.result);
        }
        if (now - drawn >= 0.015) {
            renderer.draw(mind.tick(now, motion));
            publishState();
            drawn = now;
        }

        const fps = mind.frameRate(now, motion);
        if (fps === 60) frameId = requestAnimationFrame(paint);
        else tickId = setTimeout(() => paint(performance.now()), 1000 / fps);
    }

    function redraw() {
        if (!visible() || frameId !== null) return;
        clearTimeout(tickId);
        tickId = null;
        frameId = requestAnimationFrame(paint);
    }

    function updateVisibility() {
        if (visible()) {
            const now = time();
            mind.lastTick = now;
            mind.wake(now);
            if (welcomeName) {
                if (mind.manualSleep) mind.wake(now, true);
                welcomeReactionAt = now + (mind.reaction?.mode === "wake" && !motionPreference.matches ? 1.25 : 0);
                think("Привет, " + welcomeName + "!");
                welcomeName = null;
            }
            redraw();
        } else {
            cancelDraw();
            clearThought();
            finishPress(false);
            mind.secrets.cancel(time());
            mind.scene = null;
            publishState();
        }
    }

    function pointOnFace(clientX, clientY, bounds = face.getBoundingClientRect()) {
        return [(clientX - bounds.left) * width / bounds.width, (clientY - bounds.top) * height / bounds.height];
    }

    function pointGaze([x, y]) {
        return [clamp((x - width / 2) / 160, -1, 1), clamp((y - height / 2) / 95, -1, 1)];
    }

    function lookAt(target, now, duration = 1.5, level = priority.look) {
        if (!visible() || mind.manualSleep || motionPreference.matches || press) return;
        const bounds = target.getBoundingClientRect();
        const point = pointOnFace(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
        mind.wake(now);
        if (mind.request("attentive", now, duration, level, pointGaze(point))) redraw();
    }

    function movePointer(event) {
        if (!visible() || press || event.pointerType !== "mouse") return;
        const now = time();
        if (lastPointer && now - lastPointer.time < 0.04) return;
        const wasSleeping = ["sleep", "tired"].includes(mind.state);
        mind.wake(now);
        if (wasSleeping && !mind.manualSleep) {
            nextApproach = Math.max(nextApproach, now + 0.9);
            nextSurprise = Math.max(nextSurprise, now + 0.9);
            redraw();
        }

        const speed = lastPointer
            ? Math.hypot(event.clientX - lastPointer.x, event.clientY - lastPointer.y) / (now - lastPointer.time)
            : 0;
        lastPointer = { x: event.clientX, y: event.clientY, time: now };
        if (mind.manualSleep || motionPreference.matches) return;
        const bounds = face.getBoundingClientRect();
        const near = event.clientX >= bounds.left - 46 && event.clientX <= bounds.right + 46
            && event.clientY >= bounds.top - 46 && event.clientY <= bounds.bottom + 46;

        const quick = speed > 1650 && now >= nextSurprise;
        if (near && (quick || now >= nextApproach)) {
            const target = pointGaze(pointOnFace(event.clientX, event.clientY, bounds));
            if (mind.request(quick ? "surprise" : "attentive", now, quick ? 1.6 : 1.2, priority.look, target)) {
                mind.reaction.pointer = true;
                nextApproach = now + 3.8;
                if (quick) nextSurprise = now + 3.8;
                redraw();
            }
        } else if (mind.reaction?.pointer && now < mind.reaction.until) {
            if (near) {
                mind.reaction.target = pointGaze(pointOnFace(event.clientX, event.clientY, bounds));
            } else {
                mind.reaction.until = Math.min(mind.reaction.until, now + 0.25);
            }
        }
    }

    function finishPress(clicked, point) {
        if (!press) return;
        const now = time();
        if (point) movePress(point, now);
        const ended = press;
        press = null;
        mind.pressed = false;
        const held = mind.springs.release();
        if (face.hasPointerCapture(ended.id)) face.releasePointerCapture(ended.id);
        if (clicked && !ended.broken) {
            if (ended.distance < 6 && now - ended.started < 0.65) mind.click(now);
            else if (held) mind.personality.record("gentle");
        }
        redraw();
    }

    function movePress(point, now) {
        press.distance = Math.max(press.distance, Math.hypot(point[0] - press.point[0], point[1] - press.point[1]));
        if (mind.springs.move(point)) {
            press.broken = true;
            mind.overpull(now);
        }
    }

    face.addEventListener("pointerdown", (event) => {
        if (event.button !== 0 || !event.isPrimary || press) return;
        const now = time();
        const point = pointOnFace(event.clientX, event.clientY);
        press = { point, started: now, id: event.pointerId, distance: 0, broken: false };
        mind.pressed = true;
        mind.secrets.cancel(now);
        mind.wake(now, mind.manualSleep);
        if (!motionPreference.matches) {
            const centres = eyeCentres(mind.gaze, mind.lookStrength, mind.springs.positions);
            mind.springs.press(point, centres);
        }
        face.setPointerCapture(event.pointerId);
        redraw();
    });
    face.addEventListener("pointermove", (event) => {
        if (press?.id !== event.pointerId) return;
        movePress(pointOnFace(event.clientX, event.clientY), time());
        if (frameId === null) redraw();
    });
    face.addEventListener("pointerup", (event) => {
        if (press?.id === event.pointerId) finishPress(true, pointOnFace(event.clientX, event.clientY));
    });
    for (const event of ["pointercancel", "lostpointercapture"]) {
        face.addEventListener(event, (input) => {
            if (press?.id === input.pointerId) finishPress(false);
        });
    }
    face.addEventListener("click", (event) => {
        if (event.detail === 0) {
            mind.click(time());
            redraw();
        }
    });
    face.addEventListener("contextmenu", (event) => {
        if (press) event.preventDefault();
    });

    document.addEventListener("pointermove", movePointer, { passive: true });
    function noteActivity() {
        const asleep = ["sleep", "tired"].includes(mind.state);
        mind.wake(time());
        if (asleep && !mind.manualSleep) redraw();
    }
    for (const event of ["pointerdown", "keydown", "scroll"]) {
        window.addEventListener(event, noteActivity, { passive: true });
    }

    function noticeElement(event) {
        if (!visible() || !(event.target instanceof Element)) return;
        const target = event.target.closest("a[href], button:not([disabled]), input");
        const now = time();
        if (!target || target === lastElement || robot.contains(target) || now < nextElementLook) return;
        lastElement = target;
        nextElementLook = now + 3.2;
        lookAt(target, now, 0.95);
    }
    document.addEventListener("pointerover", noticeElement, { passive: true });
    document.addEventListener("focusin", noticeElement);

    document.addEventListener("portfolio:activity", ({ detail }) => {
        if (detail.target) lookAt(detail.target, time(), 1.5, priority.result);
    });
    document.addEventListener("portfolio:terminal", ({ detail }) => {
        const now = time();
        if (detail.type !== "typing" && message.textContent === "···") clearThought();
        switch (detail.type) {
            case "opened":
                mind.wake(now);
                mind.request("curious", now, 1.8, priority.look);
                break;
            case "typing":
                mind.wake(now);
                if (mind.request("thinking", now, 0.9, priority.thinking, [0.65, -0.5])) think("···", 1100);
                break;
            case "success":
                if (detail.command === "nova") return;
                if (detail.command === "open" && document.getElementById("gallery-viewer").open) return;
                mind.request("success", now, 2.1, priority.result);
                break;
            case "unknown":
            case "error":
                mind.request("sad", now, 2.1, priority.result);
                break;
            case "denied":
                mind.request("angry", now, 2.4, priority.angry);
                break;
            case "exited":
                mind.reset(now);
                clearThought();
                break;
        }
        redraw();
    });

    function openAbout() {
        if (!about.open) about.showModal();
    }

    robot.querySelector(".nova-about-button").addEventListener("click", openAbout);
    about.querySelector(".nova-about-close").addEventListener("click", () => about.close());

    document.addEventListener("visibilitychange", updateVisibility);
    window.addEventListener("pagehide", () => {
        cancelDraw();
        mind.personality.save(time());
    });
    window.addEventListener("pageshow", updateVisibility);
    motionPreference.addEventListener("change", () => {
        if (motionPreference.matches) finishPress(false);
        redraw();
    });
    if ("IntersectionObserver" in window) {
        const observer = new IntersectionObserver(([entry]) => {
            inView = entry.isIntersecting;
            updateVisibility();
        });
        observer.observe(robot);
    } else {
        inView = true;
        updateVisibility();
    }

    const actions = {
        help: () => [
            "nova help    — список команд", "nova hello   — поздороваться", "nova status  — состояние и настроение",
            "nova sleep   — режим сна", "nova wake    — разбудить NOVA", "nova about   — о проекте",
        ],
        hello() {
            mind.click(time());
            think("Привет!");
            redraw();
            return ["Привет!"];
        },
        status: () => ["Состояние: " + stateNames[mind.state] + ". Настроение: " + moodNames[mind.personality.mood] + "."],
        sleep() {
            mind.sleep(time());
            clearThought();
            redraw();
            return ["Entering sleep mode..."];
        },
        wake() {
            mind.wake(time(), true);
            redraw();
            return ["Waking up. Система готова."];
        },
        about: () => Array.from(about.querySelectorAll(".nova-about-copy p"), readPortfolioText),
    };

    return { openAbout, setChatThinking, actions: Object.freeze(actions) };
})();
