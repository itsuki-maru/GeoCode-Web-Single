import { afterEach, describe, expect, it, vi } from "vitest";
import { Marked } from "marked";
import { addPublishedLayerControl, type PublishedLayers } from "../src/live-map/published-layers";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

function setup() {
  const objects: any[] = [];
  const groups: any[] = [];
  const visible = new Set();
  const makeObject = () => {
    let tooltip: any = null;
    const obj = {
      bindTooltip: vi.fn((_content, _options) => { tooltip = { setLatLng: vi.fn(), getElement: () => null }; }),
      getTooltip: () => tooltip,
      unbindTooltip: vi.fn(() => { tooltip = null; }),
      openTooltip: vi.fn(),
      closeTooltip: vi.fn(),
      getLatLng: () => ({ lat: 35, lng: 139 }),
      getLatLngs: () => [{ lat: 35, lng: 139 }, { lat: 36, lng: 140 }],
      getBounds: () => ({ getCenter: () => ({ lat: 35, lng: 139 }) }),
      bindPopup: vi.fn(),
      on: vi.fn(),
      addTo: vi.fn((group: any) => {
        group.items.push(obj);
        return obj;
      }),
    };
    objects.push(obj);
    return obj;
  };
  const container = document.createElement("div");
  container.innerHTML = '<div class="leaflet-control-layers-overlays"></div>';
  const control = {
    addTo: vi.fn(() => control),
    getContainer: () => container,
    addOverlay: vi.fn((_group, name) => {
      const label = document.createElement("label");
      label.innerHTML = name;
      container.firstElementChild!.append(label);
    }),
  };
  const clusterItems = new Set();
  const cluster = {
    addTo: vi.fn(() => cluster),
    clearLayers: vi.fn(() => clusterItems.clear()),
    addLayers: vi.fn((items: any[]) => items.forEach(item => clusterItems.add(item))),
  };
  const leaflet = {
    markerClusterGroup: vi.fn(() => cluster),
    control: { layers: vi.fn(() => control) },
    layerGroup: () => {
      const group = {
        items: [],
        addTo: () => {
          visible.add(group);
          return group;
        },
      };
      groups.push(group);
      return group;
    },
    marker: vi.fn(makeObject),
    circle: vi.fn(makeObject),
    latLng: (lat: number, lng: number) => [lat, lng],
    geoJSON: vi.fn(() => ({ getLayers: () => [makeObject()] })),
    DomUtil: {
      create: (tag: string, className: string, parent: HTMLElement) => {
        const element = document.createElement(tag);
        element.className = className;
        parent.append(element);
        return element;
      },
    },
    DomEvent: {
      on: (el: HTMLElement, type: string, fn: EventListener) => el.addEventListener(type, fn),
      stop: vi.fn(),
      disableClickPropagation: vi.fn(),
    },
  };
  const marked = new Marked();
  const filterXSS = vi.fn((html: string) => html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/\s+on\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, ""));
  vi.stubGlobal("marked", marked);
  vi.stubGlobal("filterXSS", filterXSS);
  const map = {
    on: vi.fn(), off: vi.fn(),
    getZoom: vi.fn(() => 12),
    getBounds: () => ({ contains: () => true }),
    distance: () => 100,
    hasLayer: (layer: unknown) => visible.has(layer) || groups.some(g => visible.has(g) && g.items.includes(layer)),
  };
  return { leaflet, map, groups, visible, objects, control, container, marked, filterXSS, cluster, clusterItems };
}

function openPublishedPopup(layer: any) {
  const element = document.createElement("div");
  element.className = "leaflet-popup";
  element.innerHTML = layer.bindPopup.mock.calls[0][0];
  document.body.append(element);
  const popup = { getElement: () => element, update: vi.fn() };
  layer.on.mock.calls.find(([event]: [string]) => event === "popupopen")[1]({ popup });
  return {
    element,
    close: () => {
      layer.on.mock.calls.find(([event]: [string]) => event === "popupclose")[1]();
      element.remove();
    },
  };
}

describe("live published layers", () => {
  it("shows permanent shape labels and follows group visibility and zoom without changing popups", () => {
    vi.useFakeTimers();
    const runtime = setup();
    const data: PublishedLayers = {
      layers: [{ id: "a", layer_name: "shapes" }], markers: [],
      shapes: ["circle", "polygon", "rectangle", "polyline"].map((shape_type, i) => ({
        id: String(i), layer_id: "a", shape_type, name: i === 2 ? " " : "<b>name</b>",
        geojson: { geometry: { coordinates: [139, 35] }, properties: { radius: 100 } },
      })),
    };
    addPublishedLayerControl(runtime.leaflet, runtime.map, data, false);
    for (const index of [0, 1, 3]) {
      const obj = runtime.objects[index];
      expect(obj.bindTooltip).toHaveBeenCalledWith(expect.stringContaining("&lt;b&gt;name&lt;/b&gt;"),
        expect.objectContaining({ permanent: true, direction: "center" }));
      expect(obj.getTooltip()).not.toBeNull();
      expect(obj.bindPopup).toHaveBeenCalledOnce();
    }
    expect(runtime.objects[2].bindTooltip).not.toHaveBeenCalled();
    const changeGroup = runtime.map.on.mock.calls.find(([events]) => events === "layeradd layerremove")![1];
    runtime.visible.delete(runtime.groups[0]);
    changeGroup({ layer: runtime.groups[0] });
    vi.runAllTimers();
    expect(runtime.objects.every(obj => obj.getTooltip() === null)).toBe(true);
    runtime.visible.add(runtime.groups[0]);
    changeGroup({ layer: runtime.groups[0] });
    vi.runAllTimers();
    expect(runtime.objects[0].getTooltip()).not.toBeNull();
    runtime.map.getZoom.mockReturnValue(5);
    runtime.map.on.mock.calls.find(([events]) => events === "zoomend")![1]();
    vi.runAllTimers();
    expect(runtime.objects[0].getTooltip()).toBeNull();
    runtime.map.getZoom.mockReturnValue(12);
    runtime.map.on.mock.calls.find(([events]) => events === "moveend resize overlayadd overlayremove")![1]();
    vi.runAllTimers();
    expect(runtime.objects[0].getTooltip()).not.toBeNull();
  });
  it("does not install a control when no groups are published", () => {
    const { leaflet, map } = setup();
    expect(addPublishedLayerControl(leaflet, map, undefined, false)).toBeNull();
    expect(leaflet.control.layers).not.toHaveBeenCalled();
  });
  it.each([false, true])(
    "renders selected groups read-only, with shapes, sanitized content and escaped labels (mobile=%s)",
    async (mobile) => {
      const runtime = setup();
      const data: PublishedLayers = {
        layers: [
          { id: "a", layer_name: "<img onerror=alert(1)>" },
          { id: "b", layer_name: "second" },
        ],
        markers: [
          {
            id: "m",
            layer_id: "a",
            marker_name: "<script>name</script>",
            latitude: 35,
            longitude: 139,
            detail: 'memo\n\n<img src="/static/images/test.png" onerror="alert(1)">',
          },
          {
            id: "hidden",
            layer_id: "not-published",
            marker_name: "private",
            latitude: 35,
            longitude: 139,
            detail: "private",
          },
        ],
        shapes: [
          {
            id: "circle",
            layer_id: "b",
            shape_type: "circle",
            name: "circle",
            geojson: {
              type: "Feature",
              geometry: { type: "Point", coordinates: [139, 35] },
              properties: {
                radius: 120,
                style: { color: "#ff0000", weight: 5, fillOpacity: 0.4 },
                memo: "shape memo",
              },
            },
          },
          {
            id: "line",
            layer_id: "a",
            shape_type: "polyline",
            name: "line",
            geojson: {
              type: "Feature",
              geometry: {
                type: "LineString",
                coordinates: [
                  [139, 35],
                  [140, 36],
                ],
              },
              properties: { style: { color: "#123456", weight: 4 } },
            },
          },
        ],
      };
      const result = addPublishedLayerControl(runtime.leaflet, runtime.map, data, mobile)!;
      expect(runtime.visible.size).toBe(2);
      expect(runtime.groups.map((g) => g.items.length)).toEqual([1, 1]);
      expect(runtime.clusterItems).toEqual(new Set([runtime.objects[0]]));
      expect(runtime.leaflet.marker).toHaveBeenCalledOnce();
      expect(runtime.leaflet.marker.mock.calls[0]).toEqual([[35, 139], {}]);
      expect(runtime.leaflet.circle).toHaveBeenCalledWith(
        [35, 139],
        expect.objectContaining({ radius: 120, color: "#ff0000", weight: 5, fillOpacity: 0.4 }),
      );
      expect(runtime.objects[0].bindPopup.mock.calls[0][0]).toContain(
        "&lt;script&gt;name&lt;/script&gt;",
      );
      expect(runtime.objects[0].bindPopup.mock.calls[0][0]).not.toContain("<p>memo");
      expect(runtime.objects[0].bindPopup.mock.calls[0][0]).toContain('class="geocode-progressive-content"');
      expect(runtime.objects[0].bindPopup.mock.calls[0][0]).toContain('class="md-detail-contents"');
      expect(runtime.objects[0].bindPopup.mock.calls[0][0]).toContain("<h1>&lt;script&gt;name&lt;/script&gt;</h1>");
      expect(runtime.objects[0].bindPopup.mock.calls[0][1].className).toBe("live-published-popup");
      expect(runtime.filterXSS).not.toHaveBeenCalled();
      const popup = openPublishedPopup(runtime.objects[0]);
      try {
        await vi.waitFor(() => {
          expect(popup.element.querySelector(".geocode-content-body")?.textContent).toContain("memo");
          expect(popup.element.querySelector("img")?.getAttribute("src")).toBe("/static/images/test.png");
        });
        expect(popup.element.querySelector("img")?.hasAttribute("onerror")).toBe(false);
        expect(runtime.filterXSS).toHaveBeenCalled();
      } finally {
        popup.close();
      }
      expect(runtime.container.querySelector("img")).toBeNull();
      expect(runtime.container.textContent).toContain("<img onerror=alert(1)>");
      expect(runtime.objects.every((obj) => !obj.editing && !obj.dragging)).toBe(true);
      expect(Boolean(result.collapsible)).toBe(mobile);
    },
  );
});


it("updates a single cluster across groups without including shapes or live accounts", () => {
  const r = setup();
  const data: PublishedLayers = {
    layers: [{id: "a", layer_name: "A"}, {id: "b", layer_name: "B"}],
    markers: ["a", "b"].map((layer_id, i) => ({id: String(i), layer_id, marker_name: layer_id, latitude: 35, longitude: 139, detail: ""})),
    shapes: [],
  };
  addPublishedLayerControl(r.leaflet, r.map, data, false);
  expect(r.leaflet.markerClusterGroup).toHaveBeenCalledOnce();
  expect(r.clusterItems.size).toBe(2);
  const sync = r.map.on.mock.calls.find(call => call[0] === "layeradd layerremove")![1];
  const liveAccount = {};
  const previousCalls = r.cluster.clearLayers.mock.calls.length;
  sync({layer: liveAccount});
  expect(r.cluster.clearLayers).toHaveBeenCalledTimes(previousCalls);
  for (let i = 0; i < 3; i++) {
    r.visible.delete(r.groups[0]); sync({layer: r.groups[0]});
    expect(r.clusterItems).toEqual(new Set([r.objects[1]]));
    r.visible.delete(r.groups[1]); sync({layer: r.groups[1]});
    expect(r.clusterItems.size).toBe(0);
    r.visible.add(r.groups[0]); sync({layer: r.groups[0]});
    r.visible.add(r.groups[1]); sync({layer: r.groups[1]});
    expect(r.clusterItems).toEqual(new Set(r.objects));
  }
});


it.each(["glb", "spz"])("公開ライブ地図のマーカーと図形メモは %s を別タブ用のリンクで表示する", async (format) => {
  const r = setup();
  const path = `/images/${format}/0193e3d2-f100-7203-b850-aa219080a1c2.${format}`;
  const detail = `[3D空間を開く](${path})`;
  addPublishedLayerControl(r.leaflet, r.map, {
    layers: [{ id: "a", layer_name: "A" }],
    markers: [{ id: "m", layer_id: "a", marker_name: "入口", latitude: 35, longitude: 139, detail }],
    shapes: [{
      id: "c", layer_id: "a", shape_type: "circle", name: "建物",
      geojson: { geometry: { coordinates: [139, 35] }, properties: { radius: 100, memo: detail } },
    }],
  }, false);
  expect(r.objects).toHaveLength(2);
  for (const object of r.objects) {
    const popup = openPublishedPopup(object);
    try {
      const link = await vi.waitFor(() => {
        const anchor = popup.element.querySelector("a");
        expect(anchor?.getAttribute("href")).toBe(path);
        return anchor!;
      });
      expect(link.target).toBe("_blank");
      expect(link.rel).toBe("noopener noreferrer");
      expect(document.querySelector("dialog, iframe")).toBeNull();
    } finally {
      popup.close();
    }
  }
});

it("does not open an image preview when a published popup image is clicked", async () => {
  const r = setup();
  const open = vi.spyOn(window, "open").mockImplementation(() => null);
  addPublishedLayerControl(r.leaflet, r.map, {
    layers: [{ id: "a", layer_name: "A" }],
    markers: [{ id: "m", layer_id: "a", marker_name: "画像", latitude: 35, longitude: 139, detail: "![画像](/static/images/test.png)" }],
    shapes: [],
  }, false);
  expect(r.objects[0].bindPopup.mock.calls[0][0]).not.toContain("<img");
  const popup = openPublishedPopup(r.objects[0]);
  try {
    await vi.waitFor(() => expect(popup.element.querySelector("img")).not.toBeNull());
    const image = popup.element.querySelector("img")!;
    expect(image.className).toBe("marker-preview-image");
    expect(image.getAttribute("data-preview-src")).toBe("/images/html/test.png");
    image.click();
    expect(open).not.toHaveBeenCalled();
  } finally {
    popup.close();
    open.mockRestore();
  }
});
