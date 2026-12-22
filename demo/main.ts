import { localize } from './i18n.js';
import { createMoon } from './moon.js';
import * as THREE from 'three';
import { OrbitControls } from '../src/three.js';
import { MapControls } from './map-controls.js';

const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const messages = localize();
const map = get('map');
const img = document.querySelector('img')!;
const canvas = document.querySelector('canvas')!;
const model = get<HTMLSelectElement>('model');
model.value = new URLSearchParams(window.location.search).get('model') === 'moon' ? 'Moon' : 'Earth';
const status = get('status');
const url = import.meta.env.BASE_URL + 'land_ocean_ice_cloud_2048.jpg';
const plane = new MapControls(img);
plane.connect(map);
let orbit: OrbitControls<THREE.PerspectiveCamera> | undefined;
let error = '';
let ready = false;
function show(flat: boolean) {
    canvas.hidden = flat;
    map.hidden = !flat;
    get('settings').hidden = flat;
    get('flat').setAttribute('aria-pressed', String(flat));
    get('globe').setAttribute('aria-pressed', String(!flat));
    const name = model.selectedOptions[0].text;
    canvas.setAttribute('aria-label', name);
    document.querySelector('footer')!.textContent = (flat ? messages.earth : name) + ' · 2048 × 1024';
    const loading = flat ? !img.complete : !ready && !error;
    const mapError = img.complete && !img.naturalWidth ? messages.mapError : '';
    status.classList.toggle('loading', loading);
    status.textContent = flat
        ? loading
            ? messages.loadingMap
            : mapError
        : loading
          ? messages.loadingModel(name)
          : error;
    get('help').innerText = flat ? messages.mapHelp : messages.globeHelp;
}
img.onload = img.onerror = () => {
    if (!map.hidden) show(true);
};
img.src = url;
get('flat').onclick = () => show(true);
get('globe').onclick = () => show(false);
get('reset').onclick = () => {
    if (map.hidden) orbit?.reset();
    else plane.reset();
};
show(false);

function configure(c: OrbitControls<THREE.PerspectiveCamera>) {
    const pitch = get<HTMLInputElement>('pitch'),
        yaw = get<HTMLInputElement>('yaw');
    function limits() {
        const p = THREE.MathUtils.degToRad(+pitch.value);
        c.minPolarAngle = Math.PI / 2 - p;
        c.maxPolarAngle = Math.PI / 2 + p;
        c.maxAzimuthAngle = +yaw.value === 180 ? Infinity : THREE.MathUtils.degToRad(+yaw.value);
        c.minAzimuthAngle = -c.maxAzimuthAngle;
        for (const input of [pitch, yaw])
            document.querySelector('output[for="' + input.id + '"]')!.textContent = '±' + input.value + '°';
        c.update();
    }
    pitch.oninput = yaw.oninput = limits;
    limits();
    c.enableRoll = c.enableTouchRoll = c.enableTrackpadRoll = c.enableDamping = true;
    const options = [
        'enableRotate',
        'enableZoom',
        'zoomToCursor',
        'enablePan',
        'screenSpacePanning',
        'enableRoll',
        'enableDamping',
        'autoRotate',
    ] as const;
    for (const key of options) {
        const label = document.createElement('label'),
            input = document.createElement('input');
        input.type = 'checkbox';
        input.role = 'switch';
        input.checked = c[key];
        input.onchange = () => {
            c[key] = input.checked;
        };
        label.append(messages[key], input);
        get('switches').append(label);
    }
}
async function init() {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    const scene = new THREE.Scene(),
        camera = new THREE.PerspectiveCamera(40, 1, 0.01, 100);
    camera.position.z = 3.6;
    // Use a separate camera for gesture calculations only.
    const inputCamera = camera.clone();
    const controls = (orbit = new OrbitControls(inputCamera, canvas));
    controls.minDistance = 1.12;
    controls.maxDistance = 10;
    configure(controls);
    const light = new THREE.DirectionalLight(0xfff6e9, 2.65);
    light.position.set(-4, 4, 5);
    scene.add(light, new THREE.AmbientLight(0xc1dfff, 0.75));
    const loader = new THREE.TextureLoader();
    const globe = new THREE.Group();
    scene.add(globe);
    let dirty = true,
        last = performance.now();

    async function createEarth() {
        const color = await loader.loadAsync(url);
        color.colorSpace = THREE.SRGBColorSpace;
        const earth = new THREE.Mesh(
            new THREE.SphereGeometry(1, 128, 80),
            new THREE.MeshPhongMaterial({ map: color, specular: 0x080b10 }),
        );
        earth.rotation.y = -2.05;
        return earth;
    }

    const models = new Map<string, Promise<THREE.Mesh>>();
    async function selectModel() {
        const name = model.value;
        globe.clear();
        ready = false;
        error = '';
        dirty = true;
        show(!map.hidden);
        try {
            if (!models.has(name)) models.set(name, name === 'Moon' ? createMoon(loader) : createEarth());
            const mesh = await models.get(name)!;
            if (name !== model.value) return;
            globe.add(mesh);
            ready = true;
            dirty = true;
        } catch (e) {
            models.delete(name);
            if (name !== model.value) return;
            console.error(e);
            error = messages.modelError(model.selectedOptions[0].text);
        }
        show(!map.hidden);
    }
    model.disabled = false;
    model.onchange = selectModel;
    void selectModel();
    controls.addEventListener('change', () => {
        dirty = true;
    });
    new ResizeObserver(() => {
        const { clientWidth: w, clientHeight: h } = canvas;
        if (!w || !h) return;
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.fov = (2 * Math.atan(Math.tan(Math.PI / 9) / Math.min(1, w / h)) * 180) / Math.PI;
        camera.updateProjectionMatrix();
        inputCamera.aspect = camera.aspect;
        inputCamera.fov = camera.fov;
        inputCamera.updateProjectionMatrix();
        dirty = true;
    }).observe(canvas);
    renderer.setAnimationLoop((now) => {
        const dt = Math.min(0.1, (now - last) / 1000);
        last = now;
        if (canvas.hidden) return;
        controls.update(dt);
        if (dirty) {
            // Apply the inverse input pose to the globe, keeping lights and viewpoint fixed.
            globe.quaternion.copy(inputCamera.quaternion).invert();
            globe.position.copy(inputCamera.position).applyQuaternion(globe.quaternion).negate().add(camera.position);
            renderer.render(scene, camera);
            dirty = false;
        }
    });
}
init().catch((e) => {
    console.error(e);
    error = messages.globeError;
    show(!map.hidden);
});
