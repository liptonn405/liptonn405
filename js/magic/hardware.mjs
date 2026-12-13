import * as T from "./vendor/three/build/three.module.min.js";

// Schematic carrier board. All dimensions below are scene units.
export function makeHardware() {
    const root = new T.Group(),
        parts = [];
    const cube = new T.BoxGeometry(),
        pin = new T.CylinderGeometry(1, 1, 1, 20);
    const palette = new Map();
    // Surface finishes are keyed by the same palette used for the instanced geometry.
    const finishes = new Map([
        [0x383b42,[.60,.15]], [0x646c75,[.55,.22]], [0x24282f,[.66,.07]],
        [0x1b4942,[.52,.07]], [0x909697,[.28,.82]], [0x858683,[.33,.78]],
        [0xb97751,[.35,.81]], [0xc58256,[.31,.88]], [0x697679,[.34,.82]],
        [0x636b7e,[.28,.52]], [0xa0aaa8,[.38,.65]], [0x584339,[.58,.03]],
    ]);
    function material(color) {
        if (!palette.has(color)) {
            const [roughness,metalness] = finishes.get(color) ?? [.57,.27];
            palette.set(color, new T.MeshStandardMaterial({color,roughness,metalness}));
        }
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
    function bank(group, size, positions, color, geometry = cube) {
        const mesh = new T.InstancedMesh(geometry, material(color), positions.length);
        const dummy = new T.Object3D();
        dummy.scale.set(...size);
        positions.forEach((p, i) => {
            dummy.position.set(...p);
            dummy.updateMatrix();
            mesh.setMatrixAt(i, dummy.matrix);
        });
        group.add(mesh);
    }
    // One instanced batch per substrate for the exposed solder pads.
    function footprints(group, centers, y, columns, rows, pitch) {
        const contacts = [];
        for (const [x, z] of centers) {
            for (let column = 0; column < columns; column++) {
                for (let row = 0; row < rows; row++) {
                    const dx = (column - (columns - 1) / 2) * pitch;
                    const dz = (row - (rows - 1) / 2) * pitch;
                    contacts.push([x + dx, y, z + dz]);
                }
            }
        }
        bank(group, [pitch * 0.54, 0.002, pitch * 0.54], contacts, 0xc2a66d);
    }

    function packageGeometry([width, height, depth]) {
        const outline = new T.Shape(),
            r = Math.min(0.085, Math.min(width, depth) * 0.065);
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
    function legend(group, text, x, z, width, y, ink = "#c7e5df") {
        const canvas = document.createElement("canvas");
        canvas.width = 32 * text.length + 16;
        canvas.height = 64;
        const ctx = canvas.getContext("2d");
        ctx.font = "bold 44px monospace";
        ctx.fillStyle = ink;
        ctx.fillText(text, 6, 47);
        const texture = new T.CanvasTexture(canvas);
        texture.colorSpace = T.SRGBColorSpace;
        const mesh = new T.Mesh(
            new T.PlaneGeometry(width, width * canvas.height / canvas.width),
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
        [0, 0.64, 0],
        [0, 0, 0],
        [5.72, 0.075, 4.19],
        0x384957,
    );
    const cover = part("cover", "Нижняя крышка",
        "Сервисный доступ снизу. В этой симуляции крепёж уже освобождён.",
        tray, [0,-.11,0], [0,0,0], [5.95,.13,4.48], 0x383b42);
    const feet = [-1.79,1.79].map(z => [0,-.09,z]);
    bank(cover.node, [4.65,.041,.16], feet, 0x15171a);
    bank(cover.node, [.016,.004,.26], Array.from({length:32},(_,i)=>[-2.45+i*.052,-.067,-.94]), 0x161a1f);
    for (const x of [-2.64,0,2.64]) for (const z of [-1.47,1.56]) {
        solid(cover.node, [.060,.006,.060], [x,-.066,z], 0x727781, pin);
        box(cover.node, [.068,.003,.013], [x,-.070,z], 0x1b1e23);
        box(cover.node, [.013,.003,.068], [x,-.070,z], 0x1b1e23);
    }
    cover.body.material.roughness = .63;
    cover.body.material.metalness = .15;
    for (const x of [-2.76, 2.76])
        for (const z of [-1.938, 1.57]) {
            solid(tray.node, [0.062, 0.27, 0.062], [x, 0.225, z], 0xc29d67, pin);
            box(tray.node, [0.10, 0.01, 0.018], [x, 0.365, z], 0x192331);
        }
    const board = part(
        "pcb",
        "Системная плата",
        "Диэлектрик с проводящими слоями связывает компоненты.",
        tray,
        [0, 0.27, -0.55],
        [0, 1.02, 0],
        [5.38, 0.093, 3.04],
        0x1b4942,
    );
    // Break the substrate edge into solder-mask faces and a dielectric core.
    for (const z of [-1.518,1.518])
        box(board.node,[5.11,.014,.012],[0,-.011,z],0x807049);
    for (const x of [-2.689,2.689])
        box(board.node,[.009,.014,2.73],[x,-.011,0],0x807049);
    // Socket rims, package pads and via arrays are deliberately schematic.
    for (const [x, z, w, d] of [
        [-0.62, -0.24, 1.34, 1.22],
        [1.27, -0.85, 1.98, 0.25],
        [1.46, 0.82, 1.84, 0.64],
        [-1.85, 0.77, 1, 0.87],
        [-1.86, -0.89, 0.94, 0.94],
    ]) {
        box(board.node, [w, 0.045, d], [x, 0.083, z], 0x293d46);
        bank(
            board.node,
            [0.033, 0.023, 0.076],
            Array.from({ length: Math.floor(w * 12) }, (_, i) => [x - w * 0.44 + i * 0.076, 0.078, z + d / 2]),
            0xac9260,
        );
    }
    // The connector owns the contacts, so tapping a pin also selects its housing.
    const socket = part("socket", "Разъём питания", "Контакты подают питание и передают данные контроллера батареи.",
        board, [1.84, 0.098, -0.12], [0, 0.32, 0], [0.94, 0.075, 0.29], 0x293d45);
    for (const z of [-0.13, 0.13]) box(socket.node, [0.94, 0.115, 0.028], [0, 0.095, z], 0x48585d);
    for (const x of [-0.45, 0.45]) box(socket.node, [0.035, 0.115, 0.23], [x, 0.095, 0], 0x48585d);
    bank(socket.node, [0.035, 0.095, 0.035],
        Array.from({ length: 12 }, (_, i) => [-0.35 + (i % 6) * 0.14, 0.085, -0.06 + Math.floor(i / 6) * 0.12]),
        0xc7a569);
    const plug = part("plug", "Штекер аккумулятора",
        "Вставь штекер до посадки в колодку питания. Отключение батареи размыкает цепь в этой симуляции.",
        board, [1.84,.148,.135], [0,0,0], [.77,.09,.16], 0x8a9094);
    bank(plug.node, [.030,.060,.13],
        Array.from({length:8},(_,i)=>[.048*(i-3.5),0,.132]), 0x29292d);
    legend(board.node, "J2 PWR", 1.92, 0.18, 0.52, 0.059);
    legend(board.node, "DIMM A", 1.32, -0.45, 0.50, 0.059);

    const laminate = part("laminate", "Слои платы", "Между слоями меди лежит изолирующий стеклотекстолит. Металлизированные отверстия соединяют слои.",
        board, [0, -0.10, 0], [0, -0.36, 0], [5.34, 0.032, 3], 0x285e55);
    const layers = [];
    for (const [i, name] of ["Сигнальный слой", "Плоскость питания"].entries()) {
        const layer = part("copper" + i, name, i ? "Широкий полигон распределяет ток по узлам." :
            "Изолированные дорожки передают данные между микросхемами.",
            laminate, [0, i ? -0.030 : 0.030, 0], [0, i ? -1.46 : 1.46, 0],
            [5.34, 0.025, 3], i ? 0x346674 : 0xb47548);
        layers.push(layer.body);
    }
    const cpu = part("cpu", "Intel Core i5-1135G7 · FCBGA1449",
        "Припаянный корпус. Потяни вверх, чтобы открыть учебный разрез корпуса.",
        board, [-.62,.146,-.24], [-.26,.62,.18], [1.22,.088,1.12], 0x253d34);
    const balls = part("bga", "Шары BGA", "Крупные шары припоя соединяют подложку корпуса с системной платой. Ряд условный.",
        cpu, [0,-.071,0], [0,-.50,0], [1.02,.045,.94], 0x32453e);
    balls.body.material.visible = false;
    // Sparse illustrative samples, independent of the actual FCBGA1449 ball assignment.
    const sampleGrid = (width, depth, step, y) => Array.from({length:width*depth}, (_,i) =>
        [(i%width-(width-1)/2)*step,y,(Math.floor(i/width)-(depth-1)/2)*step]);
    const solder = new T.SphereGeometry(1, 10, 6);
    bank(balls.node, [.031,.022,.031], sampleGrid(8,7,.124,0), 0xa0aaa8, solder);
    const landing = part("lands", "Фрагмент платы · площадки BGA",
        "Шары припаиваются к площадкам системной платы. Показан условный фрагмент контактного поля.",
        cpu, [0,-.113,0], [0,-.77,0], [1.36,.041,1.22], 0x245044);
    landing.educational = true;
    bank(landing.node,[.036,.003,.036],sampleGrid(8,7,.124,.0225),0xbba579,pin);
    bank(landing.node,[.009,.001,.13],Array.from({length:8},(_,i)=>[(i-3.5)*.124,.022,-.437]),0xa09161);
    const underfill = part("bumps", "Микроконтакты и underfill",
        "Мелкие контакты соединяют активную сторону кристалла с подложкой. Заполнитель вокруг них разгружает соединения.",
        cpu, [0,.067,0], [0,.29,0], [.63,.038,.62], 0x584339);
    underfill.body.material.transparent = true;
    underfill.body.material.opacity = .46;
    bank(underfill.node, [.019,.017,.019], sampleGrid(7,7,.083,0), 0xd3a36d, solder);
    // Peripheral package material. The back of the silicon meets TIM directly.
    const lid = part("compound", "Краевой компаунд",
        "Условная область заливки по краям подложки корпуса. Над кристаллом расположен термоинтерфейс системы охлаждения.",
        cpu, [-.47,.080,0], [-.20,.56,0], [.13,.061,.80], 0x302a29);
    const die = part("die", "Кристалл · обратная сторона",
        "Кремний обращён к термоинтерфейсу. Активная сторона внизу, к микроконтактам. Потяни вверх для микроразреза.",
        cpu, [0,.130,0], [0,.64,0], [.66,.066,.65], 0x636b7e);
    die.body.material.roughness = .25;
    legend(die.node, "Si", -.22, -.239, .094, .035);
    // Y decreases from bulk silicon towards the bumps in a face-down package.
    const transistors = part("transistors", "Транзисторы",
        "Активные области и затворы на лицевой стороне кремния. Рисунок условный.",
        die, [0,-.038,0], [0,-.17,0], [.59,.007,.57], 0x69776f);
    bank(transistors.node, [.022,.005,.151], Array.from({length:27}, (_,i) =>
        [((i%9)-4)*.058,-.005,(Math.floor(i/9)-1)*.175]), 0xc5a475);
    const contacts = part("contacts", "Контакты транзисторов",
        "Локальные проводящие контакты передают сигнал от активных областей к металлизации.",
        die, [0,-.047,0], [0,-.35,0], [.59,.008,.57], 0x36434d);
    bank(contacts.node, [.012,.012,.012], sampleGrid(11,10,.049,-.006), 0xc8bd9f, pin);
    const dielectric = part("dielectric", "Межслойный диэлектрик",
        "Изолирует проводники. В металлизированных отверстиях проходят вертикальные соединения.",
        die, [0,-.057,0], [0,-.53,0], [.59,.010,.57], 0x517683);
    dielectric.body.material.transparent = true;
    dielectric.body.material.opacity = .60;
    bank(dielectric.node,[.012,.015,.012],sampleGrid(8,7,.067,0),0xb68763,pin);
    const metal = part("metal", "Металлизация и via",
        "Проводники разных направлений и переходы между ними. Показаны примеры, без указания числа уровней и топологии i5.",
        die, [0,-.074,0], [0,-.72,0], [.59,.019,.57], 0x3d4d57);
    for (const face of [-1,1]) {
        const stripes = Array.from({length:8}, (_,i) => face > 0
            ? [(i-3.5)*.056,.012,-.035] : [.035,-.012,(i-3.5)*.056]);
        bank(metal.node, face > 0 ? [.025,.004,.46] : [.46,.004,.025], stripes, 0xc08f65);
    }
    bank(metal.node, [.011,.027,.011], sampleGrid(6,6,.057,0), 0xd6a16e, pin);
    const passivation = part("passivation", "Пассивация и контактные площадки",
        "Защитный слой закрывает металлизацию. Окна оставляют доступ к площадкам микроконтактов.",
        die, [0,-.089,0], [0,-.91,0], [.60,.009,.58], 0x4e667b);
    bank(passivation.node,[.029,.003,.029],sampleGrid(7,7,.073,-.0058),0xb8aa81);
    bank(passivation.node,[.016,.002,.016],sampleGrid(7,7,.073,-.0074),0x292f42);
    // Use the same positions in both views while keeping the physical die thin.
    const microLayers = [transistors, contacts, dielectric, metal, passivation];
    for (const layer of microLayers) layer.educational = true;
    legend(cpu.node, "U1   BGA", .38, .47, .35, .045);
    const bypass = [-.413,.413].flatMap(x =>
        Array.from({length:6},(_,i)=>[x,.057,-.305+i*.108]));
    bank(cpu.node,[.061,.025,.049],bypass,0x958064);
    bank(cpu.node,[.019,.026,.051],bypass.flatMap(([x,y,z])=>[[x-.028,y,z],[x+.028,y,z]]),0xc1bab0);
    footprints(cpu.node,[[0,0]],-.045,8,7,.124);
    bank(cpu.node,[.009,.002,.103],
        Array.from({length:12},(_,i)=>[-.43+i*.076,.045,.385]),0xa8945b);
    bank(cpu.node,[1,1,1],Array.from({length:12},(_,i)=>[-.43+i*.076,.045,.334]),
        0xb49b62,new T.RingGeometry(.006,.012,12).rotateX(-Math.PI/2));
    const ram = part(
        "ram",
        "Оперативная память",
        "Хранит данные, с которыми работает процессор.",
        board,
        [1.27, 0.17, -0.85],
        [1.05, 1.02, -0.34],
        [1.86, 0.04, 0.57],
        0x235851,
    );
    const sockets = [-0.62, -0.21, 0.2, 0.61];
    footprints(ram.node, sockets.map(x => [x, 0]), 0.0212, 7, 6, 0.042);
    for (const [i, x] of sockets.entries()) {
        const chip = part("dram" + i, "Корпус DRAM " + (i + 1), "Банки динамической памяти хранят биты и требуют регенерации.",
            ram, [x, 0.066, 0], [0, 0.49, 0], [0.32, 0.078, 0.31], 0x18232c);
        legend(chip.node, "D" + (i + 1), 0, 0, 0.14, 0.041);
        const memory = part("memory" + i, "Кристалл DRAM", "В массивах ячеек конденсаторы хранят заряд, а транзисторы дают доступ к нему.",
            chip, [0, -0.042, 0], [0, -0.26, 0], [0.23, 0.005, 0.20], 0x55949a);
        bank(memory.node, [0.043, 0.0006, 0.078], Array.from({length: 8}, (_, j) =>
            [(j % 4 - 1.5) * 0.055, 0.0029, j < 4 ? -0.046 : 0.046]), 0x29475e);
    }
    bank(ram.node, [0.038, 0.012, 0.088],
        Array.from({ length: 28 }, (_, i) => [-0.83 + i * 0.062, 0.024, 0.23]), 0xd0a76a);
    const ssd = part(
        "ssd",
        "Накопитель SSD",
        "Контроллер соединяет энергонезависимую память с системой.",
        board,
        [1.46, 0.155, 0.82],
        [1, 0.55, 0.75],
        [1.79, 0.09, 0.54],
        0x214653,
    );
    footprints(ssd.node, [[-0.45, 0], [0.18, 0]], 0.0461, 7, 7, 0.045);
    const nand = part("nand", "Память NAND", "В одном корпусе собраны кристаллы флеш-памяти.",
        ssd, [-0.45, 0.098, 0], [0, 0.5, 0], [0.51, 0.10, 0.39], 0x222931);
    for (let i = 0; i < 3; i++) {
        const flash = part("flash" + i, "Кристалл NAND · " + (i + 1), "Слои ячеек удерживают заряд после выключения питания.",
            nand, [0.012 * i, 0.062 + i * 0.022, 0], [0, 0.19 * (i + 1), 0],
            [0.37, 0.018, 0.28], 0x586b79);
        bank(flash.node, [0.071, 0.002, 0.092],
            Array.from({length: 8}, (_, j) => [-0.126 + (j % 4) * 0.084, 0.010, j < 4 ? -0.060 : 0.060]), 0x364e68);
        bank(flash.node, [0.015, 0.002, 0.01],
            Array.from({length: 14}, (_, j) => [-0.15 + j * 0.023, 0.010, 0.124]), 0xdcc486);
    }
    const controller = part("nvme", "Контроллер NVMe", "Обрабатывает команды PCIe и распределяет запись по ячейкам.",
        ssd, [0.18, 0.092, 0], [0, 0.5, 0], [0.36, 0.086, 0.34], 0x27353d);
    legend(controller.node, "NVMe", 0, 0, 0.27, 0.045);
    legend(ssd.node, "M.2", 0.55, 0.06, 0.24, 0.052);
    bank(ssd.node, [0.115, 0.01, 0.022],
        Array.from({length: 15}, (_, i) => [0.826, 0.05, -0.22 + i * 0.03]).filter((_,i) => i !== 4), 0xd7b778);
    const gpu = part(
        "gpu",
        "Графический модуль",
        "В этой схеме графический модуль соединён с процессором отдельной линией.",
        board,
        [-1.85, 0.214, 0.77],
        [-0.85, 0.64, 0.65],
        [0.85, 0.21, 0.76],
        0x4c6576,
    );
    const sink = part("sink", "Радиатор GPU", "Рёбра увеличивают площадь теплообмена с воздухом.",
        gpu, [0, 0.12, 0], [0, 0.51, -0.36], [0.80, 0.029, 0.72], 0x627480);
    bank(
        sink.node,
        [0.055, 0.15, 0.68],
        Array.from({ length: 8 }, (_, i) => [-0.34 + i * 0.097, 0.09, 0]),
        0x8c9a9f,
    );
    const fan = part(
        "fan",
        "Вентилятор",
        "Отводит тепло. В учебной диагностике можно заменить модуль охлаждения.",
        board,
        [-1.86, 0.19, -0.89],
        [-0.85, 1.12, -0.64],
        [0.83, 0.16, 0.83],
        0x202e39,
    );
    const fastener = part(
        "screw",
        "Винт крепления",
        "Условная резьба закрепляет вентилятор на плате.",
        fan,
        [0.34, 0.1, 0.34],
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
    const impeller = part("rotor", "Крыльчатка", "Электродвигатель вращает лопасти, направляя воздух к радиатору.",
        fan, [0, 0.135, 0], [0, 0.48, -0.32], [0.17, 0.07, 0.17], 0x788d96);
    const rotor = new T.Group();
    impeller.node.add(rotor);
    // A radial impeller exhausts towards the fin stack along the rear edge.
    const blades = new T.InstancedMesh(cube, material(0x59666d), 29);
    const vane = new T.Object3D();
    vane.scale.set(.017,.061,.19);
    for (let i = 0; i < blades.count; ++i) {
        const a = 2*Math.PI*i/blades.count;
        vane.position.set(Math.sin(a)*.232,0,Math.cos(a)*.232);
        vane.rotation.y = a + .34;
        vane.updateMatrix();
        blades.setMatrixAt(i, vane.matrix);
    }
    rotor.add(blades);
    solid(rotor, [0.115, 0.018, 0.115], [0, 0.044, 0], 0x424b52, pin);
    legend(rotor, "DC 5V", 0, 0, .17, .055);
    // The sockets and the openings in the side walls use one dimension table.
    // z is measured from the tray centre. Only the socket flanges overhang the PCB.
    const socketsIO = [
        {side:-1, z:-1.58, width:.22, height:.23, type:"USB-C"},
        {side:-1, z:-1.12, width:.22, height:.23, type:"USB-C"},
        {side:-1, z:-.48, width:.36, height:.40, type:"USB-A"},
        {side:-1, z:.17, width:.36, height:.31, type:"HDMI"},
        {side:1, z:-1.40, width:.36, height:.40, type:"USB-A"},
        {side:1, z:-.77, width:.22, height:.23, type:"USB-C"},
    ];
    const connectorVias = [];
    for (const [i, {side, z, width, height, type}] of socketsIO.entries()) {
        const localZ = z - board.home.z;
        const port = part("io" + i, type + " · J" + (i + 3), type === "HDMI"
            ? "Передаёт цифровое видео и звук на внешний экран."
            : "Контакты данных и питания окружены заземлённым экраном.",
            board, [side*2.73, .067 + height/2, localZ], [0,.34,0], [.41,height,width], 0x909697);
        legend(port.node, "J" + (i + 3), 0, 0, .14, height/2 + .003, "#27383f");
        box(port.node, [.012, height*.82, width*.86], [side*.2125, 0, 0], 0x070b10);
        box(port.node, [.01, .044, width*.65], [side*.224, 0, 0], 0x445364);
        bank(port.node, [.006,.015,.012], Array.from({length:6}, (_,k) =>
            [side*.232, .013, (k-2.5)*width*.09]), 0xd7b577);
        for (const dz of [-.041,.041]) connectorVias.push([side*2.493,localZ+dz]);
    }
    const power = part("vrm", "Преобразователь питания", "Фазы VRM понижают напряжение для ядра процессора.",
        board, [-0.35, 0.10, 0.98], [0, 0.48, 0], [1.66, 0.04, 0.58], 0x264842);
    const phases = [-0.55, 0, 0.55];
    footprints(power.node, phases.map(x => [x, 0.16]), 0.0212, 5, 3, 0.047);
    bank(power.node, [0.075, 0.002, 0.16], phases.flatMap(x =>
        [[x - 0.10, 0.0212, -0.085], [x + 0.10, 0.0212, -0.085]]), 0xc9a676);
    for (const [i,x] of phases.entries()) {
        const coil = part("coil" + i, "Дроссель фазы " + (i + 1), "Магнитный сердечник с обмоткой сглаживает пульсации тока.",
            power, [x, 0.098, -0.085], [0, 0.30, -0.12], [0.32, 0.15, 0.26], 0x6e7879);
        legend(coil.node, "R22", 0, 0, 0.21, 0.078, "#26363d");
        part("mos" + i, "Силовой каскад " + (i + 1), "Транзисторы переключают ток через дроссель.",
            power, [x, 0.055, 0.16], [0, 0.19, 0.19], [0.26, 0.062, 0.15], 0x23282b);
    }
    const caps = part("caps", "Фильтрующие конденсаторы", "Локальный запас заряда уменьшает выбросы напряжения на шине.",
        board, [-2.39, 0.07, 0], [-0.20, 0.27, 0], [0.125, 0.032, 2.37], 0x20403a);
    for (let i = 0; i < 7; i++)
        solid(caps.node, [0.055, 0.15, 0.055], [0, 0.091, -1.08 + i * 0.36], 0xaeb7ae, pin);
    legend(board.node, "U1", -0.96, 0.51, 0.18, 0.059);
    legend(board.node, "VRM1", -0.8, 1.37, 0.30, 0.059);
    legend(board.node, "M2_1", 1.91, 1.35, 0.34, 0.059);
    legend(board.node, "MB  /  REV A", 1.53, -1.36, 0.83, 0.059);

    // SMD terminations and via fences follow the connector and bus boundaries.
    const passives = [], ends = [], holes = [];
    function strip(x, z, count, dx, dz) {
        for (let i = 0; i < count; i++) {
            const cx = x + i * dx, cz = z + i * dz;
            passives.push([cx, 0.080, cz]);
            for (const side of [-1,1]) ends.push([cx + side * 0.049, 0.080, cz]);
        }
    }
    strip(2.39, -1.1, 8, 0, 0.10);
    strip(-2.17, 1.32, 5, .14, 0);
    strip(-1.25, -1.34, 10, .142, 0);
    strip(0.65, -1.35, 5, .14, 0);
    strip(-2.19, -.29, 5, .145, 0);
    strip(1.49, .29, 7, .132, 0);
    strip(.20, -.15, 8, 0, .091);
    strip(0.47, -0.37, 4, 0, 0.116);
    strip(0.69, -0.28, 4, 0.15, 0);
    strip(-1.29, 0.57, 6, 0, 0.13);
    strip(0.71, 1.29, 5, 0.156, 0);
    strip(-0.24, -1.05, 3, 0.154, 0);
    bank(board.node, [0.079, 0.05, 0.053], passives, 0xb39b7b);
    bank(board.node, [0.019, 0.052, 0.055], ends, 0xced4cd);
    for (let i = 0; i < 38; i++) holes.push([-2.25 + i * 0.12, 1.45]);
    for (let i = 0; i < 13; i++) holes.push([0.68 + i * 0.124, -1.21]);
    for (let i = 0; i < 8; i++) holes.push([2.47, 0.41 + i * 0.107]);
    for (let i = 0; i < 5; i++) holes.push([0.11 + i * 0.065, -0.91]);
    holes.push(...connectorVias);
    for (let i = 0; i < 5; ++i) {
        holes.push([.17 + i*.065,-1.25], [-1.10+i*.052,-1.28], [-.49+i*.04,-1.28]);
    }
    // Mounting annuli and ground stitching alongside the high-speed pairs.
    const mounts = [[-2.55,.059,-1.377],[2.54,.059,-1.377],[-2.54,.059,1.335],[2.54,.059,1.335]];
    bank(board.node, [1,1,1], mounts, 0xb6a075, new T.RingGeometry(.052,.093,24).rotateX(-Math.PI/2));
    bank(board.node, [.051,.003,.051], mounts, 0x0d1416, pin);
    for (let i=0; i<9; ++i) holes.push([.42 + i*.093, -.433], [-2.20 + i*.083, -.153]);
    for (let i=0; i<6; ++i) holes.push([.337, -.32 + i*.095], [-1.262, .47 - i*.1]);
    const ring = new T.RingGeometry(0.009, 0.018, 10).rotateX(-Math.PI / 2);
    const vias = new T.InstancedMesh(ring, material(0xd8b670), holes.length);
    const matrix = new T.Matrix4();
    holes.forEach(([x,z],i) => vias.setMatrixAt(i, matrix.makeTranslation(x,0.058,z)));
    board.node.add(vias);
    // Escape lanes on the top signal layer. Each bus has its own routing corridor.
    const traces = [];
    function bus(count, waypoints, pitch, axis) {
        for (let lane = 0; lane < count; lane++) {
            const offset = lane * pitch;
            for (let i = 1; i < waypoints.length; i++)
                for (const [x,z] of [waypoints[i-1], waypoints[i]])
                    traces.push(x + axis[0] * offset, 0.057, z + axis[1] * offset);
        }
    }
    bus(8, [[-0.1,-0.43],[0.08,-0.43],[0.40,-0.75],[0.69,-0.75]], 0.028, [0,1]);
    bus(6, [[-0.18,0.17],[0.08,0.17],[0.52,0.61],[0.87,0.61]], 0.031, [0,1]);
    bus(5, [[-1.62,0.76],[-1.48,0.62],[-1.48,0.25],[-1.14,-0.09]], 0.031, [1,0]);
    bus(4, [[-0.67,0.79],[-0.67,0.62],[-0.51,0.46],[-0.51,0.26]], 0.05, [1,0]);
    bus(5, [[0.11,-0.91],[0.17,-0.97],[0.17,-1.25]], 0.065, [1,0]);
    bus(4, [[1.58,0.03],[1.44,0.17],[1.17,0.17],[0.95,0.39],[0.95,0.57]], 0.039, [1,1]);
    bus(6, [[-2.54,0.1],[-2.03,0.1],[-1.88,0.25],[-1.88,0.46]], 0.026, [1,-1]);
    bus(5, [[-1.10,-1.28],[-1.10,-1.06],[-0.97,-0.93],[-0.97,-0.78]], 0.052, [1,0]);
    bus(5, [[-0.49,-1.28],[-0.49,-1.09],[-0.61,-0.97],[-0.61,-0.77]], 0.04, [1,0]);
    bus(7, [[0.80,0.98],[0.80,1.17],[0.63,1.34],[0.47,1.34]], 0.024, [1,0.4]);
    for (const [x,z] of connectorVias) {
        const side = Math.sign(x);
        bus(1, [[x,z],[side*2.55,z],[side*2.58,z + Math.sign(side)*.03]], 0, [0,1]);
    }
    bus(4, [[2.49,-.92],[2.32,-.92],[2.045,-1.195],[1.77,-1.195]], .032, [0,-1]);
    bus(3, [[2.49,-.27],[2.30,-.27],[2.21,-.36],[1.95,-.36],[1.89,-.42]], .027, [0,-1]);
    bus(3, [[-2.49,-.53],[-2.34,-.53],[-2.17,-.36],[-1.56,-.36]], .031, [0,1]);
    bus(3, [[-2.49,.66],[-2.34,.66],[-2.12,.44],[-1.98,.44]], .036, [0,1]);
    const copper = new T.BufferGeometry();
    copper.setAttribute("position", new T.Float32BufferAttribute(traces, 3));
    const wiring = new T.LineSegments(copper, new T.LineBasicMaterial({color: 0x649584}));
    board.node.add(wiring);
    const artwork = new T.LineSegments(copper, new T.LineBasicMaterial({color: 0xffd6a1}));
    artwork.position.y = -0.042;
    layers[0].parent.add(artwork);
    layers[0].userData.artwork = artwork;

    const battery = part("battery", "Аккумулятор", "Пакет плоских литий-полимерных ячеек с собственной защитой.",
        tray, [0, 0.26, 1.55], [0, 1.11, 0.55], [5.18, 0.19, 0.98], 0x242b30);
    for (const [i, x] of [-1.78, -0.58, 0.62].entries()) {
        const cell = part("cell" + i, "Пакетная ячейка " + (i + 1), "Плоские электроды и сепаратор запаяны в гибкую оболочку.",
            battery, [x, 0.155, 0], [0, 0.92, 0], [1.13, 0.114, 0.78], 0x34393d);
        bank(cell.node, [.027,.006,.74], [[-.53,.058,0],[.53,.058,0]], 0x75797b);
        bank(cell.node, [1.04,.006,.025], [[0,.058,.36],[0,.058,-.36]], 0x55595c);
        legend(cell.node, "Li-ion   /   0" + (i + 1), 0, 0, 0.80, 0.061);
        bank(cell.node, [0.11, 0.016, 0.06], [[-0.27, 0, -0.421], [0.27, 0, -0.421]], 0xbfaa81);
    }
    bank(battery.node, [.09,.014,.028], Array.from({length:6},(_,i)=>[1.62+i*.112,.104,-.455]), 0xbb9c64);
    const bms = part("bms", "Контроллер батареи", "Измеряет напряжения ячеек и отключает пакет при перегрузке.",
        battery, [1.90, 0.15, 0], [0, 0.75, 0], [0.83, 0.10, 0.62], 0x42665b);
    box(bms.node, [0.29, 0.066, 0.28], [-0.147, 0.084, 0], 0x1c2427);
    bank(bms.node, [0.127, 0.052, 0.075],
        Array.from({length: 4}, (_, i) => [0.214, 0.077, -0.18 + i * 0.12]), 0xbcbc9e);
    legend(bms.node, "BMS", -0.147, 0, 0.19, 0.12);
    legend(battery.node, "Li-POLY  /  BAT1", 0.25, 0.44, 0.90, 0.107);

    const cooler = part("cooler", "Теплосъёмник", "Тепло идёт от кремния через термоинтерфейс к медной пластине и дальше по трубке к алюминиевым рёбрам.",
        tray, [-0.62, 0.680, -0.79], [0.32, 1.78, -2.03], [1.18, 0.10, 1.03], 0xb97751);
    for (const x of [-.49,.49]) for (const z of [-.42,.42]) {
        solid(cooler.node, [.062,.042,.062], [x,.071,z], 0x858683, pin);
        box(cooler.node, [.08,.005,.012], [x,.094,z], 0x26272a);
        box(cooler.node, [.012,.005,.08], [x,.094,z], 0x26272a);
    }
    const tim = part("tim", "Термоинтерфейс",
        "Тонкий слой заполняет неровности между обратной стороной кремния и медной контактной пластиной.",
        tray, [-.62,.604,-.79], [0,0,0], [.62,.037,.60], 0xa19c8d);
    bank(tim.node, [.026,.002,.14], Array.from({length:9},(_,i)=>[-.22+i*.053,.020,.03]),0xb2a99d);
    const radiator = part("radiator", "Пакет рёбер", "Вентилятор продувает пакет алюминиевых рёбер и выносит тепло через решётку.",
        cooler, [-1.35, 0.032, -1.13], [-0.45, 0.40, -0.29], [0.72, 0.036, 0.33], 0x98542d);
    const pipe = new T.CatmullRomCurve3([
        [0, 0.11, 0], [-0.48, 0.11, -0.14], [-0.87, 0.11, -0.55],
        [-0.96, 0.11, -1.05], [-1.32, 0.11, -1.13],
    ].map(v => new T.Vector3(...v)));
    cooler.node.add(new T.Mesh(new T.TubeGeometry(pipe, 22, 0.06, 8, false), material(0xc58256)));
    bank(radiator.node, [0.025,0.14,0.31], Array.from({length:16},(_,i)=>[-0.3375+i*0.045,-0.088,0]),0x697679);

    const deck = part("deck", "Верхняя панель", "Жёсткая панель несёт клавиатуру и ёмкостный тачпад.",
        tray, [0, 1.06, 0], [-6.28, 0, 0], [5.94, 0.14, 4.45], 0x646c75);
    // Open-topped slots let the PCB rise after the deck and its lintels lift off.
    for (const side of [-1, 1]) {
        let start = -2.12;
        const wall = end => box(tray.node, [.10,.90,end-start], [side*2.91,.54,(start+end)/2], 0x48505a);
        for (const {z, width, height} of socketsIO.filter(port => port.side === side)) {
            const cut = width + .036;
            wall(z-cut/2);
            box(tray.node, [.10,.23,cut], [side*2.91,.205,z], 0x48505a);
            const h = .63-height;
            box(deck.node, [.10,h,cut], [side*2.91,-.07-h/2,z], 0x48505a);
            start = z+cut/2;
        }
        wall(2.12);
    }
    box(tray.node, [5.76,.90,.10], [0,.54,2.17], 0x48505a);
    box(tray.node, [4.42,.90,.10], [.67,.54,-2.17], 0x48505a);
    box(tray.node, [.46,.90,.10], [-2.65,.54,-2.17], 0x48505a);
    // Exhaust grille directly behind the fins.
    box(tray.node, [.88,.49,.10], [-1.98,.335,-2.17], 0x48505a);
    bank(tray.node, [.022,.41,.10], Array.from({length:18},(_,i)=>[-2.405+i*.05,.785,-2.17]), 0x343b41);
    box(tray.node, [1.15,.14,.018], [0,.92,2.222], 0x20262c);
    const keyboard = part("keyboard", "Клавиатура", "Матрица контактов сообщает контроллеру строку и столбец нажатой клавиши.",
        deck, [0, 0.087, -0.57], [0, 0.54, -0.74], [5.04, 0.034, 2.16], 0x101316);
    // Widths in keyboard units. One instanced keycap geometry and a shared
    // transparent atlas keep the key legends to a single draw call.
    const rows = [
        "Esc F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 F11 F12 Ins Del",
        "~ 1 2 3 4 5 6 7 8 9 0 - = ⌫:2",
        "Tab:1.5 Q W E R T Y U I O P [ ] |:1.5",
        "Caps:1.8 A S D F G H J K L ; ' Enter:2.2",
        "Shift:2.25 Z X C V B N M , . / Shift:2.75",
        "Ctrl:1.4 Fn ◆ Alt:1.2 _:4.2 Alt:1.2 Ctrl ← ↑ ↓ →",
    ];
    const atlas = document.createElement("canvas");
    atlas.width = 1536;
    atlas.height = 648;
    const labels = atlas.getContext("2d");
    labels.fillStyle = "#e3e6e9";
    labels.textAlign = "center";
    labels.textBaseline = "middle";
    const keys = rows.map(row => row.split(" "));
    const capsMesh = new T.InstancedMesh(packageGeometry([.30,.078,.304]),
        material(0x24282f), keys.flat().length);
    const keyMatrix = new T.Matrix4();
    let index = 0;
    for (const [row, tokens] of keys.entries()) {
        let left = -2.46;
        for (const token of tokens) {
            const [label, units="1"] = token.split(":");
            const w = Number(units)*.328;
            const x = left + w/2, z = row ? -.61 + (row-1)*.365 : -.93;
            keyMatrix.makeScale((w-.033)/.30, 1, row ? 1 : .66).setPosition(x,.058,z);
            capsMesh.setMatrixAt(index++, keyMatrix);
            labels.font = (label.length > 1 || !row ? "21" : "30") + "px sans-serif";
            if (label !== "_") labels.fillText(label, (x/5.04+.5)*atlas.width, (z/2.16+.5)*atlas.height);
            left += w;
        }
    }
    keyboard.node.add(capsMesh);
    const print = new T.CanvasTexture(atlas);
    print.colorSpace = T.SRGBColorSpace;
    const letters = new T.Mesh(new T.PlaneGeometry(5.04,2.16),
        new T.MeshBasicMaterial({map:print,transparent:true,depthWrite:false}));
    letters.rotation.x = -Math.PI/2;
    letters.position.y = .099;
    keyboard.node.add(letters);
    for (const x of [-2.68, 2.68])
        bank(deck.node, [0.10, 0.005, 0.016],
            Array.from({length: 48}, (_,i) => [x, 0.076, -1.54 + i * 0.042]), 0x242930);
    const trackpad = part("trackpad", "Тачпад", "Сетка электродов определяет положение и движение пальцев по изменению ёмкости.",
        deck, [0, 0.084, 1.33], [0, 0.46, 0.40], [2.06, 0.022, 1.10], 0x232931);
    box(trackpad.node, [2.02, 0.018, 1.06], [0, 0.019, 0], 0x535b66);

    solid(deck.node, [.09,.014,.09], [2.38,.081,-1.92], 0x30363d, pin);
    solid(deck.node, [.018,.005,.018], [2.38,.091,-1.92], 0x88d8cc, pin);
    const display = part("display", "Дисплей", "Петли соединяют экран с основанием и удерживают угол наклона.",
        tray, [0, 1.20, -2.06], [-6.28, 0, 0], [5.70, 0.12, 0.19], 0x252b32);
    const screen = new T.Group();
    display.node.add(screen);
    const panel = part("panel", "ЖК-панель", "Жидкие кристаллы управляют светом подсветки в каждом субпикселе.",
        display, [0, 0, 0], [0, 0.42, 0.95], [5.88, 3.42, 0.13], 0x3c4146);
    screen.add(panel.node);
    panel.body.position.y = 1.76;
    panel.body.rotation.x = -0.21;
    panel.body.position.z = -0.37;
    const bezel = box(panel.node, [5.74, 3.28, 0.018], [0, 1.775, -0.295], 0x09121b);
    const glass = box(panel.node, [5.56, 3.06, 0.012], [0, 1.798, -0.282], 0x193746);
    bezel.rotation.x = glass.rotation.x = -0.21;
    const lens = solid(panel.node, [0.032, 0.015, 0.032], [0, 3.326, -0.61], 0x438598, pin);
    lens.rotation.x = Math.PI / 2 - 0.21;
    // A local, unlit screen texture keeps the display legible through an orbit.
    const wallpaper = document.createElement("canvas");
    wallpaper.width = 1024;
    wallpaper.height = 568;
    const ctx = wallpaper.getContext("2d");
    if (ctx.createLinearGradient) {
        const sky = ctx.createLinearGradient(0, 0, 900, 560);
        sky.addColorStop(0, "#0a1828");
        sky.addColorStop(0.54, "#13546a");
        sky.addColorStop(1, "#080e20");
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, 1024, 568);
        for (let i = 0; i < 125; i++) {
            ctx.beginPath();
            ctx.moveTo(0, 290 + i * 1.7);
            ctx.bezierCurveTo(480, 550 - i * 4, 490, -230 + i * 6, 1024, 165 + i * 1.1);
            ctx.strokeStyle = i < 60 ? "rgba(131,243,255,0.45)" : "rgba(83,162,244,0.42)";
            ctx.lineWidth = 1 + Math.sin(i * 0.08) * 0.7;
            ctx.stroke();
        }
        const map = new T.CanvasTexture(wallpaper);
        map.colorSpace = T.SRGBColorSpace;
        glass.material = new T.MeshBasicMaterial({map, toneMapped: false});
    }
    for (const x of [-2.13, 2.13]) {
        box(display.node, [.56,.09,.24], [x,-.025,.165], 0x242930);
        const hinge = solid(display.node, [.087,.54,.087], [x,.018,.085], 0x8b9399, pin);
        hinge.rotation.z = Math.PI/2;
        for (const end of [-1,1]) {
            const collar = solid(display.node, [.091,.031,.091], [x+end*.246,.018,.085], 0x31373c, pin);
            collar.rotation.z = Math.PI/2;
        }
    }
    const routes = [ram, gpu, ssd].map((target, i) => {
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
    return { root, screen, laminate, battery, cooler, cover, plug, tim, parts, board, tray, cpu, lid, fan, fastener, rotor, layers, routes };
}
