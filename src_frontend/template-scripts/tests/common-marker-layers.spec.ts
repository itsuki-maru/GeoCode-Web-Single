import { describe, expect, it, vi } from "vitest";
// @ts-expect-error Leafletのブラウザー実装には型定義が同梱されていない。
import L from "leaflet";
import * as contentActions from "../src/map/common/content-actions";
import { modelMarkdown } from "../src/media/model";

import {
  createReadOnlyMarkerLayerControl,
  hydrateReadOnlyMarkers,
} from "../src/map/common/marker-layers";

function createMarker(element: HTMLElement | null = document.createElement("div")) {
  const popupHandlers: Array<() => void> = [];
  const marker = {
    bindPopup: vi.fn(() => marker),
    bindTooltip: vi.fn(() => marker),
    getElement: vi.fn(() => element),
    on: vi.fn((eventName: string, handler: () => void) => {
      if (eventName === "popupopen") popupHandlers.push(handler);
      return marker;
    }),
    popupHandlers,
  };
  return marker;
}

describe("read-only marker layers", () => {
  it.each([true, false])(
    "閲覧地図ではプレビュー対応時だけマーカーのクリックを渡す (preview=%s)",
    (enabled) => {
      const openMarkerModel = vi.spyOn(contentActions, "openMarkerModel");
      const previewModel = vi.fn();
      const group = L.featureGroup();
      const filename = "019370ab-5054-7e40-9ba2-3c76cd38acca.spz";
      const detail = modelMarkdown(filename, "入口");
      const markerRecords = {
        a: { id: "a", marker_name: "入口", layer_id: "1", latitude: 35, longitude: 139, detail },
      };
      hydrateReadOnlyMarkers({
        previewModel: enabled ? previewModel : undefined,
        clusterGroups: {},
        createMarkerGroupForLayer: () => group,
        escapeHtml: String,
        layerNames: {},
        layerRecords: {},
        layerVisibilityGroups: {},
        leaflet: L,
        map: {},
        markerOptionsForLayer: () => ({}),
        markerRecords,
        markers: {},
        renderPopup: () => "ポップアップ",
        parseMarkdown: String,
        renderIframe: String,
        sanitizeHtml: String,
        setupDetailsLazyImages: vi.fn(),
        shapeRecords: [],
      });
      const marker = group.getLayers()[0];
      marker.fire("popupopen");
      expect(openMarkerModel).not.toHaveBeenCalled();
      const click = { originalEvent: { type: "click", isTrusted: true } };
      marker.fire("click", click);
      if (enabled) expect(previewModel).toHaveBeenCalledExactlyOnceWith(filename);
      else expect(openMarkerModel).not.toHaveBeenCalled();
      previewModel.mockClear();
      const glb = filename.replace(".spz", ".glb");
      markerRecords.a = { ...markerRecords.a, detail: modelMarkdown(glb, "更新後") };
      marker.fire("popupopen");
      expect(previewModel).not.toHaveBeenCalled();
      marker.fire("click", click);
      if (enabled) expect(previewModel).toHaveBeenCalledExactlyOnceWith(glb);
      else expect(openMarkerModel).not.toHaveBeenCalled();
      previewModel.mockClear();
      markerRecords.a.detail += "\n" + detail;
      marker.fire("click", click);
      expect(previewModel).not.toHaveBeenCalled();
      openMarkerModel.mockRestore();
      expect(marker.getPopup().getContent()).toBe("ポップアップ");
    },
  );

  it("hydrates marker content, groups, layer names, and initial visibility", () => {
    const marker = createMarker();
    const markerGroup = { addLayer: vi.fn(), addTo: vi.fn() };
    const visibilityGroup = { addLayer: vi.fn(), addTo: vi.fn() };
    const createMarkerGroupForLayer = vi.fn(() => markerGroup);
    const enableMarkerIconFallback = vi.fn();
    const setupDetailsLazyImages = vi.fn();
    const layerNames: Record<string, string> = {};
    const markers: Record<string, ReturnType<typeof createMarker>> = {};
    const layerRecords = {
      "layer-1": { id: "layer-1", layer_name: "Stations" },
    };
    const map = {};

    hydrateReadOnlyMarkers({
      clusterGroups: { "layer-1": markerGroup },
      createMarkerGroupForLayer,
      enableMarkerIconFallback,
      escapeHtml: (value) => `escaped:${String(value)}`,
      initialLayersVisible: true,
      layerNames,
      layerRecords,
      layerVisibilityGroups: { "layer-1": visibilityGroup },
      leaflet: {
        control: { layers: vi.fn() },
        marker: vi.fn(() => marker),
      },
      map,
      markerOptionsForLayer: () => ({ title: "marker" }),
      markerRecords: {
        first: {
          detail: "Details",
          id: "marker-1",
          latitude: 35,
          layer_id: "layer-1",
          longitude: 139,
          marker_name: "Tokyo",
        },
      },
      markers,
      parseMarkdown: (markdown) => `parsed:${markdown}`,
      renderIframe: (html) => `iframe:${html}`,
      sanitizeHtml: (html) => `safe:${html}`,
      setupDetailsLazyImages,
      shapeRecords: [{ layer_id: "layer-2" }],
    });

    expect(layerNames).toEqual({ "layer-1": "Stations" });
    expect(createMarkerGroupForLayer.mock.calls).toEqual([["layer-1"], ["layer-2"]]);
    expect(markerGroup.addLayer).toHaveBeenCalledWith(marker);
    expect(enableMarkerIconFallback).toHaveBeenCalledWith(marker, "layer-1", layerRecords);
    expect(marker.bindTooltip).toHaveBeenCalledWith(
      '<div class="custom-tooltip">escaped:Tokyo</div>',
      { permanent: false },
    );
    expect(marker.bindPopup).toHaveBeenLastCalledWith(
      '<div class="md-detail-contents">iframe:safe:parsed:# Tokyo\n\nDetails</div>',
    );
    expect(marker.getElement()?.id).toBe("marker-marker-1");
    expect(markers["marker-marker-1"]).toBe(marker);
    expect(visibilityGroup.addTo).toHaveBeenCalledWith(map);

    marker.popupHandlers[0]?.();
    expect(setupDetailsLazyImages).toHaveBeenCalledWith(document);
  });

  it("creates the layer selector and skips unnamed layers when requested", () => {
    const group1 = { addLayer: vi.fn(), addTo: vi.fn() };
    const group2 = { addLayer: vi.fn(), addTo: vi.fn() };
    const layersControl = { addOverlay: vi.fn(), addTo: vi.fn() };
    const layeredMarkerDisplay = {
      findLayerIdByVisibilityGroup: vi.fn(() => null),
      isLayerVisible: vi.fn(() => false),
      rebuildVisibleMarkers: vi.fn(),
    };
    const createLayeredMarkerDisplayManager = vi.fn(() => layeredMarkerDisplay);
    const map = {};

    const result = createReadOnlyMarkerLayerControl({
      clusterGroups: { "layer-1": group1, "layer-2": group2 },
      createLayeredMarkerDisplayManager,
      escapeHtml: (value) => String(value ?? ""),
      layerNames: { "layer-1": "Stations" },
      layerVisibilityGroups: { "layer-1": group1, "layer-2": group2 },
      leaflet: {
        control: { layers: () => layersControl },
        marker: vi.fn(),
      },
      map,
      markerRecords: {},
      markers: {},
      skipUnnamedLayers: true,
      visibleMarkerGroup: group1,
    });

    expect(layersControl.addOverlay).toHaveBeenCalledOnce();
    expect(layersControl.addOverlay).toHaveBeenCalledWith(group1, "Stations");
    expect(layersControl.addTo).toHaveBeenCalledWith(map);
    expect(layeredMarkerDisplay.rebuildVisibleMarkers).toHaveBeenCalledOnce();
    expect(result).toEqual({
      layeredMarkerDisplay,
      layerControlOverlayLayers: [group1],
      layersControl,
    });
  });
});
