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

  return { COURSE_FIELDS, clearBuilder, addressWithoutId, saveLabel, saveRequest, downloadsAllowed };
});
