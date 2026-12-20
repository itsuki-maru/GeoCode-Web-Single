import {
  Color,
  DirectionalLight,
  HemisphereLight,
  MathUtils,
  Mesh,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Raycaster,
  Scene,
  ShaderMaterial,
  ShadowMaterial,
  Vector2,
  Vector3,
  WebGLRenderer,
  type WebGLRenderTarget,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import type { Model } from "./model";

// 床は目盛り用。向こう側の面を隠さず、遠くの線は薄くする。
function gridFloor() {
  const material = new ShaderMaterial({
    uniforms: { ink: { value: new Color(0x8196b0) } },
    transparent: true,
    depthWrite: false,
    vertexShader: `
      varying vec2 coord;
      void main(){
        coord = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.);
      }`,
    fragmentShader: `
      varying vec2 coord;
      uniform vec3 ink;
      void main(){
        vec2 line = abs(fract(coord - 0.5) - 0.5) / fwidth(coord);
        float fade = 1.0 - smoothstep(2., 13., length(coord));
        gl_FragColor = vec4(ink, 0.25 * fade * (1.0 - min(1., min(line.x,line.y))));
        #include <colorspace_fragment>
      }`,
  });
  const grid = new Mesh(new PlaneGeometry(30, 30), material);
  grid.rotation.x = -Math.PI / 2;
  return grid;
}

function axisIndicator(svg: SVGSVGElement) {
  const axes = [
    ["X", "#e45662"],
    ["Y", "#249670"],
    ["Z", "#3976ea"],
  ].map(([label, color]) => {
    const axis = document.createElementNS(svg.namespaceURI, "g");
    axis.innerHTML = `<path stroke="${color}" stroke-width="2.4" />
      <circle r="11" fill="${color}"/><text y="4.6">${label}</text>`;
    svg.append(axis);
    return axis;
  });
  return (camera: PerspectiveCamera) => {
    const e = camera.matrixWorldInverse.elements;
    axes.forEach((group, index) => {
      const x = e[4 * index] * 39,
        y = -e[4 * index + 1] * 39;
      group.children[0].setAttribute("d", `M0 0L${x} ${y}`);
      for (const child of [group.children[1], group.children[2]])
        child.setAttribute("transform", `translate(${x} ${y})`);
    });
  };
}

export function createScene(canvas: HTMLCanvasElement, fail: (message: string) => void) {
  const context = canvas.getContext("webgl2", { alpha: true, antialias: true });
  if (!context)
    throw new Error(
      "WebGL 2 が使えません。ブラウザの設定とハードウェアアクセラレーションをご確認ください。",
    );
  const renderer = new WebGLRenderer({ canvas, context, alpha: true, antialias: true });
  const scene = new Scene();
  const camera = new PerspectiveCamera(33, 1, 0.002, 400);
  const controls = new OrbitControls(camera, canvas);
  controls.zoomToCursor = true;
  controls.minDistance = 0.015;
  controls.maxDistance = 180;
  controls.autoRotateSpeed = 1.1;
  const axes = document.querySelector<SVGSVGElement>("#axes")!;
  const showAxes = axisIndicator(axes);
  const grid = gridFloor();
  const base = new Mesh(
    grid.geometry,
    new ShadowMaterial({ opacity: 0.2, color: 0x182341, depthWrite: false }),
  );
  base.rotation.x = -Math.PI / 2;
  const ambient = new HemisphereLight(0xfffaff, 0xe9efff, 1.9);
  const sun = new DirectionalLight(0xfff5e6, 2.24);
  sun.position.set(-4, 9, 6);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  sun.shadow.mapSize.set(1536, 1536);
  Object.assign(sun.shadow.camera, { left: -5, right: 5, bottom: -5, top: 5, near: 1, far: 24 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.normalBias = 0.007;
  sun.shadow.radius = 3;
  scene.add(grid, base, ambient, sun);

  let model: Model | undefined;
  let studio: WebGLRenderTarget | undefined;
  let frame = 0,
    previous = 0;
  let lost = false;
  const events = new AbortController();
  const direction = new Vector3(0.61, 0.49, 1).normalize();
  const right = new Vector3().crossVectors(camera.up, direction).normalize();
  const up = new Vector3().crossVectors(direction, right);
  function invalidate() {
    if (!frame && !lost && !events.signal.aborted) frame = requestAnimationFrame(draw);
  }
  function draw(now: number) {
    frame = 0;
    if (!model || lost) return;
    if (controls.autoRotate) {
      controls.update(Math.min((now - previous) / 1000, 0.05));
      invalidate();
    }
    previous = now;
    try {
      renderer.render(scene, camera);
      showAxes(camera);
    } catch {
      controls.autoRotate = false;
      fail("描画できません。ほかのタブを閉じるか、小さいGLBをお試しください。");
    }
  }

  // 初期視点から見た直方体の8頂点が、ツールバーを除いた領域に収まる距離。
  function fitDistance() {
    if (!model) return 1;
    const { clientHeight: h, clientWidth: w } = canvas;
    // iframe表示や画面回転の途中は幅・高さが0になり得る。表示後のresizeで合わせる。
    if (!w || !h) return 1;
    const tan = Math.tan(MathUtils.degToRad(camera.fov / 2));
    const vertical = tan * Math.max(0.45, (h - 176) / h);
    const horizontal = tan * camera.aspect * 0.88;
    let distance = 0;
    const corner = new Vector3();
    for (const x of [-1, 1])
      for (const y of [-1, 1])
        for (const z of [-1, 1]) {
          corner.set(x, y, z).multiply(model.half);
          const depth = corner.dot(direction);
          distance = Math.max(
            distance,
            depth + Math.abs(corner.dot(right)) / horizontal,
            depth + Math.abs(corner.dot(up)) / vertical,
          );
        }
    return distance;
  }

  let initialDistance = 1;
  function reset() {
    if (!model) return;
    initialDistance = fitDistance();
    controls.target.set(0, 0, 0);
    camera.position.copy(direction).multiplyScalar(initialDistance);
    controls.update();
    invalidate();
  }
  function resize() {
    const { clientWidth: w, clientHeight: h } = canvas;
    if (!w || !h || events.signal.aborted) return;
    const ratio = Math.min(devicePixelRatio, 2, Math.sqrt(3_500_000 / (w * h)));
    renderer.setSize(Math.round(w * ratio), Math.round(h * ratio), false);
    // 下端の操作パネルと、手前に張り出す床の分だけ投影中心を上げる。
    camera.setViewOffset(w, h, 0, Math.min(h * 0.1, w < h ? 50 : 72), w, h);
    if (model) {
      const distance = fitDistance();
      camera.position
        .sub(controls.target)
        .multiplyScalar(distance / initialDistance)
        .add(controls.target);
      initialDistance = distance;
      controls.update();
    }
    invalidate();
  }

  function environment() {
    if (!studio) {
      // 金属光沢を持つマテリアルにも反射光を与える。外部の環境画像は不要。
      const room = new RoomEnvironment();
      const pmrem = new PMREMGenerator(renderer);
      try {
        studio = pmrem.fromScene(room);
      } finally {
        room.dispose();
        pmrem.dispose();
      }
    }
    return studio.texture;
  }

  function display(next: Model) {
    if (events.signal.aborted) throw new Error("3Dビューアは終了しています。");
    if (lost) throw new Error("GPUとの接続が切れています。ページを再読み込みしてください。");
    scene.environment = next.sample ? null : environment();
    if (model) {
      scene.remove(model.root);
      model.dispose();
    }
    model = next;
    scene.add(model.root);
    // 半球光と日光を併用するので、環境光による明部の白飛びを抑える。
    scene.environmentIntensity = 0.24;
    ambient.intensity = model.sample ? 1.9 : 1.36;
    sun.intensity = model.sample ? 2.24 : 1.45;
    grid.position.y = -model.half.y - 0.004;
    base.position.y = -model.half.y - 0.002;
    base.visible = sun.castShadow = model.sample;
    renderer.shadowMap.needsUpdate = model.sample;
    reset();
  }

  function center(x: number, y: number) {
    if (!model) return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const ray = new Raycaster();
    ray.setFromCamera(
      new Vector2((2 * (x - rect.left)) / rect.width - 1, 1 - (2 * (y - rect.top)) / rect.height),
      camera,
    );
    const hit = ray.intersectObject(model.root)[0];
    if (hit) {
      controls.target.copy(hit.point);
      controls.update();
      invalidate();
    }
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();
  controls.addEventListener("change", invalidate);
  canvas.addEventListener(
    "webglcontextlost",
    (event) => {
      event.preventDefault();
      lost = true;
      fail("GPUとの接続が切れました。ほかのタブを閉じてページを再読み込みしてください。");
    },
    { signal: events.signal },
  );
  canvas.addEventListener(
    "webglcontextrestored",
    () => {
      lost = false;
      studio?.dispose();
      studio = undefined;
      if (model && !model.sample) scene.environment = environment();
      renderer.shadowMap.needsUpdate = true;
      invalidate();
    },
    { signal: events.signal },
  );
  function dispose() {
    if (events.signal.aborted) return;
    events.abort();
    cancelAnimationFrame(frame);
    observer.disconnect();
    controls.removeEventListener("change", invalidate);
    controls.dispose();
    model?.dispose();
    model = undefined;
    scene.clear();
    scene.environment = null;
    sun.dispose();
    studio?.dispose();
    grid.geometry.dispose();
    grid.material.dispose();
    base.material.dispose();
    axes.replaceChildren();
    renderer.dispose();
    renderer.forceContextLoss();
  }
  return {
    dispose,
    display,
    reset,
    center,
    zoom(factor: number) {
      camera.position.sub(controls.target).multiplyScalar(factor).add(controls.target);
      controls.update();
    },
    rotate(active: boolean) {
      controls.autoRotate = active;
      invalidate();
    },
    wireframe(active: boolean) {
      model?.wireframe(active);
      invalidate();
    },
    grid(active: boolean) {
      grid.visible = active;
      invalidate();
    },
  };
}
