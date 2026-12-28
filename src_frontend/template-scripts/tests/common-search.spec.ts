import { afterEach, describe, expect, it, vi } from "vitest";
import { resetMapSearchStatus } from "../src/map/common/search-status";

afterEach(() => vi.unstubAllGlobals());

import {
  createLayeredMarkerDisplayManager,
  createLayeredShapeDisplayManager,
  createMapSearchRuntime,
  filterMeasurementMarkersForBounds,
  getShapeRecords,
  matchesMarkerSearch,
  matchesShapeSearch,
  normalizeMarkerSearchText,
} from "../src/map/common/search";

describe("map common search", () => {
  it("normalizes and matches marker fields", () => {
    const marker = {
      detail: "East exit",
      id: "1",
      latitude: 35.6812,
      longitude: 139.7671,
      marker_name: "Tokyo Station",
    };

    expect(normalizeMarkerSearchText("  TOKYO ")).toBe("tokyo");
    expect(matchesMarkerSearch(marker, "east")).toBe(true);
    expect(matchesMarkerSearch(marker, "35.6812")).toBe(true);
    expect(matchesMarkerSearch(marker, "west")).toBe(false);
    expect(matchesMarkerSearch(marker, "   ")).toBe(true);
  });

  it("matches shape names and memo text", () => {
    const shape = {
      geojson: { properties: { memo: "避難経路" } },
      id: "shape-1",
      name: "Route A",
    };

    expect(matchesShapeSearch(shape, "route a")).toBe(true);
    expect(matchesShapeSearch(shape, "避難")).toBe(true);
    expect(matchesShapeSearch(shape, "通行止め")).toBe(false);
  });

  it("normalizes array and keyed shape records", () => {
    const shape = { id: "shape-1", name: "Route A" };
    expect(getShapeRecords([shape])).toEqual([shape]);
    expect(getShapeRecords({ first: shape })).toEqual([shape]);
    expect(getShapeRecords(null)).toEqual([]);
  });

  it("keeps only measurement markers inside the current bounds", () => {
    const inside = { getLatLng: () => ({ id: "inside" }) };
    const outside = { getLatLng: () => ({ id: "outside" }) };
    const withoutPosition = {};
    const contains = vi.fn((latLng: unknown) => (latLng as { id?: string }).id === "inside");

    expect(
      filterMeasurementMarkersForBounds([inside, outside, withoutPosition], { contains }),
    ).toEqual([inside, withoutPosition]);
    expect(filterMeasurementMarkersForBounds("invalid", { contains })).toEqual([]);
  });

  it("rebuilds visible markers from layer visibility and search text", () => {
    document.body.innerHTML = '<input id="marker-search-input" value="Tokyo">';
    const layerOneVisibility = {};
    const visibleLayers = new Set<object>([layerOneVisibility]);
    const addedMarkers: object[] = [];
    const markerOne = {};
    const markerTwo = {};
    const closePopup = vi.fn();
    const manager = createLayeredMarkerDisplayManager({
      map: {
        closePopup,
        hasLayer: (layer) => visibleLayers.has(layer),
      },
      markerRecords: {
        first: {
          id: "1",
          layer_id: "layer-1",
          marker_name: "Tokyo",
        },
        second: {
          id: "2",
          layer_id: "layer-2",
          marker_name: "Osaka",
        },
      },
      markers: { "marker-1": markerOne, "marker-2": markerTwo },
      visibleMarkerGroup: {
        addLayer: (marker) => void addedMarkers.push(marker),
        clearLayers: () => void addedMarkers.splice(0),
      },
      layerVisibilityGroups: {
        "layer-1": layerOneVisibility,
        "layer-2": {},
      },
    });

    manager.setSearchQuery("tokyo");
    expect(addedMarkers).toEqual([markerOne]);
    expect(manager.findLayerIdByVisibilityGroup(layerOneVisibility)).toBe("layer-1");
    expect(closePopup).toHaveBeenCalledOnce();

    manager.clearSearch();
    expect((document.getElementById("marker-search-input") as HTMLInputElement).value).toBe("");
  });

  it("rebuilds matching shapes together with measurement markers", () => {
    const shapeLayer = { measurementMarkers: [{ id: "measurement" }] };
    const addedLayers: object[] = [];
    const onRebuild = vi.fn();
    const manager = createLayeredShapeDisplayManager({
      map: { closePopup: vi.fn(), hasLayer: () => true },
      shapeRecords: [
        {
          geojson: { properties: { memo: "Safe route" } },
          id: "1",
          layer_id: "layer-1",
          name: "Route A",
        },
      ],
      shapeLayers: { "shape-1": shapeLayer },
      shapeGroups: {
        "layer-1": {
          addLayer: (layer) => void addedLayers.push(layer),
          clearLayers: () => void addedLayers.splice(0),
        },
      },
      isLayerVisible: () => true,
      onRebuild,
    });

    manager.setSearchQuery("safe");
    expect(addedLayers).toEqual([shapeLayer, shapeLayer.measurementMarkers[0]]);
    expect(onRebuild).toHaveBeenCalledOnce();

    manager.setSearchQuery("missing");
    expect(addedLayers).toEqual([]);
  });

  it("handles marker search input after IME composition", () => {
    document.body.innerHTML = "";
    const onSearch = vi.fn();
    const onClear = vi.fn();
    const runtime = createMapSearchRuntime({
      getLeaflet: createLeafletMock,
      getMap: () => ({
        hasLayer: () => true,
        setView: vi.fn(),
      }),
      getMeasurementSegmentMerged: () => false,
      getMeasurementVisible: () => false,
      isValidCoordinate: () => true,
      refreshAllShapeMeasurementMarkers: vi.fn(),
      setMeasurementSegmentMerged: vi.fn(),
    });
    const control = runtime.createMarkerSearchControl({
      onSearch,
      onClear,
    }) as { onAdd(): HTMLElement };
    const container = control.onAdd();
    document.body.append(container);
    const input = container.querySelector<HTMLInputElement>("#marker-search-input")!;

    input.dispatchEvent(new Event("compositionstart"));
    input.value = "Tokyo";
    input.dispatchEvent(new Event("input"));
    expect(onSearch).not.toHaveBeenCalled();

    input.dispatchEvent(new Event("compositionend"));
    expect(onSearch).toHaveBeenCalledWith("Tokyo");

    input.value = "";
    input.dispatchEvent(new Event("input"));
    expect(onClear).toHaveBeenCalledWith({ clearInput: false });
  });

  it("filters the mobile flat marker group and restores its base markers", () => {
    const markerOne = {};
    const markerTwo = {};
    const added: object[] = [];
    const markerGroup = {
      addLayer: (layer: object) => void added.push(layer),
      clearLayers: () => void added.splice(0),
    };
    const runtime = createMapSearchRuntime({
      getLeaflet: createLeafletMock,
      getMap: () => ({ closePopup: vi.fn(), hasLayer: () => true, setView: vi.fn() }),
      getMeasurementSegmentMerged: () => false,
      getMeasurementVisible: () => false,
      isValidCoordinate: () => true,
      refreshAllShapeMeasurementMarkers: vi.fn(),
      setMeasurementSegmentMerged: vi.fn(),
    });

    runtime.filterFlatMarkersByQuery({
      markerRecords: {
        one: { id: 1, marker_name: "Tokyo" },
        two: { id: 2, marker_name: "Osaka" },
      },
      markers: { "marker-1": markerOne, "marker-2": markerTwo },
      markerGroup,
      query: "tokyo",
      baseMarkerIds: [1, 2],
    });
    expect(added).toEqual([markerOne]);

    runtime.restoreFlatMarkers({
      markers: { "marker-1": markerOne, "marker-2": markerTwo },
      markerGroup,
      baseMarkerIds: [2],
    });
    expect(added).toEqual([markerTwo]);
  });

  it("emits mobile flat searches after IME composition", () => {
    document.body.innerHTML = "";
    const onSearch = vi.fn();
    const runtime = createMapSearchRuntime({
      getLeaflet: createLeafletMock,
      getMap: () => ({ hasLayer: () => true, setView: vi.fn() }),
      getMeasurementSegmentMerged: () => false,
      getMeasurementVisible: () => false,
      isValidCoordinate: () => true,
      refreshAllShapeMeasurementMarkers: vi.fn(),
      setMeasurementSegmentMerged: vi.fn(),
    });
    const control = runtime.createFlatMarkerSearchControl({ onSearch }) as {
      onAdd(): HTMLElement;
    };
    const input = control.onAdd().querySelector<HTMLInputElement>("#marker-search-input")!;
    input.dispatchEvent(new Event("compositionstart"));
    input.value = "Tokyo";
    input.dispatchEvent(new Event("input"));
    expect(onSearch).not.toHaveBeenCalled();
    input.dispatchEvent(new Event("compositionend"));
    expect(onSearch).toHaveBeenCalledWith("Tokyo");
  });

  it("updates and toggles the measurement control state", () => {
    document.body.innerHTML =
      '<button id="measurement-toggle-btn"></button><button id="measurement-merge-toggle-btn"></button>';
    let isMerged = false;
    let isVisible = false;
    const refresh = vi.fn();
    const runtime = createMapSearchRuntime({
      getLeaflet: createLeafletMock,
      getMap: () => ({
        hasLayer: () => true,
        setView: vi.fn(),
      }),
      getMeasurementSegmentMerged: () => isMerged,
      getMeasurementVisible: () => isVisible,
      isValidCoordinate: () => true,
      refreshAllShapeMeasurementMarkers: refresh,
      setMeasurementSegmentMerged: (value) => {
        isMerged = value;
      },
    });

    const measurementButton = document.getElementById("measurement-toggle-btn")!;
    runtime.updateMeasurementControlState();
    expect(measurementButton.classList.contains("is-active")).toBe(false);
    expect(measurementButton.getAttribute("aria-pressed")).toBe("false");
    isVisible = true;
    runtime.updateMeasurementControlState();
    expect(measurementButton.classList.contains("is-active")).toBe(true);
    expect(measurementButton.getAttribute("aria-pressed")).toBe("true");
    runtime.toggleMeasurementSegmentMerge();
    const button = document.getElementById("measurement-merge-toggle-btn")!;
    expect(isMerged).toBe(true);
    expect(refresh).toHaveBeenCalledOnce();
    expect(button.classList.contains("is-active")).toBe(true);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    isVisible = false;
    runtime.updateMeasurementControlState();
    expect(measurementButton.classList.contains("is-active")).toBe(false);
    expect(measurementButton.getAttribute("aria-pressed")).toBe("false");
  });

  it("moves the map when a valid coordinate is searched", () => {
    document.body.innerHTML = "";
    const setView = vi.fn();
    const leaflet = createLeafletMock();
    const runtime = createMapSearchRuntime({
      getLeaflet: () => leaflet,
      getMap: () => ({ hasLayer: () => true, setView }),
      getMeasurementSegmentMerged: () => false,
      getMeasurementVisible: () => false,
      isValidCoordinate: () => true,
      refreshAllShapeMeasurementMarkers: vi.fn(),
      setMeasurementSegmentMerged: vi.fn(),
    });
    const control = runtime.createCodeSearchControl() as {
      onAdd(): HTMLElement;
    };
    const container = control.onAdd();
    document.body.append(container);
    const input = container.querySelector<HTMLInputElement>("#code-input")!;
    input.value = "35.6812, 139.7671";

    container.querySelector<HTMLButtonElement>("#code-search-btn")!.click();

    expect(setView).toHaveBeenCalledWith(expect.anything(), 14);
    expect(leaflet.marker).toHaveBeenCalledOnce();
    expect(leaflet.marker.mock.results[0].value.openPopup).toHaveBeenCalledOnce();
  });

  function searchFixture() {
    document.body.innerHTML = '<div id="mode-description">閲覧モード</div>';
    const setView = vi.fn();
    const leaflet = createLeafletMock();
    const runtime = createMapSearchRuntime({
      getLeaflet: () => leaflet,
      getMap: () => ({ hasLayer: () => true, setView }),
      getMeasurementSegmentMerged: () => false,
      getMeasurementVisible: () => false,
      isValidCoordinate: (lat, lon) => Math.abs(Number(lat)) <= 90 && Math.abs(Number(lon)) <= 180,
      refreshAllShapeMeasurementMarkers: vi.fn(),
      setMeasurementSegmentMerged: vi.fn(),
    });
    const container = (runtime.createCodeSearchControl() as { onAdd(): HTMLElement }).onAdd();
    document.body.append(container);
    const input = container.querySelector<HTMLInputElement>("input")!;
    const search = (value: string) => {
      input.value = value;
      container.querySelector("button")!.click();
    };
    const list = container.querySelector<HTMLDivElement>("#address-search-results")!;
    const choose = (index: number) => {
      const dropdown = list.closest("details")!;
      if (!dropdown.open) dropdown.querySelector("summary")!.click();
      list.querySelectorAll("button")[index].click();
    };
    return {
      setView,
      leaflet,
      list,
      choose,
      input,
      search,
      status: document.getElementById("mode-description")!,
    };
  }

  it("waits for address selection, then moves and creates a marker without opening its popup", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        results: [{ address: "東京都千代田区", latitude: 35, longitude: 139 }],
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const { search, setView, status, list, choose, leaflet } = searchFixture();
    search("東京都千代田区");
    await vi.waitFor(() => expect(list.hidden).toBe(false));
    expect(list.closest("details")!.open).toBe(false);
    expect(list.querySelector("select")).toBeNull();
    expect(list.children).toHaveLength(1);
    expect(list.children[0].textContent).toBe("東京都千代田区");
    expect(setView).not.toHaveBeenCalled();
    expect(leaflet.marker).not.toHaveBeenCalled();
    choose(0);
    expect(setView).toHaveBeenCalledWith(
      expect.objectContaining({ latitude: "35", longitude: "139" }),
      14,
    );
    expect(leaflet.marker).toHaveBeenCalledWith(["35", "139"], { icon: expect.anything() });
    expect(leaflet.marker.mock.results[0].value.openPopup).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls[0][0]).toBe("/geocode");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ address: "東京都千代田区" });
    expect(status.textContent).toBe("閲覧モード");
    expect(status.style.color).toBe("");
  });

  it("preserves candidate order, allows reselection, and clears candidates when editing or searching again", async () => {
    const results = [
      { address: "東京都府中市", latitude: 35, longitude: 139 },
      { address: "広島県府中市", latitude: 34, longitude: 133 },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ results }) }),
    );
    const { search, list, choose, setView, input, leaflet } = searchFixture();
    search("府中市");
    await vi.waitFor(() => expect(list.children.length).toBe(2));
    expect(Array.from(list.children).map((option) => option.textContent)).toEqual(
      results.map((result) => result.address),
    );
    choose(1);
    expect(setView).toHaveBeenLastCalledWith(
      expect.objectContaining({ latitude: "34", longitude: "133" }),
      14,
    );
    choose(0);
    expect(setView).toHaveBeenLastCalledWith(
      expect.objectContaining({ latitude: "35", longitude: "139" }),
      14,
    );
    expect(leaflet.marker).toHaveBeenCalledTimes(2);
    const firstMarker = leaflet.marker.mock.results[0].value;
    const currentMarker = leaflet.marker.mock.results[1].value;
    expect(firstMarker.remove).toHaveBeenCalledOnce();
    expect(firstMarker.openPopup).not.toHaveBeenCalled();
    expect(currentMarker.openPopup).not.toHaveBeenCalled();
    input.value = "東京都";
    input.dispatchEvent(new Event("input"));
    expect(list.hidden).toBe(true);
    expect(list.children.length).toBe(0);
    search("東京都");
    await vi.waitFor(() => expect(list.hidden).toBe(false));
    search("35,139");
    expect(list.hidden).toBe(true);
    expect(leaflet.marker).toHaveBeenCalledTimes(3);
    expect(currentMarker.remove).not.toHaveBeenCalled();
    expect(leaflet.marker.mock.results[2].value.openPopup).toHaveBeenCalledOnce();
  });

  it("keeps the selected address marker when a later search has no results", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ results: [{ address: "東京都", latitude: 35, longitude: 139 }] }),
        })
        .mockResolvedValueOnce({ ok: true, json: async () => ({ results: [] }) }),
    );
    const { search, list, choose, leaflet, setView, status } = searchFixture();
    search("東京都");
    await vi.waitFor(() => expect(list.hidden).toBe(false));
    choose(0);
    search("該当なし");
    await vi.waitFor(() => expect(status.textContent).toBe("検索結果に一致する座標はありません。"));
    expect(leaflet.marker).toHaveBeenCalledOnce();
    expect(leaflet.marker.mock.results[0].value.remove).not.toHaveBeenCalled();
    expect(setView).toHaveBeenCalledOnce();
  });

  it("ignores a pending response after the input has been edited", async () => {
    let resolve!: (value: unknown) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise((done) => {
            resolve = done;
          }),
      ),
    );
    const { input, search, list, setView } = searchFixture();
    search("東京都");
    input.value = "広島県";
    input.dispatchEvent(new Event("input"));
    resolve({
      ok: true,
      json: async () => ({ results: [{ address: "東京都", latitude: 35, longitude: 139 }] }),
    });
    await new Promise((done) => setTimeout(done, 0));
    expect(list.hidden).toBe(true);
    expect(list.children.length).toBe(0);
    expect(setView).not.toHaveBeenCalled();
  });

  it("bounds the expanded list to the available viewport and closes after selection or Escape", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ results: [{ address: "東京都", latitude: 35, longitude: 139 }] }),
      }),
    );
    const { search, list, choose } = searchFixture();
    search("東京都");
    await vi.waitFor(() => expect(list.hidden).toBe(false));
    const dropdown = list.closest("details")!;
    const summary = dropdown.querySelector("summary")!;
    vi.spyOn(summary, "getBoundingClientRect").mockReturnValue({
      top: window.innerHeight - 80,
      bottom: window.innerHeight - 50,
    } as DOMRect);
    dropdown.open = true;
    dropdown.dispatchEvent(new Event("toggle"));
    expect(dropdown.classList.contains("opens-above")).toBe(true);
    expect(Number.parseFloat(list.style.maxHeight)).toBeLessThanOrEqual(180);
    choose(0);
    expect(dropdown.open).toBe(false);
    expect(summary.textContent).toBe("東京都");
    dropdown.open = true;
    dropdown.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(dropdown.open).toBe(false);
  });

  it("opens candidates with one click and supports keyboard navigation and outside dismissal", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          results: [
            { address: "<b>東京都</b>", latitude: 35, longitude: 139 },
            { address: "広島県", latitude: 34, longitude: 133 },
          ],
        }),
      }),
    );
    const { search, list, setView } = searchFixture();
    search("住所");
    await vi.waitFor(() => expect(list.hidden).toBe(false));
    const dropdown = list.closest("details")!;
    const summary = dropdown.querySelector("summary")!;
    const buttons = list.querySelectorAll("button");
    summary.click();
    expect(dropdown.open).toBe(true);
    expect(list.querySelector("select")).toBeNull();
    expect(list.querySelector("b")).toBeNull();
    expect(buttons[0].textContent).toBe("<b>東京都</b>");
    expect(setView).not.toHaveBeenCalled();
    const key = (element: HTMLElement, value: string) =>
      element.dispatchEvent(
        new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true }),
      );
    summary.focus();
    key(summary, "ArrowDown");
    expect(document.activeElement).toBe(buttons[0]);
    key(buttons[0], "End");
    expect(document.activeElement).toBe(buttons[1]);
    key(buttons[1], "ArrowUp");
    expect(document.activeElement).toBe(buttons[0]);
    key(buttons[0], "ArrowDown");
    buttons[1].click();
    expect(dropdown.open).toBe(false);
    expect(document.activeElement).toBe(summary);
    expect(buttons[1].getAttribute("aria-pressed")).toBe("true");
    expect(buttons[0].getAttribute("aria-pressed")).toBe("false");
    key(summary, "ArrowUp");
    expect(dropdown.open).toBe(true);
    expect(document.activeElement).toBe(buttons[1]);
    key(buttons[1], "Escape");
    expect(dropdown.open).toBe(false);
    expect(document.activeElement).toBe(summary);
    summary.click();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(dropdown.open).toBe(false);
    summary.click();
    buttons[0].focus();
    document.querySelector<HTMLInputElement>("#code-input")!.focus();
    expect(dropdown.open).toBe(false);
  });

  it.each(["null", "body", "input", "outside-focusin"])(
    "allows a candidate click after %s and does not select during scroll",
    async (blurTarget) => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            results: [{ address: "東京都新宿区", latitude: 35.69, longitude: 139.7 }],
          }),
        }),
      );
      const { search, list, setView, input } = searchFixture();
      search("東京都新宿区");
      await vi.waitFor(() => expect(list.hidden).toBe(false));
      const dropdown = list.closest("details")!;
      const summary = dropdown.querySelector("summary")!;
      const candidate = list.querySelector("button")!;
      summary.click();
      summary.focus();
      const touchDown = () => {
        const event = new Event("pointerdown", { bubbles: true });
        Object.defineProperty(event, "pointerType", { value: "touch" });
        candidate.dispatchEvent(event);
      };
      touchDown();
      summary.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null }));
      candidate.dispatchEvent(new Event("pointermove", { bubbles: true }));
      candidate.dispatchEvent(new Event("pointercancel", { bubbles: true }));
      expect(dropdown.open).toBe(true);
      expect(setView).not.toHaveBeenCalled();
      touchDown();
      candidate.dispatchEvent(new Event("pointerup", { bubbles: true }));
      candidate.dispatchEvent(new Event("touchend", { bubbles: true }));
      summary.dispatchEvent(
        new FocusEvent("focusout", {
          bubbles: true,
          relatedTarget:
            blurTarget === "null" ? null : blurTarget === "body" ? document.body : input,
        }),
      );
      if (blurTarget === "outside-focusin") {
        input.dispatchEvent(new FocusEvent("focusin", { bubbles: true, relatedTarget: summary }));
      }
      // iOS では、touchend からクリックイベントを生成するまでの間に、フォーカスが外へ移る場合がある。
      expect(dropdown.open).toBe(true);
      expect(setView).not.toHaveBeenCalled();
      candidate.click();
      expect(setView).toHaveBeenCalledOnce();
      expect(dropdown.open).toBe(false);
      expect(summary.textContent).toBe("東京都新宿区");
      expect(document.activeElement).toBe(summary);
      summary.click();
      touchDown();
      document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      expect(dropdown.open).toBe(false);
      summary.click();
      touchDown();
      summary.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
      summary.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null }));
      input.focus();
      expect(dropdown.open).toBe(false);
    },
  );

  it("shows no match in red, separately from a service error, and resets on mode change", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ results: [] }) })
      .mockResolvedValueOnce({ ok: false });
    vi.stubGlobal("fetch", fetchMock);
    const { search, status, setView } = searchFixture();
    search("該当なし");
    await vi.waitFor(() => expect(status.textContent).toBe("検索結果に一致する座標はありません。"));
    expect(status.style.color).toBe("red");
    resetMapSearchStatus();
    expect(status.textContent).toBe("閲覧モード");
    expect(status.style.color).toBe("");
    search("通信失敗");
    await vi.waitFor(() => expect(status.textContent).toContain("住所検索に失敗"));
    expect(setView).not.toHaveBeenCalled();
  });

  it("ignores stale address results after a coordinate search", async () => {
    let resolve!: (value: unknown) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise((done) => {
            resolve = done;
          }),
      ),
    );
    const { search, setView } = searchFixture();
    search("東京都");
    search("35,139");
    resolve({
      ok: true,
      json: async () => ({ results: [{ address: "東京都", latitude: 36, longitude: 140 }] }),
    });
    await new Promise((done) => setTimeout(done, 0));
    expect(setView).toHaveBeenCalledOnce();
  });

  it("creates an accessible error area on read-only pages without a mode description", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ results: [] }) }),
    );
    const { search, status } = searchFixture();
    status.remove();
    search("該当なし");
    await vi.waitFor(() =>
      expect(document.getElementById("mode-description")?.textContent).toBe(
        "検索結果に一致する座標はありません。",
      ),
    );
    expect(document.getElementById("mode-description")?.style.color).toBe("red");
    expect(document.getElementById("mode-description")?.getAttribute("role")).toBe("status");
  });

  it("オフラインでは緯度経度の検索を維持し、住所の送信を止める", () => {
    document.body.dataset.offline = "true";
    try {
      const fetcher = vi.fn();
      vi.stubGlobal("fetch", fetcher);
      const { search, setView, input, status } = searchFixture();
      expect(input.placeholder).toBe("緯度,経度");
      search("東京都");
      expect(status.textContent).toContain("住所検索は利用できません");
      search("35,139");
      expect(fetcher).not.toHaveBeenCalled();
      expect(setView).toHaveBeenCalledOnce();
    } finally {
      delete document.body.dataset.offline;
    }
  });

  it("100文字を超える住所は送信せず、コードポイントで長さを判定する", () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const { search, status } = searchFixture();
    search("𠮷".repeat(101));
    expect(fetcher).not.toHaveBeenCalled();
    expect(status.textContent).toBe("住所は100文字以内で入力してください。");
  });
  it.each([
    {},
    { results: [null, "invalid", { address: "壊れた応答", latitude: "35", longitude: 139 }] },
  ])("不正な住所候補を地図へ表示しない: %j", async (data) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => data }));
    const { search, setView, list, status } = searchFixture();
    search("東京都");
    await vi.waitFor(() => expect(status.style.color).toBe("red"));
    expect(setView).not.toHaveBeenCalled();
    expect(list.children).toHaveLength(0);
  });
  it("15秒経過した住所検索を中断し、検索ボタンから再試行できる", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    try {
      const fetcher = vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) =>
            init.signal!.addEventListener("abort", () => reject(new Error("aborted")), {
              once: true,
            }),
          ),
      );
      vi.stubGlobal("fetch", fetcher);
      const { search, status } = searchFixture();
      search("東京都");
      await vi.advanceTimersByTimeAsync(14999);
      expect(fetcher.mock.calls[0]![1].signal!.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetcher.mock.calls[0]![1].signal!.aborted).toBe(true);
      expect(status.textContent).toContain("住所検索に失敗");
      search("広島県");
      expect(fetcher).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(15000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not send invalid coordinates or empty input to the geocoder", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { search, setView } = searchFixture();
    search("999,139");
    search(" ");
    search("35,139");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(setView).toHaveBeenCalledOnce();
  });

  it("searches on Enter only outside Japanese composition and includes the shared-map token", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ results: [] }) });
    vi.stubGlobal("fetch", fetchMock);
    const { input } = searchFixture();
    const token = document.createElement("meta");
    token.name = "geocoder-share-token";
    token.content = "test-viewer-token";
    document.body.append(token);
    input.value = "東京都";
    input.dispatchEvent(new Event("compositionstart"));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(fetchMock).not.toHaveBeenCalled();
    input.dispatchEvent(new Event("compositionend"));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).share_token).toBe("test-viewer-token");
  });
});

function createLeafletMock() {
  return {
    Control: {
      extend: (definition: { onAdd(): HTMLElement }) =>
        class {
          onAdd() {
            return definition.onAdd();
          }
        },
    },
    DomEvent: {
      disableClickPropagation: vi.fn(),
      disableScrollPropagation: vi.fn(),
      on: (element: Element | null, eventName: string, listener: (event: Event) => void) =>
        element?.addEventListener(eventName, listener),
      stop: vi.fn(),
    },
    DomUtil: {
      create: (tagName: string, className: string) => {
        const element = document.createElement(tagName);
        element.className = className;
        return element;
      },
    },
    LatLng: class {
      constructor(
        public latitude: string,
        public longitude: string,
      ) {}
    },
    icon: vi.fn(() => ({})),
    marker: vi.fn(() => {
      const marker = {
        addTo: vi.fn().mockReturnThis(),
        bindPopup: vi.fn().mockReturnThis(),
        openPopup: vi.fn(),
        remove: vi.fn(),
      };
      return marker;
    }),
  };
}

describe("レイヤ別検索の直接操作と検索コントロール", () => {
  it("グループごとに一致マーカーを絞り、空入力で全件を復元する", () => {
    document.body.innerHTML = "";
    const one = {},
      two = {},
      a = { addLayer: vi.fn(), clearLayers: vi.fn() },
      b = { addLayer: vi.fn(), clearLayers: vi.fn() };
    const records = {
      one: { id: 1, layer_id: "a", marker_name: "Tokyo" },
      two: { id: 2, layer_id: "b", marker_name: "Osaka" },
      missing: { id: 3, layer_id: null, marker_name: "Tokyo" },
      unknown: { id: 4, layer_id: "none", marker_name: "Tokyo" },
    };
    const closePopup = vi.fn();
    const runtime = createMapSearchRuntime({
      getLeaflet: createLeafletMock,
      getMap: () => ({ closePopup, hasLayer: () => true, setView: vi.fn() }),
      getMeasurementSegmentMerged: () => false,
      getMeasurementVisible: () => false,
      isValidCoordinate: () => true,
      refreshAllShapeMeasurementMarkers: vi.fn(),
      setMeasurementSegmentMerged: vi.fn(),
    });
    const data = {
      markerRecords: records,
      markers: { "marker-1": one, "marker-2": two },
      clusterGroups: { a, b },
    };
    const control = runtime.createMarkerSearchControl(data) as { onAdd(): HTMLElement };
    const element = control.onAdd();
    document.body.append(element);
    const input = element.querySelector("input")!;
    input.value = "Tokyo";
    input.dispatchEvent(new Event("input"));
    expect(a.addLayer.mock.calls).toEqual([[one]]);
    expect(b.addLayer).not.toHaveBeenCalled();
    input.value = "Osaka";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true }));
    expect(b.addLayer).toHaveBeenLastCalledWith(two);
    input.value = "";
    input.dispatchEvent(new Event("input"));
    expect(a.addLayer).toHaveBeenLastCalledWith(one);
    expect(b.addLayer).toHaveBeenLastCalledWith(two);
    input.value = " ";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(input.value).toBe("");
    expect(closePopup).toHaveBeenCalledTimes(4);
    const count = a.clearLayers.mock.calls.length;
    const empty = (runtime.createMarkerSearchControl() as { onAdd(): HTMLElement })
      .onAdd()
      .querySelector("input")!;
    empty.value = "Tokyo";
    empty.dispatchEvent(new Event("input"));
    empty.value = "";
    empty.dispatchEvent(new Event("input"));
    expect(a.clearLayers).toHaveBeenCalledTimes(count);
  });
});
