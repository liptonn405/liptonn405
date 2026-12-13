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
        this.world.background = new THREE.Color(0x101c27);
        this.world.fog = new THREE.FogExp2(0x101c27, 0.038);
        this.camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
        this.camera.position.set(0, 6.6, 13);
        const focus = new THREE.Vector3(0, 1.35, 0);
        this.viewDistance = this.camera.position.distanceTo(focus);
        this.focus = focus;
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
        this.localContact=true;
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
            new THREE.MeshStandardMaterial({ color: 0x162431, roughness: 0.92 }));
        floor.rotation.x = -Math.PI / 2;
        floor.receiveShadow = true;
        this.floor = floor;
        this.floorSurface = floor.material;
        this.shadowSurface = new THREE.ShadowMaterial({opacity: 0.28});
        this.world.add(floor);
        const grid = new THREE.GridHelper(34, 34, 0x476879, 0x344956);
        grid.position.y = 0.004;
        grid.material.transparent = true;
        grid.material.opacity = 0.47;
        this.world.add(grid);
        const border = new THREE.LineLoop(
            new THREE.BufferGeometry().setFromPoints([
                [-LIMITS.x, -LIMITS.z], [LIMITS.x, -LIMITS.z], [LIMITS.x, LIMITS.z], [-LIMITS.x, LIMITS.z],
            ].map(([x, z]) => new THREE.Vector3(x, 0.012, z))),
            new THREE.LineBasicMaterial({ color: 0x48768d, transparent: true, opacity: 0.8 }),
        );
        this.world.add(border);
        this.guides = [grid, border];

        this.world.add(new THREE.HemisphereLight(0xe2e8f2, 0x444952, 1.8));
        const key = new THREE.DirectionalLight(0xfff5eb, 3.25);
        key.position.set(-4.2, 8, 4);
        key.castShadow = true;
        Object.assign(key.shadow.camera, { left: -7, right: 7, top: 7, bottom: -7, near: 0.5, far: 24 });
        key.shadow.mapSize.set(1024, 1024);
        key.shadow.bias = -0.00025;
        key.shadow.normalBias = 0.018;
        this.world.add(key);
        const rim = new THREE.DirectionalLight(0x92bbdb, 1.6);
        rim.position.set(5, 5, -5);
        this.world.add(rim);
        const fill = new THREE.DirectionalLight(0xbadfff, 1.4);
        fill.position.set(3, 4, 7);
        this.world.add(fill);
        const serviceFill = new THREE.DirectionalLight(0xc1d3e1, 1.45);
        serviceFill.position.set(-2,-6,3);
        this.world.add(serviceFill);

        this.trackingGPU = this.supportsTrackingGPU();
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
        const ratio = Math.min(window.devicePixelRatio || 1,1.5);
        this.overlay.width = Math.round(this.width * ratio);
        this.overlay.height = Math.round(this.height * ratio);
        this.ink.setTransform(ratio, 0, 0, ratio, 0, 0);
        this.resized = true;
    }

    get pixelRatioCap() {
        const max = !this.trackingQuality ? 1.5 : this.trackingGPU ? 1 : .75;
        return Math.min(window.devicePixelRatio || 1, max);
    }

    setTrackingQuality(enabled) {
        this.trackingQuality = enabled;
        // With a software WebGL renderer the shadow pass competes with the CPU
        // worker. Keep the 2D cursor sharp and spend less CPU on the 3D scene.
        const shadows = !enabled || this.trackingGPU;
        if (this.renderer.shadowMap.enabled !== shadows) {
            this.renderer.shadowMap.enabled = shadows;
            this.shadowDirty = this.contentDirty = true;
        }
        if (this.pixelRatioCap === this.renderer.getPixelRatio()) return;
        this.renderer.setPixelRatio(this.pixelRatioCap);
        this.resize();
    }

    frameView(target, distance, direction = this.normal) {
        this.stopOrbit();
        this.viewGoal = { focus:target.clone(), position:target.clone().addScaledVector(direction,distance) };
    }

    resetView(engineering) {
        const focus = new THREE.Vector3(0, engineering ? 1.1 : 1.35, 0);
        const direction = engineering ? new THREE.Vector3(2.4,8.8,9) : new THREE.Vector3(0,5.25,13);
        this.frameView(focus, engineering ? Math.max(11.9, 12.2 / Math.min(1,this.camera.aspect)) : this.viewDistance, direction.normalize());
    }

    fitBounds(bounds, margin=1.22) {
        const focus=bounds.getCenter(new THREE.Vector3());
        const halfY=Math.tan(this.camera.fov*Math.PI/360);
        let distance=2;
        for(const x of [bounds.min.x,bounds.max.x]) for(const y of [bounds.min.y,bounds.max.y]) for(const z of [bounds.min.z,bounds.max.z]){
            const corner=new THREE.Vector3(x,y,z).sub(focus);
            const projected=Math.max(Math.abs(corner.dot(this.up)),Math.abs(corner.dot(this.right))/this.camera.aspect);
            distance=Math.max(distance,corner.dot(this.normal)+projected*margin/halfY);
        }
        this.frameView(focus, distance);
    }

    queueOrbit(dx,dy) {
        this.viewGoal=null;
        this.orbitX=(this.orbitX || 0)+dx;
        this.orbitY=(this.orbitY || 0)+dy;
    }

    stopOrbit() {this.orbitX=this.orbitY=0;}

    orbit(dx,dy) {
        this.viewGoal = null;
        const spherical = new THREE.Spherical().setFromVector3(this.camera.position.clone().sub(this.focus));
        spherical.theta -= dx*4.2;
        const [min,max] = this.orbitRange ?? [.16,1.49];
        spherical.phi = THREE.MathUtils.clamp(spherical.phi - dy*3.1,min,max);
        this.camera.position.setFromSpherical(spherical).add(this.focus);
        this.align();
    }

    align() {
        this.camera.lookAt(this.focus);
        this.camera.updateMatrixWorld();
        this.normal.set(0,0,1).applyQuaternion(this.camera.quaternion);
        this.right.set(1,0,0).applyQuaternion(this.camera.quaternion);
        this.up.set(0,1,0).applyQuaternion(this.camera.quaternion);
        this.resized = true;
    }

    stepView(dt) {
        if(Math.abs(this.orbitX || 0)+Math.abs(this.orbitY || 0)>.0001){
            const alpha=1-Math.exp(-dt/38);
            this.orbit(this.orbitX*alpha,this.orbitY*alpha);
            this.orbitX*=1-alpha;this.orbitY*=1-alpha;
        }
        if (!this.viewGoal) return;
        const goal = this.viewGoal;
        const alpha = 1 - Math.exp(-dt / 145);
        this.camera.position.lerp(goal.position,alpha);
        this.focus.lerp(goal.focus,alpha);
        if (this.camera.position.distanceToSquared(goal.position) + this.focus.distanceToSquared(goal.focus) < 1e-6) {
            this.camera.position.copy(goal.position);
            this.focus.copy(goal.focus);
            this.viewGoal = null;
        }
        this.align();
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
        this.plane.set(this.normal, -Math.min(depth,this.depth(this.camera.position)-this.camera.near*2));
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

    renderedPose(item) {
        const mesh = this.meshes[this.items.indexOf(item)];
        if (!mesh) return null;
        return {position: mesh.position.clone(), rotation: mesh.quaternion.clone(), scale: mesh.scale.x};
    }

    contact(point, item) {
        const mesh = this.meshes[this.items.indexOf(item)];
        this.ray.setFromCamera(toNdc(point), this.camera);
        return this.ray.intersectObject(mesh, false)[0]?.point;
    }

    screenPoint(position) {
        const ndc = position.clone().project(this.camera);
        return {x: ndc.x * 0.5 + 0.5, y: 0.5 - ndc.y * 0.5};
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
            if (marker.paused) {
                ink.strokeStyle = "#ffc16e";
                ink.setLineDash([4, 3]);
            } else if (marker.holding) ink.strokeStyle = "#77ffc5";
            ink.fillStyle = marker.holding && !marker.paused ? ink.strokeStyle : "#162828";
            ink.beginPath();
            ink.arc(0, 0, marker.closed ? size - 2 : size, 0, 2 * Math.PI);
            ink.fill();
            ink.stroke();
            if(marker.progress>0){
                ink.strokeStyle="#f1c47c";ink.beginPath();
                ink.arc(0,0,size+5,-Math.PI/2,2*Math.PI*marker.progress-Math.PI/2);ink.stroke();
            }
            if(this.effects && marker.holding){
                marker.trail??=[];
                const last=marker.trail.at(-1);
                if(!last || Math.hypot(x-last.x,y-last.y)>.002)marker.trail.push({x,y});
                if(marker.trail.length>8)marker.trail.shift();
                ink.globalAlpha*=.35;ink.beginPath();ink.moveTo(0,0);
                for(let i=marker.trail.length-1;i>=0;i--)ink.lineTo((marker.trail[i].x-x)*this.width,(marker.trail[i].y-y)*this.height);
                ink.stroke();
            }else marker.trail=null;
            ink.restore();
        }
    }

    render(alpha, active, hover, markers, markersChanged, time, heldPose, paused) {
        let moved = this.resized;
        for (let index = 0; this.meshes[0].visible && index < this.items.length; index++) {
            const item = this.items[index];
            const mesh = this.meshes[index];
            const held = item === active && heldPose;
            const position = held?.position ?? this.renderPosition.copy(item.previousPosition).lerp(item.body.translation(), alpha);
            const rotation = held?.rotation ?? this.renderRotation.copy(item.previousRotation).slerp(this.currentRotation.copy(item.body.rotation()), alpha);
            const poseChanged = held
                ? !mesh.position.equals(position) || !mesh.quaternion.equals(rotation)
                : mesh.position.distanceToSquared(position) > 1e-8 || Math.abs(mesh.quaternion.dot(rotation)) < .999999;
            if (poseChanged || mesh.scale.x !== item.scale) {
                mesh.position.copy(position);
                mesh.quaternion.copy(rotation);
                mesh.scale.setScalar(item.scale);
                moved = true;
            }
        }
        const selectionChanged = active !== this.active || hover !== this.hover || this.paused !== paused;
        if (selectionChanged) {
            for (const mesh of this.meshes) {
                const item = mesh.userData.item;
                mesh.material.emissive.set(item === active ? (paused ? 0xdc8236 : 0x4ea78e) : item === hover ? 0x378273 : 0x0);
                mesh.material.emissiveIntensity = item === active ? 0.7 : 0.35;
            }
            this.paused = paused;
            this.active = active;
            this.hover = hover;
        }
        if (moved) this.shadowDirty = true;
        const shadowInterval = this.trackingQuality ? 100 : 32;
        const refreshShadow = this.renderer.shadowMap.enabled && this.shadowDirty && (this.resized || time - (this.lastShadow ?? -Infinity) >= shadowInterval);
        if (moved || selectionChanged || refreshShadow || this.contentDirty) {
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
        this.contentDirty=false;
    }

    dispose() {
        this.world.traverse(node => {
            node.geometry?.dispose();
            node.material?.map?.dispose();
            node.material?.dispose();
            node.shadow?.dispose();
        });
        this.shadowSurface.dispose();
        this.floorSurface.dispose();
        this.renderer.dispose();
        this.renderer.forceContextLoss();
    }
}
