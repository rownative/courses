/**
 * Map layers shared by the course map (index.html) and the route builder (create.html):
 * OpenStreetMap or satellite as the base map, OpenSeaMap sea marks on top, and a High contrast
 * switch in the same layers panel. Choices are saved in localStorage and shared by both pages.
 *
 *   const layers = RownativeMapLayers.add(map, { onHighContrast(on) { ... } });
 *   layers.highContrast  // the current choice
 */
(function (root) {
  "use strict";

  const KEYS = { base: "rownative-map-base", seaMarks: "rownative-map-seamarks", highContrast: "rownative-high-contrast" };
  const SEA_MARKS = "Sea marks (OpenSeaMap)";

  function storageGet(key) {
    try { return root.localStorage.getItem(key); } catch (e) { return null; }
  }
  function storageSet(key, value) {
    try { root.localStorage.setItem(key, value); } catch (e) { /* private mode / storage off */ }
  }

  function baseLayers() {
    return {
      Map: L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: '© <a href="https://www.openstreetmap.org/copyright" rel="noopener">OpenStreetMap</a>',
        maxZoom: 19,
      }),
      Satellite: L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
        attribution: "Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community",
        maxZoom: 19,
      }),
    };
  }

  function seaMarksLayer(map) {
    if (!map.getPane("seamarksPane")) {
      map.createPane("seamarksPane");
      map.getPane("seamarksPane").style.zIndex = 450;
    }
    return L.tileLayer("https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png", {
      attribution: 'Sea marks © <a href="https://www.openseamap.org" rel="noopener">OpenSeaMap</a>',
      opacity: 0.95,
      minZoom: 9,
      maxZoom: 18,
      pane: "seamarksPane",
    });
  }

  /** The High contrast checkbox, in the layers panel next to the base maps and sea marks. */
  function addHighContrastSwitch(layersCtrl, checked) {
    const section = layersCtrl.getContainer().querySelector("section.leaflet-control-layers-list");
    if (!section) return null;
    const label = document.createElement("label");
    label.className = "leaflet-control-layers-high-contrast";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.id = "high-contrast";
    input.checked = checked;
    input.setAttribute("aria-label", "High contrast mode for course polygons");
    label.appendChild(input);
    label.appendChild(document.createTextNode(" High contrast"));
    section.appendChild(label);
    return input;
  }

  function add(map, opts) {
    const o = opts || {};
    const bases = baseLayers();
    const seaMarks = seaMarksLayer(map);
    (storageGet(KEYS.base) === "satellite" ? bases.Satellite : bases.Map).addTo(map);
    if (storageGet(KEYS.seaMarks) === "1") seaMarks.addTo(map);

    const ctrl = L.control.layers(bases, { [SEA_MARKS]: seaMarks }, { collapsed: false, position: o.position || "bottomleft" }).addTo(map);
    map.on("baselayerchange", (e) => storageSet(KEYS.base, e.name === "Satellite" ? "satellite" : "osm"));
    map.on("overlayadd", (e) => { if (e.name === SEA_MARKS) storageSet(KEYS.seaMarks, "1"); });
    map.on("overlayremove", (e) => { if (e.name === SEA_MARKS) storageSet(KEYS.seaMarks, "0"); });

    const state = { highContrast: storageGet(KEYS.highContrast) === "1", control: ctrl };
    const input = addHighContrastSwitch(ctrl, state.highContrast);
    map.getContainer().classList.toggle("high-contrast", state.highContrast);
    if (input) {
      input.addEventListener("change", () => {
        state.highContrast = input.checked;
        storageSet(KEYS.highContrast, state.highContrast ? "1" : "0");
        map.getContainer().classList.toggle("high-contrast", state.highContrast);
        if (o.onHighContrast) o.onHighContrast(state.highContrast);
      });
    }
    return state;
  }

  root.RownativeMapLayers = { add, KEYS };
})(typeof self !== "undefined" ? self : this);
