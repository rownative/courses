/**
 * Built courses (route builder, r-... ids) on the map and in search: the signed-in rower's
 * own, from /api/me/routes, whatever their sharing setting; and the courses rowers chose to
 * list for everyone ("public"), from GET /api/routes. "Anyone with the link" stays unlisted.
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
      own: true,
      visibility: route.visibility,
    };
  }

  function hasCentre(route) {
    const c = route && route.course;
    return !!c && Number.isFinite(c.center_lat) && Number.isFinite(c.center_lon);
  }

  /** A row from GET /api/routes (already a map entry), marked as someone's listed course. */
  function toListedEntry(e) {
    return { ...e, status: BUILT_STATUS, built: true, own: false };
  }

  /**
   * The course list with built courses in place of any earlier copy of them: the rower's own
   * routes, then the listed ones that aren't theirs. A submitted course whose library copy is
   * already listed shows once, as the library course.
   */
  function withBuiltCourses(courses, routes, listed) {
    const library = courses.filter((c) => !isBuilt(c));
    const libraryIds = new Set(library.map((c) => String(c.id)));
    const own = (routes || [])
      .filter(hasCentre)
      .filter((r) => !(r.libraryId && libraryIds.has(String(r.libraryId))))
      .map(toMapEntry);
    const ownIds = new Set(own.map((c) => String(c.id)));
    const others = (listed || [])
      .filter((e) => e && e.id && Number.isFinite(e.center_lat) && Number.isFinite(e.center_lon) && !ownIds.has(String(e.id)))
      .map(toListedEntry);
    return library.concat(own, others);
  }

  /** Where a built course's JSON, KML and editor live. */
  function builtCourseUrls(apiBase, id) {
    const p = encodeURIComponent(String(id));
    return { json: `${apiBase}/routes/${p}`, kml: `${apiBase}/routes/${p}.kml`, edit: `create.html?id=${p}` };
  }

  return { BUILT_STATUS, isBuilt, toMapEntry, withBuiltCourses, builtCourseUrls };
});
