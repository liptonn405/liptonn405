"use strict";

(() => {
    const robot = document.getElementById("nova");
    const form = robot.querySelector(".nova-chat-form");
    const input = form.elements.message;
    const send = form.querySelector(".nova-chat-send");
    const bubble = robot.querySelector(".nova-chat-bubble");
    const reply = robot.querySelector(".nova-chat-reply");
    const status = robot.querySelector(".nova-chat-status");
    const header = document.querySelector(".site-header");
    const rail = robot.closest(".widget-rail");
    const glyphs = robot.querySelectorAll(".nova-chat-glyphs");
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter() : null;
    const alphabet = "01ABCDEFGXYZλ∆#%@$*+=_";
    const fallbackError = "Не удалось получить ответ NOVA. Попробуй ещё раз.";
    let waiting = false;
    let glyphTimer;
    let typingFrame;
    let positionFrame;

    function updateSend() {
        send.disabled = waiting || !input.value.trim();
    }

    function placeBubble() {
        positionFrame = undefined;
        if (!bubble.dataset.state || !robot.getClientRects().length) return;
        const bounds = robot.getBoundingClientRect();
        const visibleTop = window.visualViewport?.offsetTop ?? 0;
        const topLimit = Math.max(visibleTop, header.getBoundingClientRect().bottom) + 10;
        const width = bounds.width - 12;
        const beside = bounds.left >= width + 24;
        const railTop = rail.getBoundingClientRect().top;
        // Keep the cloud clear of the menu when there is room beside it or above it.
        const anchorTop = !beside && railTop >= topLimit + 90 ? railTop : bounds.top;
        const anchor = Math.max(anchorTop - 12, topLimit + 78);
        bubble.style.setProperty("--chat-left", (beside ? bounds.left - width - 8 : bounds.left + 6) + "px");
        bubble.style.setProperty("--chat-width", width + "px");
        bubble.style.setProperty("--chat-bottom", window.innerHeight - anchor + "px");
        bubble.style.setProperty("--chat-space", anchor - topLimit + "px");
    }

    function schedulePlacement() {
        if (bubble.dataset.state && positionFrame === undefined) positionFrame = requestAnimationFrame(placeBubble);
    }

    function drawGlyphs() {
        for (const row of glyphs) {
            row.textContent = Array.from({ length: 14 }, (_, index) =>
                index % 4 === 3 ? " " : alphabet[Math.floor(Math.random() * alphabet.length)]
            ).join("");
        }
    }

    function updateGlyphAnimation() {
        clearInterval(glyphTimer);
        if (!waiting) return;
        drawGlyphs();
        if (!motion.matches && !document.hidden) glyphTimer = setInterval(drawGlyphs, 130);
    }

    function closeBubble() {
        if (waiting || !bubble.dataset.state) return;
        cancelAnimationFrame(typingFrame);
        delete bubble.dataset.state;
        bubble.setAttribute("aria-hidden", "true");
        reply.removeAttribute("tabindex");
    }

    function showReply(text, error) {
        status.textContent = text;
        bubble.dataset.state = error ? "error" : "reply";
        reply.textContent = "";
        reply.tabIndex = 0;
        reply.scrollTop = 0;
        placeBubble();
        if (error || motion.matches || document.hidden) {
            reply.textContent = text;
            return;
        }

        const letters = segmenter ? Array.from(segmenter.segment(text), ({ segment }) => segment) : Array.from(text);
        const duration = Math.min(2300, Math.max(350, letters.length * 22));
        const start = performance.now();
        let shown = 0;
        function type(now) {
            const count = motion.matches || document.hidden ? letters.length
                : Math.min(letters.length, Math.max(1, Math.floor((now - start) / duration * letters.length)));
            if (count > shown) {
                reply.textContent = letters.slice(0, count).join("");
                shown = count;
            }
            if (shown < letters.length) typingFrame = requestAnimationFrame(type);
        }
        typingFrame = requestAnimationFrame(type);
    }

    form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const message = input.value.trim();
        if (waiting || !message) return;
        cancelAnimationFrame(typingFrame);

        waiting = true;
        input.value = "";
        updateSend();
        reply.removeAttribute("tabindex");
        bubble.dataset.state = "thinking";
        bubble.setAttribute("aria-hidden", "false");
        status.textContent = "NOVA думает…";
        placeBubble();
        novaCompanion.setChatThinking(true);
        updateGlyphAnimation();

        const started = performance.now();
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 28000);
        let text;
        let error = false;
        try {
            const response = await fetch(form.action, {
                method: "POST",
                headers: { "Content-Type": "application/json", "X-CSRF-Token": form.elements.csrf_token.value },
                body: JSON.stringify({ message }),
                signal: controller.signal,
            });
            const isJson = response.headers.get("Content-Type")?.includes("application/json");
            const data = isJson ? await response.json() : null;
            if (!response.ok || typeof data?.reply !== "string" || !data.reply.trim()) {
                error = true;
                text = response.status === 400 && !isJson
                    ? "Сессия формы устарела. Обнови страницу и попробуй снова."
                    : fallbackError;
                if (typeof data?.error === "string" && data.error.trim()) text = data.error;
            } else {
                text = data.reply;
            }
        } catch (issue) {
            error = true;
            text = issue.name === "AbortError" ? "NOVA не успел ответить. Попробуй ещё раз." : fallbackError;
        } finally {
            clearTimeout(timeout);
        }

        const remaining = motion.matches ? 0 : 360 - (performance.now() - started);
        if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
        waiting = false;
        if (error && !input.value) input.value = message;
        updateSend();
        updateGlyphAnimation();
        novaCompanion.setChatThinking(false);
        showReply(text, error);
    });

    input.addEventListener("input", updateSend);
    robot.addEventListener("keydown", (event) => {
        if (event.key !== "Escape" || waiting || !bubble.dataset.state) return;
        event.preventDefault();
        event.stopPropagation();
        if (reply.contains(document.activeElement)) input.focus({ preventScroll: true });
        closeBubble();
    });
    document.addEventListener("pointerdown", (event) => {
        if (!robot.contains(event.target)) closeBubble();
    }, { passive: true });
    window.addEventListener("resize", schedulePlacement, { passive: true });
    document.addEventListener("scroll", schedulePlacement, { capture: true, passive: true });
    window.visualViewport?.addEventListener("resize", schedulePlacement);
    window.visualViewport?.addEventListener("scroll", schedulePlacement);
    if ("ResizeObserver" in window) {
        const observer = new ResizeObserver(schedulePlacement);
        observer.observe(rail);
    }
    motion.addEventListener("change", updateGlyphAnimation);
    document.addEventListener("visibilitychange", updateGlyphAnimation);
    form.hidden = false;
    updateSend();
})();
