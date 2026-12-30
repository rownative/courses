/**
 * Organiser panel — create challenges, manage standard collections, moderate results
 */
(function () {
  "use strict";

  const API_BASE = (typeof window.ROWNATIVE_API !== "undefined" && window.ROWNATIVE_API)
    ? window.ROWNATIVE_API
    : "/api";

  const accessDenied = document.getElementById("access-denied");
  const organiserContent = document.getElementById("organiser-content");
  const createForm = document.getElementById("create-challenge-form");
  const createResult = document.getElementById("create-result");
  const challengeCourse = document.getElementById("challenge-course");
  const challengeCourseSearch = document.getElementById("challenge-course-search");
  const challengeCourseDropdown = document.getElementById("challenge-course-dropdown");
  const challengeCollection = document.getElementById("challenge-collection");
  const collectionRow = document.getElementById("collection-row");
  const handicapCheckbox = document.getElementById("challenge-handicap");
  const myChallengesBody = document.getElementById("my-challenges-body");
  const noChallengesMsg = document.getElementById("no-challenges-msg");
  const moderateSelect = document.getElementById("moderate-challenge-select");
  const moderationResults = document.getElementById("moderation-results");

  const moderateFromUrl = (function () {
    const p = new URLSearchParams(window.location.search);
    return p.get("moderate") || p.get("challenge");
  })();

  const courseFromUrl = (function () {
    const p = new URLSearchParams(window.location.search);
    return p.get("course");
  })();

  (function hideDevMockOrganiserHint() {
    const el = document.getElementById("dev-mock-organiser-hint");
    if (el && (!window.rownativeIsLocalDevHost || !window.rownativeIsLocalDevHost())) {
      el.classList.add("hidden");
    }
  })();

  function escapeHtml(s) {
    if (!s) return "";
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function fmtDateRange(start, end) {
    if (!start || !end) return "—";
    return (start + "").slice(0, 10) + " – " + (end + "").slice(0, 10);
  }

  function fmtTime(seconds) {
    if (seconds == null) return "—";
    const s = Math.round(Number(seconds));
    const mins = Math.floor(s / 60);
    const secs = s % 60;
    return mins + ":" + String(secs).padStart(2, "0");
  }

  /** `datetime-local` value for a calendar day at local midnight (or given hour/minute). */
  function toDatetimeLocalString(date, hour, minute) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    const h = String(hour).padStart(2, "0");
    const min = String(minute).padStart(2, "0");
    return y + "-" + m + "-" + d + "T" + h + ":" + min;
  }

  function addDays(date, n) {
    const d = new Date(date.getTime());
    d.setDate(d.getDate() + n);
    return d;
  }

  /** Defaults for create-challenge: all times local midnight; row end +7d, submit deadline +14d from today. */
  function setDefaultChallengeDatetimes() {
    const startEl = document.getElementById("challenge-row-start");
    const endEl = document.getElementById("challenge-row-end");
    const submitEl = document.getElementById("challenge-submit-end");
    if (!startEl || !endEl || !submitEl) return;
    const today = new Date();
    startEl.value = toDatetimeLocalString(today, 0, 0);
    endEl.value = toDatetimeLocalString(addDays(today, 7), 0, 0);
    submitEl.value = toDatetimeLocalString(addDays(today, 14), 0, 0);
  }

  function verifyModerateChallengeOwnership(challengeId, athleteId) {
    return fetch(API_BASE + "/challenges/" + encodeURIComponent(challengeId), { credentials: "include" })
      .then((r) => (r.ok ? r.json() : Promise.resolve(null)))
      .then((ch) => {
        if (!ch || typeof ch !== "object") return false;
        const oid = ch.organizerId != null ? String(ch.organizerId) : "";
        return oid === String(athleteId);
      })
      .catch(() => false);
  }

  function applyModerateDeepLink() {
    if (!moderateFromUrl || !moderateSelect) return;
    const has = Array.from(moderateSelect.options).some((o) => o.value === moderateFromUrl);
    if (!has) return;
    moderateSelect.value = moderateFromUrl;
    moderateSelect.dispatchEvent(new Event("change"));
  }

  /** @param {boolean} challengeModeratorOnly — hide create/collections (challenge organiser without global organiser flag) */
  function showOrganiserPanel(challengeModeratorOnly) {
    accessDenied.classList.add("hidden");
    organiserContent.classList.remove("hidden");
    const createSection = document.getElementById("organiser-create-section");
    const collSection = document.getElementById("organiser-collections-section");
    if (challengeModeratorOnly) {
      createSection?.classList.add("hidden");
      collSection?.classList.add("hidden");
    } else {
      createSection?.classList.remove("hidden");
      collSection?.classList.remove("hidden");
      setDefaultChallengeDatetimes();
      loadCourses();
      loadCollections();
    }
    return loadMyChallenges().then(() => {
      applyModerateDeepLink();
    });
  }

  function checkAuth() {
    return fetch(API_BASE + "/me", { credentials: "include" })
      .then((r) => r.json())
      .then((data) => {
        const signedIn = !!data.athleteId;
        const isOrganizer = !!data.isOrganizer;
        const athleteId = data.athleteId ? String(data.athleteId) : null;
        const signInLink = document.getElementById("sign-in-link");
        const signInOrganiserLink = document.getElementById("sign-in-organiser-link");
        const signOutLink = document.getElementById("sign-out-link");
        const myTimesLink = document.getElementById("my-times-link");
        const organiserLink = document.getElementById("organiser-link");
        const importLink = document.getElementById("import-link");
        const submitLink = document.getElementById("submit-link");
        const updateLink = document.getElementById("update-link");
        const userInfo = document.getElementById("user-info");

        const showMockOrganiserNav =
          typeof window.rownativeIsLocalDevHost === "function" && window.rownativeIsLocalDevHost();

        if (signedIn) {
          signInLink.classList.add("hidden");
          signInOrganiserLink.classList.add("hidden");
          signOutLink.classList.remove("hidden");
          myTimesLink?.classList.remove("hidden");
          if (isOrganizer) organiserLink?.classList.remove("hidden");
          else organiserLink?.classList.add("hidden");
          importLink?.classList.remove("hidden");
          submitLink?.classList.remove("hidden");
          updateLink?.classList.remove("hidden");
          userInfo?.classList.remove("hidden");
          userInfo.textContent = "Signed in";
        } else {
          signInLink.classList.remove("hidden");
          if (showMockOrganiserNav) {
            signInOrganiserLink.classList.remove("hidden");
          } else {
            signInOrganiserLink.classList.add("hidden");
          }
          signOutLink.classList.add("hidden");
          myTimesLink?.classList.add("hidden");
          organiserLink?.classList.add("hidden");
          importLink?.classList.add("hidden");
          submitLink?.classList.add("hidden");
          updateLink?.classList.add("hidden");
          userInfo?.classList.add("hidden");
        }

        const reqLink = document.getElementById("organiser-request-link");
        if (reqLink && typeof window.rownativeOrganiserRequestIssueUrl === "function") {
          reqLink.href = window.rownativeOrganiserRequestIssueUrl(
            signedIn ? data.athleteId : null,
            signedIn ? data.athleteDisplayName : null
          );
        }

        if (!signedIn) {
          accessDenied.classList.remove("hidden");
          organiserContent.classList.add("hidden");
          return { signedIn, isOrganizer };
        }

        if (isOrganizer) {
          return showOrganiserPanel(false).then(() => ({ signedIn, isOrganizer }));
        }

        if (moderateFromUrl && athleteId) {
          return verifyModerateChallengeOwnership(moderateFromUrl, athleteId).then((ok) => {
            if (ok) {
              return showOrganiserPanel(true).then(() => ({ signedIn, isOrganizer }));
            }
            accessDenied.classList.remove("hidden");
            organiserContent.classList.add("hidden");
            return { signedIn, isOrganizer };
          });
        }

        accessDenied.classList.remove("hidden");
        organiserContent.classList.add("hidden");
        return { signedIn, isOrganizer };
      })
      .catch(() => {
        accessDenied.classList.remove("hidden");
        organiserContent.classList.add("hidden");
        return { signedIn: false, isOrganizer: false };
      });
  }

  let allCourses = [];

  function filterCourseOptions(query) {
    const q = (query || "").toLowerCase().trim();
    const filtered = q
      ? allCourses.filter(
          (c) =>
            (c.name || "").toLowerCase().includes(q) ||
            String(c.id || "").toLowerCase().includes(q) ||
            (c.country || "").toLowerCase().includes(q)
        )
      : allCourses;
    return filtered.slice(0, 100);
  }

  function renderCourseDropdown(courses) {
    challengeCourseDropdown.innerHTML = "";
    challengeCourseDropdown.classList.remove("hidden");
    if (courses.length === 0) {
      const el = document.createElement("div");
      el.className = "dropdown-item no-results";
      el.textContent = "No courses match";
      challengeCourseDropdown.appendChild(el);
      return;
    }
    courses.forEach((c) => {
      const name = (c.name || "Course " + c.id).slice(0, 80);
      const sub = c.country ? " (" + c.country + ")" : "";
      const el = document.createElement("div");
      el.className = "dropdown-item";
      el.dataset.id = String(c.id);
      el.dataset.name = name;
      el.textContent = name + sub;
      el.addEventListener("click", () => {
        challengeCourse.value = String(c.id);
        challengeCourseSearch.value = name;
        challengeCourseDropdown.classList.add("hidden");
        challengeCourseSearch.placeholder = name;
      });
      challengeCourseDropdown.appendChild(el);
    });
  }

  function loadCourses() {
    challengeCourseSearch.placeholder = "Loading…";
    challengeCourseSearch.value = "";
    challengeCourse.value = "";
    challengeCourseDropdown.classList.add("hidden");
    fetch(API_BASE + "/courses", { credentials: "include" })
      .then((r) => r.json())
      .then((data) => {
        allCourses = data.courses || [];
        challengeCourseSearch.placeholder = "Search courses…";
        challengeCourseSearch.value = "";
        renderCourseDropdown(filterCourseOptions(""));
        
        if (courseFromUrl) {
          const course = allCourses.find((c) => String(c.id) === String(courseFromUrl));
          if (course) {
            const name = (course.name || "Course " + course.id).slice(0, 80);
            challengeCourse.value = String(course.id);
            challengeCourseSearch.value = name;
            challengeCourseSearch.placeholder = name;
            challengeCourseDropdown.classList.add("hidden");
          }
        }
      })
      .catch(() => {
        challengeCourseSearch.placeholder = "Failed to load";
      });
  }

  if (challengeCourseSearch && challengeCourseDropdown) {
    challengeCourseSearch.addEventListener("input", () => {
      renderCourseDropdown(filterCourseOptions(challengeCourseSearch.value));
    });
    challengeCourseSearch.addEventListener("focus", () => {
      challengeCourseSearch.select();
      renderCourseDropdown(filterCourseOptions(challengeCourseSearch.value));
    });
    document.addEventListener("click", (e) => {
      if (
        !challengeCourseSearch.contains(e.target) &&
        !challengeCourseDropdown.contains(e.target)
      ) {
        challengeCourseDropdown.classList.add("hidden");
      }
    });
  }

  function loadCollections() {
    challengeCollection.innerHTML = "<option value=''>Loading…</option>";
    fetch(API_BASE + "/organiser/standard-collections", { credentials: "include" })
      .then((r) => r.json())
      .then((data) => {
        const colls = data.collections || [];
        challengeCollection.innerHTML = "<option value=''>— Select collection —</option>";
        colls.forEach((c) => {
          challengeCollection.innerHTML +=
            "<option value='" + escapeHtml(c.id) + "'>" + escapeHtml(c.name) + (c.isBuiltin ? " (built-in)" : "") + "</option>";
        });
        const listEl = document.getElementById("collections-list");
        listEl.innerHTML = colls.map((c) => "<span class='badge'>" + escapeHtml(c.name) + "</span> ").join("") || "—";
      })
      .catch(() => {
        challengeCollection.innerHTML = "<option value=''>Failed to load</option>";
      });
  }

  const uploadCollectionForm = document.getElementById("upload-collection-form");
  const uploadCollectionResult = document.getElementById("upload-collection-result");

  if (uploadCollectionForm) {
    uploadCollectionForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const nameInput = document.getElementById("collection-name");
      const fileInput = document.getElementById("collection-csv");
      const name = nameInput?.value?.trim();
      const file = fileInput?.files?.[0];
      if (!name) {
        uploadCollectionResult.textContent = "Please enter a collection name.";
        uploadCollectionResult.classList.remove("hidden");
        uploadCollectionResult.classList.add("error");
        return;
      }
      if (!file) {
        uploadCollectionResult.textContent = "Please select a CSV file.";
        uploadCollectionResult.classList.remove("hidden");
        uploadCollectionResult.classList.add("error");
        return;
      }
      uploadCollectionResult.classList.add("hidden");
      const formData = new FormData();
      formData.append("name", name);
      formData.append("file", file);
      fetch(API_BASE + "/organiser/standard-collections", {
        method: "POST",
        body: formData,
        credentials: "include",
      })
        .then((r) => r.json())
        .then((data) => {
          if (data.error) {
            uploadCollectionResult.textContent = data.error;
            uploadCollectionResult.classList.add("error");
          } else {
            uploadCollectionResult.innerHTML = "Collection created: <strong>" + escapeHtml(data.id || name) + "</strong>. It will appear in the dropdown above.";
            uploadCollectionResult.classList.remove("error");
            uploadCollectionForm.reset();
            loadCollections();
          }
          uploadCollectionResult.classList.remove("hidden");
        })
        .catch((err) => {
          uploadCollectionResult.textContent = "Error: " + (err.message || "Upload failed");
          uploadCollectionResult.classList.add("error");
          uploadCollectionResult.classList.remove("hidden");
        });
    });
  }

  let myChallenges = [];

  function loadMyChallenges() {
    return fetch(API_BASE + "/organiser/challenges", { credentials: "include" })
      .then((r) => r.json())
      .then((data) => {
        myChallenges = data.challenges || [];
        if (myChallenges.length === 0) {
          myChallengesBody.innerHTML = "";
          noChallengesMsg.classList.remove("hidden");
          moderateSelect.innerHTML = "<option value=''>— Select challenge —</option>";
        } else {
          noChallengesMsg.classList.add("hidden");
          myChallengesBody.innerHTML = myChallenges
            .map(
              (c) =>
                "<tr>" +
                "<td>" + escapeHtml(c.name) + "</td>" +
                "<td>" + escapeHtml(c.courseName || c.courseId) + "</td>" +
                "<td>" + fmtDateRange(c.rowStart, c.rowEnd) + "</td>" +
                "<td>" + (c.resultsCount || 0) + "</td>" +
                "<td>" +
                "<a href='challenge.html?id=" + encodeURIComponent(c.id) + "' class='btn'>View</a> " +
                "<button type='button' class='btn btn-secondary delete-challenge-btn' data-challenge-id='" + escapeHtml(c.id) + "' data-challenge-name='" + escapeHtml(c.name) + "' data-results-count='" + (c.resultsCount || 0) + "'>Delete</button>" +
                "</td>" +
                "</tr>"
            )
            .join("");
          myChallengesBody.querySelectorAll(".delete-challenge-btn").forEach((btn) => {
            btn.addEventListener("click", () => {
              const challengeId = btn.dataset.challengeId;
              const challengeName = btn.dataset.challengeName;
              const resultsCount = parseInt(btn.dataset.resultsCount, 10);
              deleteChallenge(challengeId, challengeName, resultsCount);
            });
          });
          moderateSelect.innerHTML = "<option value=''>— Select challenge —</option>";
          myChallenges.forEach((c) => {
            moderateSelect.innerHTML += "<option value='" + escapeHtml(c.id) + "'>" + escapeHtml(c.name) + "</option>";
          });
        }
      })
      .catch(() => {
        myChallengesBody.innerHTML = "";
        noChallengesMsg.classList.remove("hidden");
      });
  }

  handicapCheckbox.addEventListener("change", () => {
    collectionRow.classList.toggle("hidden", !handicapCheckbox.checked);
  });
  collectionRow.classList.add("hidden");

  createForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const name = document.getElementById("challenge-name").value.trim();
    const courseId = challengeCourse.value;
    const rowStart = document.getElementById("challenge-row-start").value;
    const rowEnd = document.getElementById("challenge-row-end").value;
    const submitEnd = document.getElementById("challenge-submit-end").value;
    const hasHandicap = handicapCheckbox.checked;
    const collectionId = hasHandicap ? challengeCollection.value || null : null;
    const notes = document.getElementById("challenge-notes").value.trim() || null;

    if (!name || !courseId || !rowStart || !rowEnd || !submitEnd) {
      createResult.textContent = "Please fill required fields.";
      createResult.classList.remove("hidden");
      createResult.classList.add("error");
      return;
    }

    function parseChallengeInstant(value) {
      const d = new Date(value);
      return Number.isNaN(d.getTime()) ? null : d;
    }
    const dRowStart = parseChallengeInstant(rowStart);
    const dRowEnd = parseChallengeInstant(rowEnd);
    const dSubmitEnd = parseChallengeInstant(submitEnd);
    if (!dRowStart || !dRowEnd || !dSubmitEnd) {
      createResult.textContent = "One or more dates are not valid. Check the row window and submission deadline.";
      createResult.classList.remove("hidden");
      createResult.classList.add("error");
      return;
    }
    if (dRowEnd <= dRowStart) {
      createResult.textContent =
        "Row window end must be after the row window start.";
      createResult.classList.remove("hidden");
      createResult.classList.add("error");
      return;
    }
    if (dSubmitEnd < dRowEnd) {
      createResult.textContent =
        "Submission deadline must be on or after the row window end.";
      createResult.classList.remove("hidden");
      createResult.classList.add("error");
      return;
    }

    const rowStartISO = rowStart ? new Date(rowStart).toISOString().slice(0, 19) : null;
    const rowEndISO = rowEnd ? new Date(rowEnd).toISOString().slice(0, 19) : null;
    const submitEndISO = submitEnd ? new Date(submitEnd).toISOString().slice(0, 19) : null;

    createResult.classList.add("hidden");
    const url = API_BASE + "/organiser/challenges";
    console.log("[organiser] POST", url);
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        courseId,
        rowStart: rowStartISO,
        rowEnd: rowEndISO,
        submitEnd: submitEndISO,
        hasHandicap,
        collectionId,
        notes,
        isPublic: true,
      }),
      credentials: "include",
    })
      .then(async (r) => {
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.error || "Server error (" + r.status + ")");
        return data;
      })
      .then((data) => {
        const href = (typeof window.rownativeAppendToHref === "function"
          ? window.rownativeAppendToHref("challenge.html?id=" + encodeURIComponent(data.id))
          : "challenge.html?id=" + encodeURIComponent(data.id));
        createResult.innerHTML = "Challenge created: <a href='" + escapeHtml(href) + "'>" + escapeHtml(data.challenge?.name || data.id) + "</a>";
        createResult.classList.remove("error");
        createForm.reset();
        setDefaultChallengeDatetimes();
        challengeCourseSearch.value = "";
        challengeCourse.value = "";
        challengeCourseSearch.placeholder = "Search courses…";
        challengeCourseDropdown.classList.add("hidden");
        loadMyChallenges();
        createResult.classList.remove("hidden");
      })
      .catch((err) => {
        console.error("[organiser] Create challenge failed:", err);
        createResult.textContent = "Error: " + (err.message || "Create failed");
        createResult.classList.add("error");
        createResult.classList.remove("hidden");
      });
  });

  moderateSelect.addEventListener("change", () => {
    const chId = moderateSelect.value;
    if (!chId) {
      moderationResults.classList.add("hidden");
      moderationResults.innerHTML = "";
      return;
    }
    fetch(API_BASE + "/organiser/challenges/" + encodeURIComponent(chId) + "/results", { credentials: "include" })
      .then((r) => r.json())
      .then((data) => {
        const results = data.results || [];
        const needsModeration = results.filter((r) => (r.validationStatus || "").match(/pending|invalid/));
        const allModeratable = results.filter((r) => (r.validationStatus || "") !== "dq");
        const toShow = needsModeration.length > 0 ? needsModeration : allModeratable;
        if (toShow.length === 0) {
          moderationResults.innerHTML = "<p class='empty'>No results to moderate.</p>";
        } else {
          moderationResults.innerHTML = toShow
            .map(
              (r) => {
                let passageTimesHtml = "";
                if (r.validationLog && Array.isArray(r.validationLog) && r.validationLog.length > 0) {
                  passageTimesHtml = "<div class='passage-times'><strong>Passage times:</strong><ul>" +
                    r.validationLog.map(log => "<li>" + escapeHtml(log) + "</li>").join("") +
                    "</ul></div>";
                }
                return "<div class='moderation-item " + (r.validationStatus || "") + "'>" +
                  "<strong>" + escapeHtml(r.displayName || "Anonymous") + "</strong> — " +
                  fmtTime(r.rawTimeS) +
                  (r.validationNote ? "<br><em>" + escapeHtml(r.validationNote) + "</em>" : "") +
                  passageTimesHtml +
                  "<br>" +
                  (needsModeration.includes(r) ? "<button type='button' class='btn approve-btn' data-result-id='" + escapeHtml(r.id) + "'>Approve</button> " : "") +
                  "<button type='button' class='btn btn-secondary dq-btn' data-result-id='" + escapeHtml(r.id) + "'>Disqualify</button> " +
                  "<button type='button' class='btn btn-secondary view-track-btn' data-result-id='" + escapeHtml(r.id) + "'>View track</button>" +
                  "</div>";
              }
            )
            .join("");
          moderationResults.querySelectorAll(".approve-btn").forEach((btn) => {
            btn.addEventListener("click", () => overrideResult(btn.dataset.resultId, "manual_ok"));
          });
          moderationResults.querySelectorAll(".dq-btn").forEach((btn) => {
            btn.addEventListener("click", () => overrideResult(btn.dataset.resultId, "dq"));
          });
          moderationResults.querySelectorAll(".view-track-btn").forEach((btn) => {
            btn.addEventListener("click", () => showTrackOverlay(btn.dataset.resultId));
          });
        }
        moderationResults.classList.remove("hidden");
      })
      .catch(() => {
        moderationResults.innerHTML = "<p class='error'>Failed to load results.</p>";
        moderationResults.classList.remove("hidden");
      });
  });

  let trackMap = null;

  function showTrackOverlay(resultId) {
    const modal = document.getElementById("track-modal");
    const mapEl = document.getElementById("track-map");
    if (!modal || !mapEl) return;
    modal.classList.remove("hidden");
    mapEl.innerHTML = "";
    fetch(API_BASE + "/organiser/results/" + encodeURIComponent(resultId) + "/track", { credentials: "include" })
      .then((r) => {
        if (!r.ok) throw new Error("Failed to load track");
        return r.json();
      })
      .then((data) => {
        const latlng = data.latlng || [];
        if (latlng.length < 2) {
          mapEl.innerHTML = "<p>No track data</p>";
          return;
        }
        const bounds = latlng.map((p) => [p[0], p[1]]);
        trackMap = L.map("track-map").fitBounds(bounds, { padding: [20, 20] });
        L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { attribution: "© OpenStreetMap" }).addTo(trackMap);
        L.polyline(bounds, { color: "#1a3a4a", weight: 4 }).addTo(trackMap);
      })
      .catch((err) => {
        mapEl.innerHTML = "<p class='error'>" + escapeHtml(err.message || "Failed to load track") + "</p>";
      });
  }

  document.getElementById("track-modal-close")?.addEventListener("click", () => {
    document.getElementById("track-modal")?.classList.add("hidden");
    if (trackMap) {
      trackMap.remove();
      trackMap = null;
    }
  });

  function overrideResult(resultId, status) {
    const note = status === "dq" ? prompt("Reason for disqualification:") : "";
    if (status === "dq" && note === null) return;
    fetch(API_BASE + "/organiser/results/" + encodeURIComponent(resultId) + "/override", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status, note: note || "" }),
      credentials: "include",
    })
      .then((r) => r.json())
      .then(() => {
        moderateSelect.dispatchEvent(new Event("change"));
      })
      .catch(() => alert("Override failed"));
  }

  function deleteChallenge(challengeId, challengeName, resultsCount) {
    let mergeInto = null;

    if (resultsCount > 0) {
      const eligibleChallenges = myChallenges.filter((c) => c.id !== challengeId);
      if (eligibleChallenges.length > 0) {
        const mergePrompt = confirm(
          "This challenge has " + resultsCount + " result(s).\n\n" +
          "Do you want to merge them into another challenge?\n\n" +
          "Click OK to select a challenge, or Cancel to just remove this challenge (results will be hidden)."
        );
        if (mergePrompt) {
          const options = eligibleChallenges.map((c, i) => {
            const dateRange = fmtDateRange(c.rowStart, c.rowEnd);
            const shortId = (c.id || "").slice(0, 8);
            return (i + 1) + ". " + c.name + " — " + dateRange + " (" + (c.resultsCount || 0) + " results, id: " + shortId + ")";
          }).join("\n");
          const selection = prompt(
            "Select a challenge to merge results into (enter number):\n\n" + options
          );
          if (selection === null) return;
          const idx = parseInt(selection, 10) - 1;
          if (idx >= 0 && idx < eligibleChallenges.length) {
            mergeInto = eligibleChallenges[idx].id;
          } else {
            alert("Invalid selection. Canceling delete.");
            return;
          }
        }
      }
    }

    const confirmMsg = mergeInto
      ? "Delete challenge '" + challengeName + "' and merge results into the selected challenge?"
      : "Delete challenge '" + challengeName + "'?" + (resultsCount > 0 ? " (results will be hidden but not deleted)" : "");
    if (!confirm(confirmMsg)) return;

    const url = API_BASE + "/organiser/challenges/" + encodeURIComponent(challengeId) + (mergeInto ? "?mergeInto=" + encodeURIComponent(mergeInto) : "");
    fetch(url, {
      method: "DELETE",
      credentials: "include",
    })
      .then((r) => r.json())
      .then((data) => {
        if (data.error) {
          alert("Failed to delete challenge: " + data.error);
        } else {
          alert("Challenge deleted successfully." + (data.issue ? "\n\nIssue created: " + data.issue : ""));
          loadMyChallenges();
        }
      })
      .catch((err) => {
        alert("Failed to delete challenge: " + (err.message || "Unknown error"));
      });
  }

  checkAuth();
})();
