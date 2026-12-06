"use strict";

const portfolioAccount = (() => {
    const account = document.querySelector(".account");
    const menu = account.querySelector(".account-menu");

    if (menu) {
        document.addEventListener("pointerdown", (event) => {
            if (menu.open && !menu.contains(event.target)) menu.open = false;
        });
        document.addEventListener("keydown", (event) => {
            if (!menu.open || event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog:modal")) return;
            event.preventDefault();
            menu.open = false;
            menu.querySelector("summary").focus();
        });
    }

    async function status() {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 6000);
        try {
            const response = await fetch(account.dataset.statusUrl, {
                credentials: "same-origin",
                cache: "no-store",
                headers: { Accept: "application/json" },
                signal: controller.signal,
            });
            if (!response.ok) throw new Error("Status request failed.");
            return await response.json();
        } catch {
            throw new PortfolioShellError("Не удалось получить статус с сервера.");
        } finally {
            clearTimeout(timeout);
        }
    }

    function login() {
        window.location.assign(account.dataset.loginUrl);
    }

    function logout() {
        const form = account.querySelector(".account-logout");
        if (!form) return false;
        form.requestSubmit();
        return true;
    }

    return { status, login, logout };
})();
