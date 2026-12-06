"use strict";

(() => {
    const terminal = document.getElementById("terminal");
    const launchers = Array.from(document.querySelectorAll(".terminal-toggle"));
    const terminalInput = document.getElementById("terminal-input");
    const terminalOutput = terminal.querySelector(".terminal-output");
    const terminalForm = terminal.querySelector(".terminal-form");
    const prompt = terminalForm.querySelector(".terminal-prompt");
    const title = document.getElementById("terminal-title");
    const githubProfile = document.getElementById("github-profile");
    const fs = portfolioFilesystem;
    const historyLimit = 150;
    const storedHistory = readSetting("history");
    const history = Array.isArray(storedHistory)
        ? storedHistory.filter((value) => typeof value === "string" && value.length <= terminalInput.maxLength).slice(-historyLimit)
        : [];
    const editingCommands = new Set(["touch", "mkdir", "rmdir", "rm", "mv", "cp", "chmod", "chown", "sudo", "tee", "ln", "vi", "vim", "nano"]);
    const pathCommands = new Set(["cd", "ls", "tree", "cat", "open"]);
    const accountCommands = ["status", "login", "logout", "whoami"];
    const promptHost = "visitor@portfolio:";
    let cwd = fs.home;
    let historyIndex = history.length;
    let draft = "";
    let launcher = launchers[0];

    function readSetting(key) {
        try {
            return JSON.parse(localStorage.getItem("portfolio.terminal." + key));
        } catch {
            return null;
        }
    }

    function saveSetting(key, value) {
        try {
            localStorage.setItem("portfolio.terminal." + key, JSON.stringify(value));
        } catch {
            // Terminal operation is independent of browser storage availability.
        }
    }

    function updatePrompt() {
        const path = promptHost + fs.promptPath(cwd);
        prompt.textContent = path + "$";
        title.textContent = path;
    }

    function emit(type, command) {
        document.dispatchEvent(new CustomEvent("portfolio:terminal", { detail: { type, command } }));
    }

    function addText(container, text, className = "") {
        const paragraph = document.createElement("p");
        paragraph.className = className;
        paragraph.textContent = text;
        container.append(paragraph);
        return paragraph;
    }

    function addLink(container, source, asURL = false) {
        const link = document.createElement("a");
        link.href = source.href;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = asURL ? source.href : readPortfolioText(source);
        const paragraph = document.createElement("p");
        paragraph.append(link);
        container.append(paragraph);
        return link;
    }

    function printSources(container, sources, asURL = false) {
        for (const source of sources) {
            if (source instanceof HTMLAnchorElement) addLink(container, source, asURL);
            else addText(container, readPortfolioText(source));
        }
    }

    function addSectionText(container, selector) {
        printSources(container, document.querySelectorAll(selector));
    }

    function locate(path) {
        try {
            return fs.resolve(path, cwd);
        } catch (error) {
            if (error instanceof PortfolioShellError) {
                throw new PortfolioShellError(path + ": " + error.message, error.reaction);
            }
            throw error;
        }
    }

    function requireArgs(args, minimum, maximum = Infinity) {
        if (args.length < minimum) throw new PortfolioShellError("Missing operand");
        if (args.length > maximum) throw new PortfolioShellError("Too many arguments");
    }

    function pathArguments(args) {
        return args[0] === "--" ? args.slice(1) : args;
    }

    function namedEntry(name, node) {
        const label = document.createElement("span");
        const directory = node.kind === "directory";
        label.textContent = name + (directory && !["/", ".", ".."].includes(name) ? "/" : "");
        if (directory) label.className = "terminal-directory";
        return label;
    }

    function listFiles(container, args) {
        let detailed = false;
        let hidden = false;
        let options = true;
        const paths = [];
        for (const arg of args) {
            if (options && arg === "--") {
                options = false;
            } else if (options && arg.startsWith("-") && arg !== "-") {
                if (!/^-[al]+$/u.test(arg)) throw new PortfolioShellError("Invalid option " + arg);
                detailed ||= arg.includes("l");
                hidden ||= arg.includes("a");
            } else {
                paths.push(arg);
            }
        }

        for (const path of paths.length ? paths : ["."]) {
            const { node, parts } = locate(path);
            const listing = document.createElement("div");
            listing.className = detailed ? "terminal-details" : "terminal-listing";
            if (paths.length > 1) addText(container, path + ":");
            let entries = node.kind === "directory" ? Object.entries(node.items) : [[parts.at(-1) || "/", node]];
            if (node.kind === "directory") {
                if (hidden) entries = [[".", node], ["..", node], ...entries];
                else entries = entries.filter(([name]) => !name.startsWith("."));
            }

            for (const [name, entry] of entries) {
                if (!detailed) {
                    listing.append(namedEntry(name, entry));
                    continue;
                }

                const row = document.createElement("p");
                row.className = "terminal-line";
                const isDirectory = entry.kind === "directory";
                const mode = isDirectory ? "dr-xr-xr-x" : "-r--r--r--";
                const size = isDirectory ? "—" : String(entry.bytes);
                const format = entry.kind === "image" ? "  [" + (entry.extension === "jpg" ? "JPEG" : entry.extension.toUpperCase()) + "]" : "";
                row.append(mode + " " + size.padStart(8) + "  ", namedEntry(name, entry), format);
                listing.append(row);
            }
            container.append(listing);
        }
    }

    function printTree(container, node, prefix = "") {
        const entries = Object.entries(node.items).filter(([name]) => !name.startsWith("."));
        entries.forEach(([name, entry], index) => {
            const last = index === entries.length - 1;
            const row = document.createElement("p");
            row.className = "terminal-line";
            row.append(prefix + (last ? "└── " : "├── "), namedEntry(name, entry));
            container.append(row);
            if (entry.kind === "directory") printTree(container, entry, prefix + (last ? "    " : "│   "));
        });
    }

    function openTarget(container, target, path) {
        if (!target) throw new PortfolioShellError(path + ": No associated view");
        if (target.image) {
            openGalleryImage(target.image);
        } else if (target.link) {
            addLink(container, target.link, true).click();
        } else if (target.nova) {
            novaCompanion.openAbout();
        } else {
            if (location.hash === "#" + target.section) {
                document.getElementById(target.section).scrollIntoView();
            } else {
                location.hash = target.section;
            }
        }
    }

    const commands = {
        help: {
            description: "список команд",
            run(container) {
                addText(container, "Доступные команды:");
                const list = document.createElement("dl");
                list.className = "terminal-help";
                for (const [command, { description }] of Object.entries(commands)) {
                    const name = document.createElement("dt");
                    const detail = document.createElement("dd");
                    name.className = "terminal-command";
                    name.textContent = command;
                    detail.textContent = description;
                    list.append(name, detail);
                }
                container.append(list);
            },
        },
        ls: { description: "показать файлы (-l, -a)", run: listFiles },
        cd: {
            description: "перейти в директорию",
            run(_, args) {
                const paths = pathArguments(args);
                requireArgs(paths, 0, 1);
                const path = paths[0] ?? "~";
                const current = locate(path);
                if (current.node.kind !== "directory") throw new PortfolioShellError(path + ": Not a directory");
                cwd = current.parts;
                updatePrompt();
            },
        },
        pwd: {
            description: "абсолютный путь",
            run(container) { addText(container, "/" + cwd.join("/")); },
        },
        tree: {
            description: "дерево директорий",
            run(container, args) {
                const paths = pathArguments(args);
                requireArgs(paths, 0, 1);
                const path = paths[0] ?? ".";
                const current = locate(path);
                addText(container, path);
                if (current.node.kind === "directory") printTree(container, current.node);
            },
        },
        cat: {
            description: "прочитать файл",
            run(container, args) {
                const paths = pathArguments(args);
                requireArgs(paths, 1);
                for (const path of paths) {
                    const { node } = locate(path);
                    if (node.kind === "directory") throw new PortfolioShellError(path + ": Is a directory");
                    if (node.kind !== "text") throw new PortfolioShellError(path + ": Permission denied", "denied");
                    printSources(container, node.sources, true);
                }
            },
        },
        open: {
            description: "открыть файл или раздел",
            run(container, args) {
                const paths = pathArguments(args);
                requireArgs(paths, 1, 1);
                const { node } = locate(paths[0]);
                openTarget(container, node.target, paths[0]);
            },
        },
        history: {
            description: "введённые команды",
            run(container) {
                history.forEach((value, index) => addText(container, String(index + 1).padStart(3) + "  " + value, "terminal-line"));
            },
        },
        nova: {
            description: "управление NOVA",
            run(container, args) {
                requireArgs(args, 0, 1);
                const action = args[0]?.toLowerCase() || "help";
                if (!Object.hasOwn(novaCompanion.actions, action)) {
                    throw new PortfolioShellError(action + ": Command not found", "unknown");
                }
                novaCompanion.actions[action]().forEach((line) => addText(container, "[NOVA] " + line));
            },
        },
        auth: {
            description: "аккаунт Яндекс ID",
            async run(container, args) {
                requireArgs(args, 0, 1);
                const action = args[0]?.toLowerCase();
                if (!action) {
                    addText(container, "auth status | auth login | auth logout | auth whoami");
                    return;
                }
                if (!accountCommands.includes(action)) {
                    throw new PortfolioShellError(action + ": Command not found", "unknown");
                }
                if (action === "login") {
                    portfolioAccount.login();
                    return;
                }
                if (action === "logout" && portfolioAccount.logout()) return;

                const { authenticated, user } = await portfolioAccount.status();
                if (!authenticated) {
                    addText(container, "Вы не вошли.");
                } else if (action === "logout") {
                    addText(container, "Сессия изменилась в другой вкладке. Обновите страницу для выхода.");
                } else if (action === "whoami") {
                    addText(container, user.display_name);
                } else {
                    addText(container, "Вы вошли через Яндекс ID.");
                }
            },
        },
        whoami: {
            description: "краткая информация обо мне",
            run: (container) => addSectionText(container, "#profile-summary h1, #profile-summary p"),
        },
        about: {
            description: "биография",
            run: (container) => addSectionText(container, "#about .about-copy p"),
        },
        projects: {
            description: "проекты и ссылки на репозитории",
            run: (container) => addSectionText(container, "#projects .project :is(h3, p, a)"),
        },
        hobbies: {
            description: "мои увлечения",
            run: (container) => addSectionText(container, "#hobbies > p"),
        },
        contact: {
            description: "контактные данные",
            run: (container) => addSectionText(container, "#contact .actions a, #contact .contact-email"),
        },
        github: {
            description: "открыть GitHub (в новой вкладке)",
            run: (container) => addLink(container, githubProfile).click(),
        },
        neofetch: {
            description: "информация обо мне в стиле Arch Linux",
            run(container) {
                const layout = document.createElement("div");
                layout.className = "terminal-neofetch";

                const logo = document.createElement("pre");
                logo.className = "arch-logo";
                logo.setAttribute("role", "img");
                logo.setAttribute("aria-label", "Логотип Arch Linux");
                logo.textContent = [
                    "        #",
                    "       ###",
                    "      #####",
                    "     #######",
                    "    ## ######",
                    "   ###########",
                    "  #####  ######",
                    " ####      ## ##",
                    "###           ###",
                    "#               #",
                ].join("\n");

                const profile = document.createElement("div");
                profile.className = "terminal-system";
                addText(profile, "lipton@portfolio").className = "terminal-host";

                const facts = document.createElement("dl");
                for (const [label, value] of [
                    ["OS", "Arch Linux (web)"],
                    ["Role", "Student, Developer"],
                    ["University", "СПбГУ (Матмех)"],
                    ["Direction", "Software Engineering"],
                    ["Interests", "SysProg, GameDev, Networks"],
                ]) {
                    const fact = document.createElement("div");
                    fact.className = "terminal-fact";
                    const name = document.createElement("dt");
                    const detail = document.createElement("dd");
                    name.textContent = label;
                    detail.textContent = value;
                    fact.append(name, ": ", detail);
                    facts.append(fact);
                }
                profile.append(facts);
                layout.append(logo, profile);
                container.append(layout);
            },
        },
        clear: {
            description: "очистить терминал",
            run: () => terminalOutput.replaceChildren(),
        },
        exit: {
            description: "закрыть терминал",
            run() {
                terminal.close();
                emit("exited", "exit");
            },
        },
    };

    async function runTerminalCommand(entered, announce = true) {
        const entry = document.createElement("div");
        entry.className = "terminal-entry";
        const line = document.createElement("p");
        const label = document.createElement("span");
        label.className = "terminal-prompt";
        label.textContent = prompt.textContent;
        line.append(label, " " + entered);
        entry.append(line);
        terminalOutput.append(entry);

        let command = "";
        try {
            const words = readShellWords(entered).map((token) => token.value);
            command = words.shift()?.toLowerCase() || "";
            if (editingCommands.has(command)) throw new PortfolioShellError("Permission denied", "denied");
            if (!Object.hasOwn(commands, command)) throw new PortfolioShellError("Command not found", "unknown");
            const result = commands[command].run(entry, words);
            if (result instanceof Promise) await result;
            if (announce && command !== "exit") emit("success", command);
        } catch (error) {
            if (!(error instanceof PortfolioShellError)) throw error;
            addText(entry, (command ? command + ": " : "") + error.message, "terminal-error");
            if (announce) emit(error.reaction, command);
        }
        while (terminalOutput.children.length > historyLimit) terminalOutput.firstElementChild.remove();
        if (command === "auth" && terminal.open && entry.isConnected) scrollTerminal();
    }

    function scrollTerminal() {
        terminalOutput.scrollTop = terminalOutput.scrollHeight;
    }

    function updateTerminalViewport() {
        const viewport = window.visualViewport;
        if (!terminal.open || !viewport) return;
        const inset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
        terminal.style.setProperty("--viewport-inset", inset + "px");
    }

    updatePrompt();
    runTerminalCommand("help", false);
    runTerminalCommand("neofetch", false);
    for (const button of launchers) {
        button.hidden = false;
        button.addEventListener("click", () => {
            if (terminal.open) {
                terminal.close();
                return;
            }

            launcher = button;
            setWidgetRail(false);
            terminal.show();
            for (const item of launchers) item.setAttribute("aria-expanded", "true");
            terminalInput.focus({ preventScroll: true });
            updateTerminalViewport();
            applyWindowGeometry();
            scrollTerminal();
            emit("opened");
        });
    }

    terminal.querySelector(".terminal-close").addEventListener("click", () => terminal.close());
    terminal.querySelector(".terminal-minimize").addEventListener("click", () => terminal.close());
    const maximizeTerminal = terminal.querySelector(".terminal-maximize");
    maximizeTerminal.addEventListener("click", () => {
        const expanded = terminal.classList.toggle("is-expanded");
        const label = expanded ? "Восстановить размер терминала" : "Развернуть терминал";
        maximizeTerminal.setAttribute("aria-pressed", String(expanded));
        maximizeTerminal.setAttribute("aria-label", label);
        maximizeTerminal.title = label;
        applyWindowGeometry();
        scrollTerminal();
    });
    window.visualViewport?.addEventListener("resize", updateTerminalViewport);
    window.visualViewport?.addEventListener("scroll", updateTerminalViewport);
    terminal.addEventListener("close", () => {
        if (terminal.open) return;
        for (const item of launchers) item.setAttribute("aria-expanded", "false");
        if (!document.querySelector("dialog[open]")) {
            const returnTo = launcher.getClientRects().length ? launcher : widgetToggle;
            returnTo.focus({ preventScroll: true });
        }
    });

    terminal.addEventListener("keydown", (event) => {
        if (event.isComposing) return;
        if (event.key === "Escape") {
            event.preventDefault();
            terminal.close();
        } else if (event.ctrlKey && !event.altKey && event.key.toLowerCase() === "l") {
            event.preventDefault();
            terminalOutput.replaceChildren();
            terminalInput.focus();
            emit("success", "clear");
        }
    });

    terminalInput.addEventListener("input", () => {
        if (terminalInput.value.trim()) emit("typing");
    });

    terminalForm.addEventListener("submit", (event) => {
        event.preventDefault();
        const entered = terminalInput.value.trim();
        if (!entered) {
            terminalInput.focus();
            return;
        }

        history.push(entered);
        if (history.length > historyLimit) history.shift();
        saveSetting("history", history);
        historyIndex = history.length;
        draft = "";
        terminalInput.value = "";
        runTerminalCommand(entered);

        if (terminal.open) {
            scrollTerminal();
            if (!document.querySelector("dialog:modal")) terminalInput.focus({ preventScroll: true });
        }
    });

    function completeInput() {
        const caret = terminalInput.selectionStart;
        const before = terminalInput.value.slice(0, caret);
        let tokens;
        try {
            tokens = readShellWords(before, true);
        } catch (error) {
            if (error instanceof PortfolioShellError) return false;
            throw error;
        }

        const last = tokens.at(-1);
        const current = last?.end === caret ? tokens.pop() : { start: caret, value: "" };
        const command = tokens[0]?.value.toLowerCase();
        let candidates;
        if (!command) {
            if (!current.value) return false;
            candidates = Object.keys(commands).filter((name) => name.startsWith(current.value.toLowerCase()));
        } else if (command === "nova" && tokens.length === 1) {
            candidates = Object.keys(novaCompanion.actions).filter((name) => name.startsWith(current.value.toLowerCase()));
        } else if (command === "auth" && tokens.length === 1) {
            candidates = accountCommands.filter((name) => name.startsWith(current.value.toLowerCase()));
        } else if (pathCommands.has(command)) {
            candidates = fs.complete(current.value, cwd, command === "cd");
            if (command === "ls" && /^-/u.test(current.value)) {
                candidates = ["-l", "-a", "-la"].filter((option) => option.startsWith(current.value));
            }
        } else {
            return false;
        }
        if (!candidates.length) return false;

        let completion = candidates[0];
        for (const candidate of candidates.slice(1)) {
            while (!candidate.startsWith(completion)) completion = completion.slice(0, -1);
        }
        if (candidates.length > 1 && completion === current.value) {
            addText(terminalOutput, candidates.join("   "), "terminal-entry terminal-command");
            while (terminalOutput.children.length > historyLimit) terminalOutput.firstElementChild.remove();
            scrollTerminal();
            return true;
        }

        const suffix = candidates.length === 1 && !completion.endsWith("/") ? " " : "";
        terminalInput.setRangeText(completion + suffix, current.start, caret, "end");
        return true;
    }

    terminalInput.addEventListener("keydown", (event) => {
        if (event.isComposing) return;

        if (history.length && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
            event.preventDefault();
            if (historyIndex === history.length) draft = terminalInput.value;

            const step = event.key === "ArrowUp" ? -1 : 1;
            historyIndex = Math.max(0, Math.min(history.length, historyIndex + step));
            terminalInput.value = historyIndex === history.length ? draft : history[historyIndex];
            terminalInput.setSelectionRange(terminalInput.value.length, terminalInput.value.length);
        }

        if (event.key === "Tab" && !event.shiftKey && completeInput()) event.preventDefault();
    });

    const floatingMode = matchMedia("(min-width: 43.001rem)");
    const windowBar = terminal.querySelector(".window-bar");
    const resizeHandle = terminal.querySelector(".terminal-resize");
    const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
    let geometry = readSetting("geometry");
    let gesture;
    let gestureFrame;
    let pendingPosition;

    if (!geometry || !["left", "top", "width", "height"].every((key) => Number.isFinite(geometry[key]))) {
        geometry = null;
    }

    function constrainWindow(position) {
        const edge = 8;
        const maxWidth = Math.max(0, document.documentElement.clientWidth - edge * 2);
        const maxHeight = Math.max(0, window.innerHeight - edge * 2);
        const width = clamp(position.width, Math.min(350, maxWidth), maxWidth);
        const height = clamp(position.height, Math.min(260, maxHeight), maxHeight);

        return {
            left: clamp(position.left, edge, maxWidth - width + edge),
            top: clamp(position.top, edge, maxHeight - height + edge),
            width,
            height,
        };
    }

    function drawWindow(position) {
        terminal.classList.add("is-positioned");
        for (const [key, value] of Object.entries(position)) {
            terminal.style.setProperty("--window-" + key, Math.round(value) + "px");
        }
    }

    function applyWindowGeometry() {
        const custom = floatingMode.matches && geometry && !terminal.classList.contains("is-expanded");
        if (custom) drawWindow(constrainWindow(geometry));
        else terminal.classList.remove("is-positioned");
    }

    function startGesture(event, mode) {
        if (!floatingMode.matches || terminal.classList.contains("is-expanded") || event.button !== 0 || gesture) return;
        if (mode === "move" && event.target.closest("button")) return;

        event.preventDefault();
        const control = event.currentTarget;
        gesture = {
            control, mode, pointer: event.pointerId, x: event.clientX, y: event.clientY,
            bounds: terminal.getBoundingClientRect(),
        };
        control.setPointerCapture(event.pointerId);
        terminal.classList.add("is-adjusting");
    }

    function positionForGesture(event) {
        const { bounds, mode, x, y } = gesture;
        const dx = event.clientX - x;
        const dy = event.clientY - y;
        const position = {
            left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height,
        };
        if (mode === "move") {
            position.left += dx;
            position.top += dy;
        } else {
            position.width = Math.min(bounds.width + dx, document.documentElement.clientWidth - bounds.left - 8);
            position.height = Math.min(bounds.height + dy, window.innerHeight - bounds.top - 8);
        }
        return constrainWindow(position);
    }

    function moveGesture(event) {
        if (!gesture || event.pointerId !== gesture.pointer) return;
        pendingPosition = positionForGesture(event);
        if (gestureFrame === undefined) {
            gestureFrame = requestAnimationFrame(() => {
                drawWindow(pendingPosition);
                gestureFrame = undefined;
            });
        }
    }

    function finishGesture(event) {
        if (!gesture || event.pointerId !== gesture.pointer) return;
        if (gestureFrame !== undefined) cancelAnimationFrame(gestureFrame);
        gestureFrame = undefined;
        if (pendingPosition) {
            geometry = event.type === "pointerup" ? positionForGesture(event) : pendingPosition;
            drawWindow(geometry);
            saveSetting("geometry", geometry);
        }
        pendingPosition = undefined;
        gesture = undefined;
        terminal.classList.remove("is-adjusting");
    }

    windowBar.addEventListener("pointerdown", (event) => startGesture(event, "move"));
    resizeHandle.addEventListener("pointerdown", (event) => startGesture(event, "resize"));
    for (const control of [windowBar, resizeHandle]) {
        control.addEventListener("pointermove", moveGesture);
        control.addEventListener("pointerup", finishGesture);
        control.addEventListener("pointercancel", finishGesture);
        control.addEventListener("lostpointercapture", finishGesture);
    }
    resizeHandle.addEventListener("keydown", (event) => {
        const directions = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
        if (!Object.hasOwn(directions, event.key)) return;

        event.preventDefault();
        const [x, y] = directions[event.key];
        const bounds = terminal.getBoundingClientRect();
        const step = event.shiftKey ? 40 : 12;
        geometry = constrainWindow({
            left: bounds.left,
            top: bounds.top,
            width: Math.min(bounds.width + x * step, document.documentElement.clientWidth - bounds.left - 8),
            height: Math.min(bounds.height + y * step, window.innerHeight - bounds.top - 8),
        });
        drawWindow(geometry);
        saveSetting("geometry", geometry);
    });

    window.addEventListener("resize", applyWindowGeometry);
    floatingMode.addEventListener("change", applyWindowGeometry);
})();
