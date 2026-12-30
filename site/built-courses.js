/**
 * The signed-in rower's built courses (route builder, r-... ids) on the map and in search.
 * Only the rower's own courses, from /api/me/routes, whatever their sharing setting:
 * "Anyone with the link" stays unlisted for everyone else.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.BuiltCourses = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  /** The status a built course carries on the map, next to provisional and established. */
  const BUILT_STATUS = "built";

  function isBuilt(c) {
    return !!c && c.built === true;
  }

  /** A route from /api/me/routes as a map entry, in the shape of the library's index.json rows. */
  function toMapEntry(route) {
    const c = route.course;
    return {
      id: c.id || route.id,
      name: c.name,
      country: c.country,
      notes: c.notes,
      distance_m: c.distance_m,
      center_lat: c.center_lat,
      center_lon: c.center_lon,
      status: BUILT_STATUS,
      built: true,
      visibility: route.visibility,
    };
  }

  function hasCentre(route) {
    const c = route && route.course;
    return !!c && Number.isFinite(c.center_lat) && Number.isFinite(c.center_lon);
  }

  /**
   * The course list with the rower's built courses in place of any earlier copy of them.
   * A submitted course whose library copy is already listed shows once, as the library course.
   */
  function withBuiltCourses(courses, routes) {
    const library = courses.filter((c) => !isBuilt(c));
    const libraryIds = new Set(library.map((c) => String(c.id)));
    const built = (routes || [])
      .filter(hasCentre)
      .filter((r) => !(r.libraryId && libraryIds.has(String(r.libraryId))))
      .map(toMapEntry);
    return library.concat(built);
  }

  /** Where a built course's JSON, KML and editor live. */
  function builtCourseUrls(apiBase, id) {
    const p = encodeURIComponent(String(id));
    return { json: `${apiBase}/routes/${p}`, kml: `${apiBase}/routes/${p}.kml`, edit: `create.html?id=${p}` };
  }

  /**
   * The id a course has on this rower's map, or null if it isn't there: a library course is
   * always there; a built (r-...) one only if it is among the rower's own routes and has a centre,
   * and as its library copy once that is listed (as withBuiltCourses does).
   */
  function mapCourseIdFor(courseId, routes, libraryIds) {
    const id = String(courseId);
    if (!id.startsWith("r-")) return id;
    const r = (routes || []).find((x) => String((x.course && x.course.id) || x.id) === id || String(x.id) === id);
    if (!r || !hasCentre(r)) return null;
    if (r.libraryId && libraryIds && libraryIds.has(String(r.libraryId))) return String(r.libraryId);
    return id;
  }

  return { BUILT_STATUS, isBuilt, toMapEntry, withBuiltCourses, builtCourseUrls, mapCourseIdFor };
});
