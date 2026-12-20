import {
  Box3,
  Group,
  InstancedMesh,
  Line,
  LoadingManager,
  Material,
  Mesh,
  Points,
  SkinnedMesh,
  Texture,
  Vector3,
  type Object3D,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { inspectGlb } from "./inspect";

export type Model = Awaited<ReturnType<typeof loadModel>>;

function resources(roots: Object3D[], textures: Set<Texture>) {
  const materials = new Set<Material>();
  const drawResources = new Set<{ dispose(): void }>();
  const bitmaps = new Set<ImageBitmap>();
  for (const root of roots) {
    root.traverse((object) => {
      if (!(object instanceof Mesh || object instanceof Points || object instanceof Line)) return;
      drawResources.add(object.geometry);
      if (object instanceof InstancedMesh) drawResources.add(object);
      if (object instanceof SkinnedMesh && object.skeleton) drawResources.add(object.skeleton);
      for (const material of [object.material].flat()) materials.add(material);
    });
  }
  for (const material of materials) {
    for (const value of Object.values(material)) {
      if (value instanceof Texture) textures.add(value);
    }
  }
  for (const texture of textures) {
    if (typeof ImageBitmap !== "undefined" && texture.image instanceof ImageBitmap)
      bitmaps.add(texture.image);
  }
  return {
    wireframe(enabled: boolean) {
      for (const material of materials) if ("wireframe" in material) material.wireframe = enabled;
    },
    dispose() {
      for (const item of drawResources) item.dispose();
      for (const material of materials) material.dispose();
      for (const texture of textures) texture.dispose();
      for (const bitmap of bitmaps) bitmap.close();
      drawResources.clear();
      materials.clear();
      textures.clear();
      bitmaps.clear();
    },
  };
}

export async function loadModel(data: ArrayBuffer, sample: boolean) {
  const { textures } = inspectGlb(new Uint8Array(data));
  const manager = new LoadingManager();
  let textureError = false;
  manager.onError = (url) => {
    textureError = true;
    if (url.startsWith("blob:")) URL.revokeObjectURL(url);
  };
  manager.setURLModifier((url) => {
    if (!/^(blob|data):/i.test(url)) throw new Error("外部ファイルの読み込みはできません。");
    return url;
  });

  // 形状の解析と画像の展開は並列。シーンが返る前に解析が失敗しても、展開済みの
  // ImageBitmap と、その後に完了する画像をそれぞれ解放する。
  const loaded = new Set<Texture>();
  let failed = false;
  const loader = new GLTFLoader(manager).register((parser) => ({
    name: "GeoCodeGLBTextures",
    async loadTexture(index) {
      const texture = await parser.loadTexture(index);
      if (!texture) {
        textureError = true;
      } else if (failed) {
        texture.dispose();
        if (typeof ImageBitmap !== "undefined" && texture.image instanceof ImageBitmap)
          texture.image.close();
      } else loaded.add(texture);
      return texture;
    },
  }));
  const gltf = await loader.parseAsync(data, "").catch(() => {
    failed = true;
    manager.abort();
    resources([], loaded).dispose();
    throw new Error("モデルを読み込めません。画像と形状を埋め込んだGLBかご確認ください。");
  });
  const owned = resources(gltf.scenes, loaded);
  try {
    // GLTFLoader は失敗した画像を省略してシーンを返す場合がある。
    if (textureError)
      throw new Error("GLBのテクスチャを展開できません。画像形式や空きメモリをご確認ください。");
    if (!gltf.scene) throw new Error("GLBにシーンがありません。");
    let triangles = 0;
    gltf.scene.traverse((object) => {
      if (!(object instanceof Mesh)) return;
      const g = object.geometry;
      triangles +=
        Math.floor((g.index ?? g.attributes.position).count / 3) *
        (object instanceof InstancedMesh ? object.count : 1);
      object.castShadow = object.receiveShadow = sample;
    });
    const box = new Box3().setFromObject(gltf.scene);
    const size = box.getSize(new Vector3());
    const extent = Math.max(size.x, size.y, size.z);
    if (!triangles || !(extent > 0 && Number.isFinite(extent)))
      throw new Error("表示できるメッシュがありません。");

    // 元の座標系を保ったまま、外側のグループでカメラとグリッドの縮尺をそろえる。
    const root = new Group();
    root.add(gltf.scene);
    root.scale.setScalar(6 / extent);
    root.position.copy(box.getCenter(new Vector3())).multiplyScalar(-6 / extent);
    const half = size.multiplyScalar(3 / extent);
    return { root, half, textures, triangles, sample, ...owned };
  } catch (error) {
    owned.dispose();
    throw error;
  }
}
