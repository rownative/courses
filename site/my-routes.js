/**
 * My courses (my-routes.html): list, share, download, submit and delete built courses.
 */
(function () {
  "use strict";

  const API_BASE = (typeof window.ROWNATIVE_API !== "undefined" && window.ROWNATIVE_API) ? window.ROWNATIVE_API : "/api";
  const statusEl = document.getElementById("routes-status");
  const listEl = document.getElementById("routes");
  const appendDev = window.rownativeAppendToHref || ((h) => h);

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

  function row(route) {
    const c = route.course;
    const vis = el("select", { "aria-label": `Who can see ${c.name}` });
    [["private", "Only me"], ["link", "Anyone with the link"]].forEach(([v, t]) => vis.appendChild(el("option", { value: v, text: t })));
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
        setStatus(`${c.name}: ${vis.value === "link" ? "anyone with the link can open it" : "only you can see it"}.`);
      } catch (e) {
        setStatus(`Could not change who can see it: ${e.message}`, true);
      }
    });

    const shareCell = [vis];
    if (route.visibility !== "private") {
      shareCell.push(el("a", { class: "route-link", href: publicUrl(route.id), target: "_blank", rel: "noopener", text: publicUrl(route.id) }));
    }
    if (route.prUrl) shareCell.push(el("a", { class: "route-link", href: route.prUrl, target: "_blank", rel: "noopener", text: "Library pull request" }));

    const actions = [];
    actions.push(el("a", { class: "btn", href: appendDev(`create.html?id=${encodeURIComponent(route.id)}`), text: "Edit" }));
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
      const del = el("button", { type: "button", class: "btn btn-secondary", text: "Delete" });
      del.addEventListener("click", async () => {
        if (!window.confirm(`Delete "${c.name}"? This can't be undone.`)) return;
        try {
          await api(`/me/routes/${encodeURIComponent(route.id)}`, { method: "DELETE" });
          current = current.filter((r) => r.id !== route.id);
          render(current);
          setStatus(`${c.name} was deleted.`);
        } catch (e) {
          setStatus(`Not deleted: ${e.message}`, true);
        }
      });
      actions.push(del);
    }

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
