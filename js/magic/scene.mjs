import * as THREE from "./vendor/three/build/three.module.min.js";
import { toNdc } from "./gestures.mjs";
import { LIMITS } from "./physics.mjs";

function geometry(item) {
    if (item.type === "sphere") return new THREE.SphereGeometry(item.size[0], 32, 24);
    if (item.type === "cylinder") return new THREE.CylinderGeometry(item.size[0], item.size[0], item.size[1], 40);
    return new THREE.BoxGeometry(...item.size);
}

export class LabScene {
    constructor(stage, items) {
        this.stage = stage;
        this.overlay = stage.querySelector(".lab-markers");
        this.ink = this.overlay.getContext("2d");
        this.renderer = new THREE.WebGLRenderer({ canvas: stage.querySelector(".lab-world"), antialias: true, powerPreference: "high-performance" });
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
        this.renderer.shadowMap.enabled = true;
        this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        this.renderer.shadowMap.autoUpdate = false;
        this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
        this.renderer.toneMappingExposure = 1.15;
        this.world = new THREE.Scene();
        this.world.background = new THREE.Color(0x10191a);
        this.world.fog = new THREE.FogExp2(0x10191a, 0.038);
        this.camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
        this.camera.position.set(0, 6.6, 13);
        const focus = new THREE.Vector3(0, 1.35, 0);
        this.viewDistance = this.camera.position.distanceTo(focus);
        this.camera.lookAt(focus);
        this.camera.updateMatrixWorld();
        this.normal = new THREE.Vector3(0, 0, 1).applyQuaternion(this.camera.quaternion);
        this.right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
        this.up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion);
        this.ray = new THREE.Raycaster();
        this.plane = new THREE.Plane();
        this.renderPosition = new THREE.Vector3();
        this.renderRotation = new THREE.Quaternion();
        this.currentRotation = new THREE.Quaternion();
        this.items = items;
        this.meshes = items.map(item => {
            const material = new THREE.MeshStandardMaterial({ color: item.color, roughness: 0.33, metalness: 0.19 });
            const mesh = new THREE.Mesh(geometry(item), material);
            mesh.castShadow = true;
            mesh.receiveShadow = true;
            mesh.userData.item = item;
            this.world.add(mesh);
            return mesh;
        });

        const floor = new THREE.Mesh(new THREE.PlaneGeometry(90, 90),
            new THREE.MeshStandardMaterial({ color: 0x182726, roughness: 0.92 }));
        floor.rotation.x = -Math.PI / 2;
        floor.receiveShadow = true;
        this.world.add(floor);
        const grid = new THREE.GridHelper(34, 34, 0x416860, 0x38544e);
        grid.position.y = 0.004;
        grid.material.transparent = true;
        grid.material.opacity = 0.47;
        this.world.add(grid);
        const border = new THREE.LineLoop(
            new THREE.BufferGeometry().setFromPoints([
                [-LIMITS.x, -LIMITS.z], [LIMITS.x, -LIMITS.z], [LIMITS.x, LIMITS.z], [-LIMITS.x, LIMITS.z],
            ].map(([x, z]) => new THREE.Vector3(x, 0.012, z))),
            new THREE.LineBasicMaterial({ color: 0x5ca78d, transparent: true, opacity: 0.8 }),
        );
        this.world.add(border);

        this.world.add(new THREE.HemisphereLight(0xc0ebe5, 0x414653, 2.0));
        const key = new THREE.DirectionalLight(0xf6fff6, 3.4);
        key.position.set(-4.2, 8, 4);
        key.castShadow = true;
        Object.assign(key.shadow.camera, { left: -7, right: 7, top: 7, bottom: -7, near: 0.5, far: 24 });
        key.shadow.mapSize.set(1024, 1024);
        key.shadow.bias = -0.00025;
        key.shadow.normalBias = 0.018;
        this.world.add(key);
        const rim = new THREE.DirectionalLight(0x67afbf, 1.3);
        rim.position.set(5, 5, -5);
        this.world.add(rim);

        this.resize();
    }

    resize() {
        this.width = Math.max(1, this.stage.clientWidth);
        this.height = Math.max(1, this.stage.clientHeight);
        const aspect = this.width / this.height;
        const halfY = Math.max(3.2, 5.9 / aspect);
        this.camera.aspect = aspect;
        this.camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(halfY / this.viewDistance));
        this.camera.updateProjectionMatrix();
        this.renderer.setSize(this.width, this.height, false);
        const ratio = this.renderer.getPixelRatio();
        this.overlay.width = Math.round(this.width * ratio);
        this.overlay.height = Math.round(this.height * ratio);
        this.ink.setTransform(ratio, 0, 0, ratio, 0, 0);
        this.resized = true;
    }

    setTrackingQuality(enabled) {
        this.trackingQuality = enabled;
        const ratio = Math.min(window.devicePixelRatio || 1, enabled ? 1 : 1.5);
        if (ratio === this.renderer.getPixelRatio()) return;
        this.renderer.setPixelRatio(ratio);
        this.resize();
    }

    supportsTrackingGPU() {
        const gl = this.renderer.getContext();
        const info = gl.getExtension("WEBGL_debug_renderer_info");
        const renderer = info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
        return Boolean(renderer && !/swiftshader|llvmpipe|softpipe|software|basic render/i.test(renderer));
    }

    depth(position) {
        return position.dot(this.normal);
    }

    project(point, depth) {
        this.ray.setFromCamera(toNdc(point), this.camera);
        this.plane.set(this.normal, -depth);
        return this.ray.ray.intersectPlane(this.plane, new THREE.Vector3());
    }

    angle(vector) {
        return Math.atan2(vector.dot(this.up), vector.dot(this.right));
    }

    bound(position) {
        return position.set(
            THREE.MathUtils.clamp(position.x, -LIMITS.x, LIMITS.x),
            THREE.MathUtils.clamp(position.y, 0.16, LIMITS.y - 0.14),
            THREE.MathUtils.clamp(position.z, -LIMITS.z, LIMITS.z),
        );
    }

    hit(point) {
        this.ray.setFromCamera(toNdc(point), this.camera);
        return this.ray.intersectObjects(this.meshes, false)[0]?.object.userData.item ?? null;
    }

    near(point, item) {
        const hit = this.hit(point);
        if (hit) return hit === item;
        const mesh = this.meshes[this.items.indexOf(item)];
        const projected = mesh.position.clone().project(this.camera);
        const dx = (point.x - (projected.x / 2 + 0.5)) * this.width;
        const dy = (point.y - (0.5 - projected.y / 2)) * this.height;
        const edge = mesh.position.clone().addScaledVector(this.right, Math.max(...item.size) * item.scale * 0.64)
            .project(this.camera);
        const radius = (edge.x - projected.x) * this.width / 2;
        return Math.hypot(dx, dy) < Math.max(24, radius);
    }

    paintMarkers(markers) {
        const ink = this.ink;
        ink.clearRect(0, 0, this.width, this.height);
        for (const marker of markers) {
            const { x, y } = marker.point;
            const size = marker.holding ? 10 : 9;
            ink.save();
            ink.globalAlpha = marker.opacity;
            ink.translate(x * this.width, y * this.height);
            ink.lineWidth = 2;
            ink.strokeStyle = marker.id === "mouse" ? "#d2e7dd" : marker.colorId % 2 ? "#9ef4c5" : "#acdfff";
            ink.fillStyle = marker.holding ? ink.strokeStyle : "#162828";
            ink.beginPath();
            ink.arc(0, 0, marker.closed ? size - 2 : size, 0, 2 * Math.PI);
            ink.fill();
            ink.stroke();
            ink.restore();
        }
    }

    render(alpha, active, hover, markers, markersChanged, time) {
        let moved = this.resized;
        for (let index = 0; index < this.items.length; index++) {
            const item = this.items[index];
            const mesh = this.meshes[index];
            const position = this.renderPosition.copy(item.previousPosition).lerp(item.body.translation(), alpha);
            const rotation = this.renderRotation.copy(item.previousRotation).slerp(this.currentRotation.copy(item.body.rotation()), alpha);
            if (mesh.position.distanceToSquared(position) > 1e-8 || Math.abs(mesh.quaternion.dot(rotation)) < 0.999999
                || mesh.scale.x !== item.scale) {
                mesh.position.copy(position);
                mesh.quaternion.copy(rotation);
                mesh.scale.setScalar(item.scale);
                moved = true;
            }
        }
        const selectionChanged = active !== this.active || hover !== this.hover;
        if (selectionChanged) {
            for (const mesh of this.meshes) {
                const item = mesh.userData.item;
                mesh.material.emissive.set(item === active ? 0x4ea78e : item === hover ? 0x378273 : 0x0);
                mesh.material.emissiveIntensity = item === active ? 0.7 : 0.35;
            }
            this.active = active;
            this.hover = hover;
        }
        if (moved) this.shadowDirty = true;
        const shadowInterval = this.trackingQuality ? 64 : 32;
        const refreshShadow = this.shadowDirty && (this.resized || time - (this.lastShadow ?? -Infinity) >= shadowInterval);
        if (moved || selectionChanged || refreshShadow) {
            this.renderer.shadowMap.needsUpdate = refreshShadow;
            this.renderer.render(this.world, this.camera);
            if (refreshShadow) {
                this.shadowDirty = false;
                this.lastShadow = time;
            }
        }
        if (this.resized || markersChanged) {
            this.paintMarkers(markers);
        }
        this.resized = false;
    }

    dispose() {
        this.world.traverse(node => {
            node.geometry?.dispose();
            node.material?.dispose();
            node.shadow?.dispose();
        });
        this.renderer.dispose();
        this.renderer.forceContextLoss();
    }
}
