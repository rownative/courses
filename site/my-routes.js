/**
 * My courses (my-routes.html): list, share, download, submit and delete built courses, choose
 * which go to CrewNerd, and time a row on one (yours, or one shared with you by link).
 */
(function () {
  "use strict";

  const API_BASE = (typeof window.ROWNATIVE_API !== "undefined" && window.ROWNATIVE_API) ? window.ROWNATIVE_API : "/api";
  const statusEl = document.getElementById("routes-status");
  const listEl = document.getElementById("routes");
  const appendDev = window.rownativeAppendToHref || ((h) => h);
  const T = window.CourseTiming;

  const fmtLen = (m) => (m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`);

  function el(tag, attrs, children) {
    const e = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([k, v]) => {
      if (k === "text") e.textContent = v;
      else if (k === "class") e.className = v;
      else e.setAttribute(k, v);
    });
    (children || []).forEach((c) => e.appendChild(typeof c === "string" ? document.createTextNode(c) : c));
    return e;
  }

  /** Absolute public URL of a course, as other apps read it. */
  function publicUrl(id, ext) {
    const base = API_BASE.startsWith("http") ? API_BASE : location.origin + API_BASE;
    return `${base}/routes/${encodeURIComponent(id)}${ext || ""}`;
  }

  async function api(path, opts) {
    const res = await fetch(API_BASE + path, Object.assign({ credentials: "include" }, opts || {}));
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { status: res.status });
    return data;
  }

  function setStatus(t, isError) {
    statusEl.textContent = t || "";
    statusEl.className = t ? (isError ? "builder-result error" : "builder-result") : "";
  }

  const SHARING_NOTE = {
    private: "only you can see it",
    link: "anyone with the link can open it",
    public: "listed on the map and in search for everyone",
  };

  function row(route) {
    const c = route.course;
    const vis = el("select", { "aria-label": `Who can see ${c.name}` });
    [["private", "Only me"], ["link", "Anyone with the link"], ["public", "Everyone (listed on the map)"]].forEach(([v, t]) => vis.appendChild(el("option", { value: v, text: t })));
    if (route.visibility === "submitted") {
      vis.appendChild(el("option", { value: "submitted", text: "Submitted to the library" }));
      vis.disabled = true;
    }
    vis.value = route.visibility;
    vis.addEventListener("change", async () => {
      try {
        await api(`/me/routes/${encodeURIComponent(route.id)}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ visibility: vis.value }),
        });
        route.visibility = vis.value;
        render(current);
        setStatus(`${c.name}: ${SHARING_NOTE[vis.value] || "only you can see it"}.`);
      } catch (e) {
        setStatus(`Could not change who can see it: ${e.message}`, true);
      }
    });

    const shareCell = [vis];
    if (route.visibility !== "private") {
      shareCell.push(el("a", { class: "route-link", href: publicUrl(route.id), target: "_blank", rel: "noopener", text: publicUrl(route.id) }));
    }
    if (route.prUrl) shareCell.push(el("a", { class: "route-link", href: route.prUrl, target: "_blank", rel: "noopener", text: "Library pull request" }));

    const crewnerd = el("input", { type: "checkbox", "aria-label": `${c.name} in CrewNerd` });
    crewnerd.checked = route.inCrewnerd !== false;
    crewnerd.addEventListener("change", async () => {
      try {
        await api(`/me/routes/${encodeURIComponent(route.id)}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ inCrewnerd: crewnerd.checked }),
        });
        route.inCrewnerd = crewnerd.checked;
        setStatus(`${c.name} ${crewnerd.checked ? "goes" : "no longer goes"} to CrewNerd with your liked courses.`);
      } catch (e) {
        crewnerd.checked = !crewnerd.checked;
        setStatus(`Could not change the CrewNerd setting: ${e.message}`, true);
      }
    });
    shareCell.push(el("label", { class: "route-crewnerd" }, [crewnerd, " In CrewNerd"]));

    const actions = [];
    const timeBtn = el("button", { type: "button", class: "btn", text: "Calculate my time" });
    timeBtn.addEventListener("click", () => openTimeDialog(route.id, c.name));
    actions.push(timeBtn);
    actions.push(el("a", { class: "btn btn-secondary", href: appendDev(`index.html#course-${encodeURIComponent(route.id)}`), text: "Map" }));
    if (route.visibility !== "submitted") {
      actions.push(el("a", { class: "btn btn-secondary", href: appendDev(`create.html?id=${encodeURIComponent(route.id)}`), text: "Edit" }));
    }
    ["json", "kml", "gpx"].forEach((ext) => {
      actions.push(el("a", { class: "btn btn-secondary", href: publicUrl(route.id, ext === "json" ? "" : `.${ext}`), download: `${route.id}.${ext}`, text: ext.toUpperCase() }));
    });
    if (route.visibility !== "submitted") {
      const submit = el("button", { type: "button", class: "btn", text: "Submit to library" });
      submit.addEventListener("click", async () => {
        if (!window.confirm(`Submit "${c.name}" to the public course library? A pull request is opened for review.`)) return;
        submit.disabled = true;
        try {
          const data = await api(`/me/routes/${encodeURIComponent(route.id)}/submit`, { method: "POST" });
          route.visibility = "submitted";
          route.prUrl = data.prUrl;
          render(current);
          setStatus(`${c.name} was submitted. Follow the pull request to see when it reaches the map.`);
        } catch (e) {
          submit.disabled = false;
          setStatus(`Not submitted: ${e.message}`, true);
        }
      });
      actions.push(submit);
    }
    // A submitted course can be deleted too: that removes your copy, the library PR stays.
    const del = el("button", { type: "button", class: "btn btn-secondary", text: "Delete" });
    del.addEventListener("click", async () => {
      const what = route.visibility === "submitted" ? `Delete your copy of "${c.name}"? Its library pull request stays open for review.` : `Delete "${c.name}"? This can't be undone.`;
      if (!window.confirm(what)) return;
      try {
        await api(`/me/routes/${encodeURIComponent(route.id)}`, { method: "DELETE" });
        current = current.filter((r) => r.id !== route.id);
        render(current);
        setStatus(`${c.name} was deleted. Times you saved on it stay in My times.`);
      } catch (e) {
        setStatus(`Not deleted: ${e.message}`, true);
      }
    });
    actions.push(del);

    return el("tr", { "data-route-id": route.id }, [
      el("td", {}, [el("strong", { text: c.name }), el("div", { text: `${c.country} · ${(c.polygons || []).length} gates` })]),
      el("td", { text: fmtLen(c.distance_m) }),
      el("td", {}, shareCell),
      el("td", { text: new Date(route.updatedAt || route.createdAt).toLocaleDateString() }),
      el("td", {}, actions),
    ]);
  }

  let current = [];
  function render(routes) {
    listEl.textContent = "";
    if (!routes.length) {
      listEl.appendChild(el("p", { class: "routes-empty" }, ["You haven't built a course yet. ", el("a", { href: appendDev("create.html"), text: "Create one" }), "."]));
      return;
    }
    const table = el("table", { class: "routes-table" }, [
      el("thead", {}, [el("tr", {}, ["Course", "Length", "Sharing", "Updated", ""].map((h) => el("th", { text: h })))]),
      el("tbody", {}, routes.map(row)),
    ]);
    listEl.appendChild(table);
  }

  // ── Calculate my time ────────────────────────────────────────────────────────
  const dlg = {
    root: document.getElementById("time-dialog"), title: document.getElementById("time-dialog-title"),
    activity: document.getElementById("time-activity"), result: document.getElementById("time-result"),
    calc: document.getElementById("time-calc"), save: document.getElementById("time-save"), close: document.getElementById("time-close"),
  };
  let timing = null; // { courseId, result }

  async function openTimeDialog(courseId, name) {
    timing = { courseId, result: null };
    dlg.title.textContent = `Calculate my time on ${name}`;
    dlg.result.textContent = "";
    dlg.save.classList.add("hidden");
    dlg.calc.disabled = true;
    dlg.activity.textContent = "";
    dlg.activity.appendChild(el("option", { value: "", text: "Loading…" }));
    dlg.root.showModal();
    try {
      const { activities } = await api("/me/activities");
      dlg.activity.textContent = "";
      dlg.activity.appendChild(el("option", { value: "", text: (activities || []).length ? "Select a workout…" : "No on-the-water rows in the last month" }));
      for (const a of activities || []) {
        const date = a.start_date_local ? a.start_date_local.slice(0, 10) : "";
        const opt = el("option", { value: a.id, text: date ? `${date} — ${a.name || "Untitled"}` : a.name || "Untitled" });
        opt.dataset.date = date;
        opt.dataset.name = a.name || "";
        dlg.activity.appendChild(opt);
      }
      dlg.calc.disabled = false;
    } catch (e) {
      dlg.result.textContent = `Could not load your workouts: ${e.message}`;
    }
  }

  async function postJson(url, body) {
    const res = await fetch(url, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || res.statusText);
    return data;
  }

  dlg.calc.addEventListener("click", async () => {
    const activityId = dlg.activity.value;
    if (!activityId || !timing) return;
    dlg.calc.disabled = true;
    dlg.result.textContent = "Calculating…";
    dlg.save.classList.add("hidden");
    try {
      const data = await postJson(T.timingUrls(API_BASE, timing.courseId).calculate, { activityId });
      timing.result = data;
      if (data.valid) {
        dlg.result.textContent = `Time: ${T.formatTime(data.timeS)}`;
        dlg.save.classList.remove("hidden");
      } else {
        const missed = data.gateDiagnostics && data.gateDiagnostics.gates ? data.gateDiagnostics.gates.filter((g) => !g.passed).map((g) => g.name) : [];
        dlg.result.textContent = data.gateDiagnostics && data.gateDiagnostics.reason === "no_gates"
          ? "This row doesn't pass any of the course's gates."
          : `This row didn't pass every gate in order${missed.length ? ` (missed: ${missed.join(", ")})` : ""}.`;
      }
    } catch (e) {
      dlg.result.textContent = `Could not calculate: ${e.message}`;
    } finally {
      dlg.calc.disabled = false;
    }
  });

  dlg.save.addEventListener("click", async () => {
    const r = timing && timing.result;
    if (!r || !r.valid) return;
    const opt = dlg.activity.options[dlg.activity.selectedIndex];
    dlg.save.disabled = true;
    try {
      await postJson(T.timingUrls(API_BASE, timing.courseId).save, {
        activityId: dlg.activity.value, timeS: r.timeS, distanceM: r.distanceM, validationNote: r.validationNote || "",
        workoutDate: (opt && opt.dataset.date) || undefined, workoutName: (opt && opt.dataset.name) || undefined,
      });
      dlg.result.textContent = `Saved ${T.formatTime(r.timeS)}. It's in My times.`;
      dlg.save.classList.add("hidden");
    } catch (e) {
      dlg.result.textContent = `Not saved: ${e.message}`;
    } finally {
      dlg.save.disabled = false;
    }
  });

  dlg.close.addEventListener("click", () => dlg.root.close());

  const shared = document.getElementById("time-shared");
  shared.addEventListener("submit", (e) => {
    e.preventDefault();
    const id = T.routeIdFromInput(document.getElementById("time-shared-input").value);
    if (!id) { setStatus("Paste the course's link (…/api/routes/r-…) or its r-… id.", true); return; }
    setStatus("");
    openTimeDialog(id, "a shared course");
  });

  async function init() {
    let me = { athleteId: null };
    try { me = await api("/me"); } catch (e) { /* signed out */ }
    const signedIn = !!me.athleteId;
    document.getElementById("sign-in-link").classList.toggle("hidden", signedIn);
    document.getElementById("sign-out-link").classList.toggle("hidden", !signedIn);
    document.getElementById("my-times-link").classList.toggle("hidden", !signedIn);
    const ui = document.getElementById("user-info");
    ui.classList.toggle("hidden", !signedIn);
    ui.textContent = signedIn ? "Signed in" : "";
    if (!signedIn) {
      listEl.textContent = "";
      listEl.appendChild(el("p", { class: "routes-empty" }, [el("a", { href: "/oauth/authorize", text: "Sign in with intervals.icu" }), " to see the courses you built."]));
      return;
    }
    shared.classList.remove("hidden");
    try {
      const data = await api("/me/routes");
      current = data.routes || [];
      render(current);
    } catch (e) {
      setStatus(`Could not load your courses: ${e.message}`, true);
    }
  }

  init();
})();
