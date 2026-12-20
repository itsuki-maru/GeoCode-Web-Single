import {
  Box3,
  MathUtils,
  PerspectiveCamera,
  Raycaster,
  Scene,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { SparkRenderer, SplatFileType, SplatMesh } from "@sparkjsdev/spark";

// Scaniverse では遠景を巨大な球で表現することがある。外側から球を
// 見てしまわないよう、遠景があるときは被写体付近の点群から視点を決める。
function framing(mesh: SplatMesh) {
  const samples: Vector3[] = [];
  const packed = mesh.packedSplats!;
  const stride = Math.max(1, Math.ceil(mesh.numSplats / 16000));
  for (let i = 0; i < mesh.numSplats; i += stride) {
    const { center } = packed.getSplat(i);
    if (!Number.isFinite(center.x + center.y + center.z)) continue;
    samples.push(center.clone());
  }
  if (!samples.length) throw new Error("表示できる座標がありません。");
  const box = new Box3();
  const median = new Vector3();
  for (let i = 0; i < 3; i++) {
    const axis = samples.map((p) => p.getComponent(i)).sort((a, b) => a - b);
    const edge = Math.floor(axis.length * 0.01);
    box.min.setComponent(i, axis[edge]);
    box.max.setComponent(i, axis[axis.length - 1 - edge]);
    median.setComponent(i, axis[Math.floor(axis.length / 2)]);
  }
  const distances = samples.map((p) => p.distanceTo(median)).sort((a, b) => a - b);
  const typical = distances[Math.floor(distances.length / 2)];
  if (typical > 0 && distances[Math.floor(distances.length * 0.98)] > typical * 3) {
    return { center: median, radius: typical, elevation: 0.22 };
  }
  const radius = box.getSize(new Vector3()).length() / 2 || 1;
  return { center: box.getCenter(new Vector3()), radius, elevation: 0 };
}

export interface SpzSource {
  stream: ReadableStream<Uint8Array>;
  size: number;
  numSplats: number;
}

// Spark はストリームを最後まで読む。キャンセル時は未読部分を渡さず終了させる。
async function decode(source: SpzSource, signal: AbortSignal) {
  const reader = source.stream.getReader();
  const stop = () => void reader.cancel().catch(() => {});
  signal.addEventListener("abort", stop);
  let readFailed = false;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (chunk.done) controller.close();
        else controller.enqueue(chunk.value);
      } catch {
        readFailed = true;
        controller.close();
      }
    },
  });
  const mesh = new SplatMesh({
    stream,
    streamLength: source.size,
    fileType: SplatFileType.SPZ,
    editable: false,
  });
  try {
    await mesh.initialized;
    signal.throwIfAborted();
    if (readFailed || mesh.numSplats !== source.numSplats) throw new Error("Incomplete SPZ");
    return mesh;
  } catch (error) {
    mesh.dispose();
    if (!signal.aborted) console.warn("SPZ decode", error);
    throw new Error("SPZ を展開できません。ファイルの破損や書き出し形式をご確認ください。");
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
}

export async function openViewer(
  host: HTMLElement,
  source: SpzSource,
  signal: AbortSignal,
  fail: (message: string) => void,
) {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("webgl2", { antialias: false, alpha: false });
  if (!context)
    throw new Error(
      "WebGL 2 を利用できません。ブラウザのハードウェアアクセラレーションをご確認ください。",
    );
  const renderer = new WebGLRenderer({ canvas, context });
  const scene = new Scene();
  const camera = new PerspectiveCamera(55);
  const controls = new OrbitControls(camera, canvas);
  let frame = 0;
  let previousTime = 0;
  let mesh: SplatMesh | undefined;
  let spark: SparkRenderer | undefined;
  const observer = new ResizeObserver(resize);
  const colors = [0x303033, 0x59595e, 0xf5f5f5, 0x000000];
  let color = 0;

  function invalidate() {
    if (!frame && !signal.aborted) frame = requestAnimationFrame(render);
  }
  function render(now: number) {
    frame = 0;
    try {
      if (controls.autoRotate) {
        controls.update(Math.min((now - previousTime) / 1000, 0.05));
        invalidate();
      }
      previousTime = now;
      renderer.render(scene, camera);
    } catch (error) {
      console.warn(error);
      fail("描画できません。ほかのタブを閉じるか、小さい SPZ をお試しください。");
    }
  }
  function resize() {
    const { clientWidth: w, clientHeight: h } = host;
    if (!w || !h || signal.aborted) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    // 高DPIのタブレットでも描画バッファを約300万画素以内に収める。
    const ratio = Math.min(devicePixelRatio, 2, Math.sqrt(3_000_000 / (w * h)));
    renderer.setSize(Math.round(w * ratio), Math.round(h * ratio), false);
    invalidate();
  }

  signal.addEventListener(
    "abort",
    () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      controls.dispose();
      spark?.dispose();
      mesh?.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
    { once: true },
  );
  canvas.addEventListener(
    "webglcontextlost",
    (event) => {
      event.preventDefault();
      fail("GPU との接続が切れました。ほかのタブを閉じて、もう一度ファイルを開いてください。");
    },
    { signal },
  );

  const loaded = await decode(source, signal);
  if (signal.aborted) {
    loaded.dispose();
    signal.throwIfAborted();
  }
  mesh = loaded;
  const { center, radius, elevation } = framing(mesh);
  spark = new SparkRenderer({ renderer, onDirty: invalidate });
  scene.add(spark, mesh);
  renderer.setClearColor(colors[color]);
  host.append(canvas);
  observer.observe(host);
  resize();
  camera.near = radius / 10000;
  camera.far = radius * 1000;
  camera.updateProjectionMatrix();
  controls.minDistance = radius * 0.001;
  controls.maxDistance = radius * 100;
  controls.zoomToCursor = true;
  controls.autoRotateSpeed = 1.3;
  controls.addEventListener("change", invalidate);

  function reset() {
    const half = MathUtils.degToRad(camera.fov / 2);
    const halfFov = Math.min(half, Math.atan(Math.tan(half) * camera.aspect));
    const distance = (radius * 1.05) / Math.sin(halfFov);
    controls.target.set(0, 0, 0);
    camera.position.set(0, Math.sin(elevation), Math.cos(elevation)).multiplyScalar(distance);
    controls.update();
    invalidate();
  }
  function inside() {
    // 壁の内側から狭い半径で見回せるようにする。
    controls.target.set(0, 0, 0);
    camera.position.set(0, 0, radius * 0.1);
    controls.update();
    invalidate();
  }
  function flip(invert: boolean) {
    // SPZ の標準は Three.js と同じ Y-up。上下が逆のデータだけ補正する。
    loaded.rotation.x = invert ? Math.PI : 0;
    loaded.position.copy(center).applyQuaternion(loaded.quaternion).negate();
    invalidate();
  }
  flip(false);
  reset();

  // 同じ点を2回タップしたときだけ回転中心を移す。ドラッグやピンチは除外する。
  let start: PointerEvent | undefined;
  let lastTap: PointerEvent | undefined;
  const distance = (a: PointerEvent, b: PointerEvent) =>
    Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  canvas.addEventListener(
    "pointerdown",
    (e) => {
      start = e.isPrimary && e.button === 0 ? e : undefined;
      if (!start) lastTap = undefined;
    },
    { signal },
  );
  canvas.addEventListener(
    "pointerup",
    (e) => {
      if (!start || e.pointerId !== start.pointerId || distance(start, e) > 8) return;
      start = undefined;
      if (!lastTap || e.timeStamp - lastTap.timeStamp > 360 || distance(e, lastTap) > 24) {
        lastTap = e;
        return;
      }
      lastTap = undefined;
      const rect = canvas.getBoundingClientRect();
      const point = new Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        1 - ((e.clientY - rect.top) / rect.height) * 2,
      );
      const ray = new Raycaster();
      ray.setFromCamera(point, camera);
      const hit = ray.intersectObject(loaded, false)[0];
      if (hit) {
        controls.target.copy(hit.point);
        controls.update();
      }
    },
    { signal },
  );
  return {
    reset,
    inside,
    flip,
    zoom: (inward: boolean) => (inward ? controls.dollyIn(0.77) : controls.dollyOut(0.77)),
    rotate(on: boolean) {
      controls.autoRotate = on;
      invalidate();
    },
    background() {
      color = (color + 1) % colors.length;
      renderer.setClearColor(colors[color]);
      invalidate();
    },
  };
}
