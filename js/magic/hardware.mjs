import * as T from "./vendor/three/build/three.module.min.js";

// Schematic carrier board. All dimensions below are scene units.
export function makeHardware() {
    const root = new T.Group(),
        parts = [];
    const cube = new T.BoxGeometry(),
        pin = new T.CylinderGeometry(1, 1, 1, 20);
    const palette = new Map();
    function material(color) {
        if (!palette.has(color))
            palette.set(color, new T.MeshStandardMaterial({ color, roughness: 0.45, metalness: 0.48 }));
        return palette.get(color);
    }
    function solid(group, size, pos, color, geom = cube) {
        const mesh = new T.Mesh(geom, material(color));
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.position.set(...pos);
        mesh.scale.set(...size);
        group.add(mesh);
        return mesh;
    }
    const box = solid;
    function bank(group, size, positions, color) {
        const mesh = new T.InstancedMesh(cube, material(color), positions.length);
        const dummy = new T.Object3D();
        dummy.scale.set(...size);
        positions.forEach((p, i) => {
            dummy.position.set(...p);
            dummy.updateMatrix();
            mesh.setMatrixAt(i, dummy.matrix);
        });
        group.add(mesh);
    }
    function packageGeometry([width, height, depth]) {
        const outline = new T.Shape(),
            r = Math.min(width, depth) * 0.075;
        const x = width / 2,
            z = depth / 2;
        outline.moveTo(-x + r, -z);
        outline.lineTo(x - r, -z);
        outline.lineTo(x, -z + r);
        outline.lineTo(x, z - r);
        outline.lineTo(x - r, z);
        outline.lineTo(-x + r, z);
        outline.lineTo(-x, z - r);
        outline.lineTo(-x, -z + r);
        outline.closePath();
        const bevel = Math.min(0.025, height * 0.11);
        const geometry = new T.ExtrudeGeometry(outline, {
            depth: height - 2 * bevel,
            bevelEnabled: true,
            bevelThickness: bevel,
            bevelSize: bevel,
            bevelSegments: 2,
            steps: 1,
        });
        geometry.rotateX(-Math.PI / 2);
        geometry.center();
        return geometry;
    }
    function part(id, name, info, parent, home, offset, size, color) {
        const node = new T.Group();
        node.position.set(...home);
        (parent?.node ?? root).add(node);
        const body = solid(node, [1, 1, 1], [0, 0, 0], color, packageGeometry(size));
        // Tool overlays need independent materials even where two housings share a finish.
        body.material = body.material.clone();
        const item = {
            id,
            name,
            info,
            parent,
            node,
            body,
            size,
            home: node.position.clone(),
            offset: new T.Vector3(...offset),
            original: body.material.color.clone(),
            scale: 1,
        };
        node.userData.part = item;
        parts.push(item);
        return item;
    }
    function legend(group, text, x, z, width, y) {
        const canvas = document.createElement("canvas");
        canvas.width = 512;
        canvas.height = 64;
        const ctx = canvas.getContext("2d");
        ctx.font = "bold 44px monospace";
        ctx.fillStyle = "#c7e5df";
        ctx.fillText(text, 6, 47);
        const texture = new T.CanvasTexture(canvas);
        texture.colorSpace = T.SRGBColorSpace;
        const mesh = new T.Mesh(
            new T.PlaneGeometry(width, width / 8),
            new T.MeshBasicMaterial({
                map: texture,
                transparent: true,
                depthWrite: false,
                polygonOffset: true,
                polygonOffsetFactor: -1,
            }),
        );
        mesh.rotation.x = -Math.PI / 2;
        mesh.position.set(x, y, z);
        group.add(mesh);
    }

    const tray = part(
        "tray",
        "Основание",
        "Несущая рама и стойки для печатной платы.",
        null,
        [0, 0.78, 0],
        [0, 0, 0],
        [5.65, 0.18, 3.55],
        0x384957,
    );
    for (const x of [-2.64, 2.64])
        for (const z of [-1.57, 1.57]) {
            solid(tray.node, [0.11, 0.29, 0.11], [x, 0.18, z], 0xc29d67, pin);
            box(tray.node, [0.14, 0.015, 0.025], [x, 0.335, z], 0x192331);
        }
    const board = part(
        "pcb",
        "Несущая плата",
        "Диэлектрик с проводящими слоями связывает компоненты.",
        tray,
        [0, 0.31, 0],
        [0, 0.58, 0],
        [5.2, 0.12, 3.18],
        0x145553,
    );
    // Socket rims, package pads and via arrays are deliberately schematic.
    for (const [x, z, w, d] of [
        [-0.62, -0.24, 1.34, 1.22],
        [1.27, -0.85, 1.98, 0.25],
        [1.3, 0.82, 1.94, 0.65],
        [-1.85, 0.77, 1, 0.87],
        [-1.86, -0.89, 0.94, 0.94],
    ]) {
        box(board.node, [w, 0.045, d], [x, 0.083, z], 0x293d46);
        bank(
            board.node,
            [0.035, 0.035, 0.092],
            Array.from({ length: Math.floor(w * 12) }, (_, i) => [x - w * 0.44 + i * 0.076, 0.103, z + d / 2]),
            0xac9260,
        );
    }
    // Two rows of contacts inside a keyed power socket.
    box(board.node, [0.94, 0.075, 0.29], [1.84, 0.12, -0.12], 0x293d45);
    for (const z of [-0.26, 0.02]) box(board.node, [0.94, 0.13, 0.035], [1.84, 0.19, z], 0x48585d);
    for (const x of [1.38, 2.3]) box(board.node, [0.035, 0.13, 0.29], [x, 0.19, -0.12], 0x48585d);
    bank(
        board.node,
        [0.035, 0.095, 0.035],
        Array.from({ length: 12 }, (_, i) => [1.49 + (i % 6) * 0.14, 0.18, -0.18 + Math.floor(i / 6) * 0.12]),
        0xc7a569,
    );
    legend(board.node, "PWR", 2.0, 0.13, 0.48, 0.07);
    legend(board.node, "DIMM", 1.3, -0.48, 0.65, 0.07);
    const vias = new T.InstancedMesh(pin, material(0x9a9676), 80);
    const via = new T.Object3D();
    via.scale.set(0.018, 0.012, 0.018);
    for (let i = 0; i < 80; i++) {
        via.position.set(-2.41 + (i % 40) * 0.122, 0.064, i < 40 ? -1.27 : 1.48);
        via.updateMatrix();
        vias.setMatrixAt(i, via.matrix);
    }
    board.node.add(vias);
    const layers = [];
    for (let i = 0; i < 2; i++) {
        const layer = box(board.node, [5.12, 0.025, 3.1], [0, -0.071 - i * 0.028, 0], i ? 0x43769a : 0xb47548);
        layers.push(layer);
    }
    const cpu = part(
        "cpu",
        "Процессор",
        "Подложка и теплораспределительная крышка защищают вычислительный кристалл.",
        board,
        [-0.62, 0.19, -0.24],
        [-0.26, 0.62, 0.18],
        [1.22, 0.19, 1.12],
        0x263839,
    );
    const lid = part(
        "lid",
        "Крышка процессора",
        "Распределяет тепло к системе охлаждения.",
        cpu,
        [0, 0.16, 0],
        [-0.68, 0.7, 0.62],
        [1.05, 0.11, 0.95],
        0xb0bec7,
    );
    legend(lid.node, "CPU  /  CORE", 0, 0, 0.92, 0.058);
    const die = part(
        "die",
        "Кристалл",
        "Условная схема ядра и кэш-памяти на подложке процессора.",
        cpu,
        [0, 0.111, 0],
        [0.68, 0.34, -0.6],
        [0.51, 0.026, 0.55],
        0x4995a4,
    );
    bank(
        die.node,
        [0.145, 0.009, 0.12],
        Array.from({ length: 6 }, (_, i) => [-0.086 + (i % 2) * 0.174, 0.02, -0.16 + Math.floor(i / 2) * 0.16]),
        0xb3b4aa,
    );
    const ram = part(
        "ram",
        "Оперативная память",
        "Хранит данные, с которыми работает процессор.",
        board,
        [1.27, 0.3, -0.85],
        [1.05, 1.02, -0.34],
        [1.86, 0.42, 0.13],
        0x235851,
    );
    bank(
        ram.node,
        [0.28, 0.25, 0.07],
        Array.from({ length: 5 }, (_, i) => [-0.72 + i * 0.36, 0.02, 0.095]),
        0x192229,
    );
    bank(
        ram.node,
        [0.038, 0.1, 0.02],
        Array.from({ length: 28 }, (_, i) => [-0.83 + i * 0.062, -0.14, 0.077]),
        0xd0a76a,
    );
    const ssd = part(
        "ssd",
        "Накопитель SSD",
        "Контроллер соединяет энергонезависимую память с системой.",
        board,
        [1.3, 0.14, 0.82],
        [1, 0.55, 0.75],
        [1.79, 0.09, 0.54],
        0x214653,
    );
    bank(
        ssd.node,
        [0.45, 0.09, 0.38],
        [
            [-0.48, 0.085, 0],
            [0.07, 0.085, 0],
        ],
        0x202c33,
    );
    legend(ssd.node, "SSD", 0.6, 0, 0.36, 0.056);
    const gpu = part(
        "gpu",
        "Графический модуль",
        "В этой схеме графический модуль соединён с процессором отдельной линией.",
        board,
        [-1.85, 0.18, 0.77],
        [-0.85, 0.64, 0.65],
        [0.85, 0.21, 0.76],
        0x4c6576,
    );
    bank(
        gpu.node,
        [0.055, 0.15, 0.68],
        Array.from({ length: 8 }, (_, i) => [-0.34 + i * 0.097, 0.15, 0]),
        0x8c9a9f,
    );
    const fan = part(
        "fan",
        "Вентилятор",
        "Отводит тепло. В учебной диагностике можно заменить модуль охлаждения.",
        board,
        [-1.86, 0.18, -0.89],
        [-0.85, 1.12, -0.64],
        [0.83, 0.16, 0.83],
        0x202e39,
    );
    const fastener = part(
        "screw",
        "Винт крепления",
        "Условная резьба закрепляет вентилятор на плате.",
        fan,
        [0.31, 0.1, 0.31],
        [0.18, 0.4, 0.14],
        [0.1, 0.04, 0.1],
        0x98a6a8,
    );
    solid(fastener.node, [0.072, 0.045, 0.072], [0, 0.016, 0], 0xb1babc, pin);
    box(fastener.node, [0.1, 0.009, 0.018], [0, 0.043, 0], 0x222b33);
    const rim = new T.Mesh(new T.TorusGeometry(0.366, 0.026, 8, 36), material(0x68828c));
    rim.rotation.x = Math.PI / 2;
    rim.position.y = 0.148;
    fan.node.add(rim);
    const rotor = new T.Group();
    rotor.position.y = 0.12;
    fan.node.add(rotor);
    const bladeGeometry = new T.SphereGeometry(1, 12, 8);
    for (let i = 0; i < 7; i++) {
        const blade = new T.Group();
        blade.rotation.y = (i * 2 * Math.PI) / 7;
        rotor.add(blade);
        const vane = solid(blade, [0.094, 0.027, 0.169], [0.055, 0, 0.19], 0x829aa3, bladeGeometry);
        vane.rotation.y = 0.27;
    }
    solid(rotor, [0.12, 0.08, 0.12], [0, 0, 0], 0xabb7bb, pin);
    for (let i = 0; i < 3; i++) {
        box(board.node, [0.49, 0.32, 0.38], [-0.94 + i * 0.58, 0.2, -1.45], 0x92a6ac);
        box(board.node, [0.38, 0.19, 0.015], [-0.94 + i * 0.58, 0.2, -1.65], 0x202b33);
    }
    for (let i = 0; i < 7; i++)
        solid(board.node, [0.073, 0.17, 0.073], [-2.36, 0.15, -1.12 + i * 0.33], 0xa7bab5, pin);
    bank(
        board.node,
        [0.12, 0.055, 0.066],
        Array.from({ length: 30 }, (_, i) => [-1.33 + (i % 15) * 0.18, 0.086, 1.22 + Math.floor(i / 15) * 0.15]),
        0x9b947e,
    );
    legend(board.node, "AHW  /  LOGIC", -0.4, 1.0, 1.25, 0.071);
    const routes = [ram, gpu, ssd].map((target, i) => {
        const a = cpu.home,
            b = target.home,
            y = 0.065;
        for (let lane = 0; lane < 5; lane++) {
            const dz = lane * 0.039;
            const points = [
                [a.x, y, a.z + dz],
                [a.x + 0.33, y, a.z + dz],
                [a.x + 0.58, y, b.z + dz],
                [b.x, y, b.z + dz],
            ];
            const line = new T.Line(
                new T.BufferGeometry().setFromPoints(points.map((p) => new T.Vector3(...p))),
                new T.LineBasicMaterial({ color: 0x688d7d }),
            );
            board.node.add(line);
        }
        const path = new T.BufferGeometry().setFromPoints(Array.from({ length: 4 }, () => new T.Vector3()));
        const line = new T.Line(
            path,
            new T.LineBasicMaterial({ color: [0x47d7ff, 0xa695ec, 0xf4b75c][i], depthTest: false }),
        );
        line.renderOrder = 2;
        const dot = new T.Mesh(
            new T.SphereGeometry(0.055, 10, 8),
            new T.MeshBasicMaterial({ color: line.material.color }),
        );
        root.add(line, dot);
        line.visible = dot.visible = false;
        line.frustumCulled = false;
        return { target, line, dot };
    });
    return { root, parts, board, tray, cpu, lid, fan, fastener, rotor, layers, routes };
}
