/**
 * Timing helpers shared by My courses (my-routes.html) and My times (my-times.html): course ids
 * from a shared link, time formatting, and how a saved time names its course. Built courses
 * (r-... ids) can be timed like library courses (rownative/courses#35 review).
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.CourseTiming = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const BUILT_ID = /^r-[A-Za-z0-9_-]{1,64}$/;

  /** A built course's id from what a rower pastes: the id itself or its /api/routes/... link. */
  function routeIdFromInput(text) {
    const s = String(text || "").trim();
    if (BUILT_ID.test(s)) return s;
    const m = s.match(/\/routes\/(r-[A-Za-z0-9_-]{1,64})(?:\.(?:json|kml|gpx))?\/?(?:[?#].*)?$/);
    return m ? m[1] : null;
  }

  /** 125.04 -> "2:05.0". */
  function formatTime(seconds) {
    const mins = Math.floor(seconds / 60);
    const rest = seconds - mins * 60;
    return `${mins}:${rest < 10 ? "0" : ""}${rest.toFixed(1)}`;
  }

  function timingUrls(apiBase, courseId) {
    const id = encodeURIComponent(courseId);
    return { calculate: `${apiBase}/courses/${id}/calculate-time`, save: `${apiBase}/courses/${id}/course-times` };
  }

  /**
   * How My times names the course of a saved time: { text, note }. Built courses carry their
   * name (and changed / deleted flags) from the worker; library courses are named from the
   * course list.
   */
  function timeCourseLabel(t, libraryNames) {
    const id = String(t.course_id);
    if (t.courseDeleted) return { text: "A deleted or unshared built course", note: "" };
    if (t.courseName) return { text: t.courseName, note: t.courseChanged ? "Measured on an earlier version of this course" : "" };
    const name = (libraryNames || {})[id];
    return { text: name ? `${name} (${id})` : `Course ${id}`, note: "" };
  }

  return { routeIdFromInput, formatTime, timingUrls, timeCourseLabel };
});
