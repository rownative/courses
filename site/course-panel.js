/**
 * The map's course panel shows actions that depend on who is signed in (Like, Calculate my
 * time, Create challenge). A panel opened from a link can be drawn before /api/me answers, so
 * the map records how each panel was drawn and redraws it when that changes (courses#61).
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.RownativeCoursePanel = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  /** How a panel was drawn: signed in or not, organiser or not. */
  function panelAuthKey(signedIn, organizer) {
    return `${signedIn ? "in" : "out"}:${organizer ? "organiser" : "rower"}`;
  }

  /** Whether a panel drawn with renderedKey is out of date; a panel not drawn yet will draw with the current state. */
  function panelNeedsRedraw(renderedKey, signedIn, organizer) {
    return !!renderedKey && renderedKey !== panelAuthKey(signedIn, organizer);
  }

  return { panelAuthKey, panelNeedsRedraw };
});
