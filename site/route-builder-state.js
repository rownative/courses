/**
 * Route builder page state (no DOM, no network): what Clear resets, what the save button says
 * and does, and when a course may be downloaded. Used by site/route-builder.js in the browser
 * and by test/route-builder-state.test.js under node.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.RouteBuilderState = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  /** Form fields that belong to one course and must not carry over to the next. */
  const COURSE_FIELDS = ["name", "notes", "country"];

  /**
   * Start a new course: forget the points, the traced course and the id of the course that
   * was saved or opened, so the next save makes a new course instead of overwriting it.
   * The loaded water and the sign-in stay. form holds { name, notes, country } inputs.
   */
  function clearBuilder(state, form) {
    state.editingId = null;
    state.start = null;
    state.finish = null;
    state.turnAt = null;
    state.vias = [];
    state.course = null;
    state.check = null;
    state.outWarnings = [];
    state.turnPoint = null;
    state.viaMode = false;
    state.snapNote = "";
    state.autoName = "";
    for (const f of COURSE_FIELDS) if (form && form[f]) form[f].value = "";
    return state;
  }

  /** The query string without `id`, keeping the others (api, debug); "" when none are left. */
  function addressWithoutId(search) {
    const q = new URLSearchParams(search || "");
    q.delete("id");
    const s = q.toString();
    return s ? `?${s}` : "";
  }

  function saveLabel(editingId) {
    return editingId ? "Update course" : "Save course";
  }

  /** A save updates the open course (PUT) or makes a new one (POST). */
  function saveRequest(editingId, apiBase) {
    return editingId
      ? { method: "PUT", url: `${apiBase}/me/routes/${encodeURIComponent(editingId)}` }
      : { method: "POST", url: `${apiBase}/me/routes` };
  }

  /** Only a course that passed every check may be downloaded, as it may be saved. */
  function downloadsAllowed(course, check) {
    return !!(course && check && check.errors.length === 0);
  }

  const COMPASS_POINTS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

  /**
   * The direction list for a start (#43), from route-geometry's flowChoiceAt: whether upstream and
   * downstream are disabled, the value to show (moved to a compass point if they are), and the hint.
   * On a canal or tidal water the compass point nearest the chosen way along the drawn line is picked.
   */
  function directionChoices(choice, current) {
    const flow = choice && choice.flow;
    if (choice && choice.available) {
      return { flowDisabled: false, value: current, hint: `Downstream here follows ${flow.name || "the mapped waterway"}.` };
    }
    const reason = (choice && choice.reason) || "none";
    let value = current;
    if (current === "upstream" || current === "downstream") {
      if (flow) {
        const s = current === "upstream" ? -1 : 1;
        const deg = ((Math.atan2(s * flow.x, s * flow.y) * 180) / Math.PI + 360) % 360;
        value = COMPASS_POINTS[Math.round(deg / 45) % 8];
      } else value = "N";
    }
    const hint = {
      none: "No mapped river flows past the start: pick a compass direction.",
      canal: "On a canal the map's drawing direction needn't be any real flow: pick a compass direction.",
      tidal: "On tidal water the flow turns with the tide: pick a compass direction.",
    }[reason];
    return { flowDisabled: true, value, hint };
  }

  return { COURSE_FIELDS, clearBuilder, addressWithoutId, saveLabel, saveRequest, downloadsAllowed, directionChoices };
});
