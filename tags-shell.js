/* ==========================================================================
   TAGS v4.0 — Shared App Shell (Drawer, Auth Guard, Role Pills, Theme, View As)
   ========================================================================== */
(function (global) {
  "use strict";

  const TAGS_CONFIG = {
    version: "v4.0",
    logoPath: "assets/tags-logo-blank.png",
    // Adjust sessionKeys if your index.html stores the session under a different key
    sessionKeys: ["tags_v4_member", "tags_session", "tagsUser", "tags_user"],
    themeKey: "tags_theme",
    viewAsKey: "tags_view_as",
    routes: {
      login: "index.html",
      docket: "docket.html",
      calendar: "calendar.html",
      member: "member.html",
      admin: "admin.html"
    }
  };

  function getSession() {
    for (const key of TAGS_CONFIG.sessionKeys) {
      const raw = localStorage.getItem(key) || sessionStorage.getItem(key);
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw);
        if (parsed && (parsed.employee_id || parsed.member_id || parsed.id || parsed.role)) {
          return parsed;
        }
      } catch (_) {}
    }
    return null;
  }

  function clearSession() {
    for (const key of TAGS_CONFIG.sessionKeys) {
      localStorage.removeItem(key);
      sessionStorage.removeItem(key);
    }
    sessionStorage.removeItem(TAGS_CONFIG.viewAsKey);
  }

  function normalizeRole(rawRole) {
    const r = String(rawRole || "member").toLowerCase().trim();
    if (r === "platform_owner" || r === "local_admin" || r === "system_admin" || r === "super_admin" || r === "developer" || r === "admin") return "system_admin";
    if (r === "ba" || r === "business_agent") return "ba";
    if (r === "building_admin" || r === "chief_steward" || r === "steward") return "steward";
    return "member";
  }

  function getEffectiveRole(session) {
    const actual = normalizeRole(session?.role);
    if (actual === "system_admin") {
      const override = sessionStorage.getItem(TAGS_CONFIG.viewAsKey);
      if (override === "steward" || override === "member" || override === "system_admin") {
        return override;
      }
    }
    return actual;
  }

  function getRoleMeta(effectiveRole) {
    switch (effectiveRole) {
      case "system_admin":
        return { label: "ADMIN", cls: "role-admin", isStaff: true };
      case "ba":
        return { label: "BA", cls: "role-ba", isStaff: true };
      case "steward":
        // building_admin & steward both render crimson STEWARD pill
        return { label: "STEWARD", cls: "role-steward", isStaff: true };
      default:
        return { label: "", cls: "role-member", isStaff: false };
    }
  }

  function getHomeRoute(session) {
    const role = getEffectiveRole(session);
    return role === "member" ? TAGS_CONFIG.routes.member : TAGS_CONFIG.routes.docket;
  }

  /* --- Theme (Day / Night) --- */
  function applyTheme(mode) {
    const resolved =
      mode ||
      localStorage.getItem(TAGS_CONFIG.themeKey) ||
      (window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
    document.documentElement.setAttribute("data-theme", resolved);
    localStorage.setItem(TAGS_CONFIG.themeKey, resolved);
    return resolved;
  }

  function toggleTheme() {
    const current = document.documentElement.getAttribute("data-theme") || "dark";
    const next = current === "light" ? "dark" : "light";
    applyTheme(next);
    const btn = document.getElementById("tagsThemeToggleBtn");
    if (btn) btn.textContent = next === "light" ? "🌙 Night Mode" : "☀️ Day Mode";
  }

  /* --- Auth Guards --- */
  function redirectIfLoggedIn() {
    const session = getSession();
    if (!session) return false;
    // Allow explicit ?logout=1 or ?claim= / ?approve= flows to stay on index.html
    const params = new URLSearchParams(window.location.search);
    if (params.has("claim") || params.has("approve") || params.has("setup")) return false;
    if (params.get("logout") === "1") {
      clearSession();
      return false;
    }
    window.location.replace(getHomeRoute(session));
    return true;
  }

  function requireAuth(options = {}) {
    const session = getSession();
    if (!session) {
      window.location.replace(TAGS_CONFIG.routes.login);
      return null;
    }
    const effective = getEffectiveRole(session);
    if (options.staffOnly && effective === "member") {
      window.location.replace(TAGS_CONFIG.routes.member);
      return null;
    }
    return session;
  }

  /* --- Render Shared Top Bar + Top-Left Drawer --- */
  function mountShell(options = {}) {
    applyTheme();
    const session = getSession();
    if (!session) return null;

    const actualRole = normalizeRole(session.role);
    const effectiveRole = getEffectiveRole(session);
    const roleMeta = getRoleMeta(effectiveRole);
    const pageTitle = options.title || "TAGS";
    const activePage = options.activePage || "";
    const displayName =
      session.full_name ||
      [session.first_name, session.last_name].filter(Boolean).join(" ") ||
      session.employee_id ||
      "Member";
    const buildingLabel = session.building_name || session.building_code || "";

    const navLinks = [];
    if (roleMeta.isStaff) {
      navLinks.push({ id: "docket", label: "📋 Steward Docket", href: TAGS_CONFIG.routes.docket });
    }
    navLinks.push({ id: "calendar", label: "📅 Calendar & Hearings", href: TAGS_CONFIG.routes.calendar });
    if (actualRole === "system_admin" || effectiveRole === "member") {
      navLinks.push({ id: "member", label: "🪪 Member Portal", href: TAGS_CONFIG.routes.member });
    }
    if (actualRole === "system_admin" || actualRole === "ba") {
      navLinks.push({ id: "admin", label: "🛡️ Admin / BA Console", href: TAGS_CONFIG.routes.admin });
    }

    const viewAsHtml =
      actualRole === "system_admin"
        ? `
          <div class="tags-drawer-section">
            <div class="tags-drawer-label">View As (Preview Mode)</div>
            <div class="tags-viewas-bar">
              <button type="button" class="tags-viewas-btn ${effectiveRole === "system_admin" ? "active" : ""}" data-viewas="system_admin">Admin</button>
              <button type="button" class="tags-viewas-btn ${effectiveRole === "steward" ? "active" : ""}" data-viewas="steward">Steward</button>
              <button type="button" class="tags-viewas-btn ${effectiveRole === "member" ? "active" : ""}" data-viewas="member">Member</button>
            </div>
          </div>`
        : "";

    const isLight = document.documentElement.getAttribute("data-theme") === "light";

        if (!document.getElementById("stamp-grunge")) {
      document.body.insertAdjacentHTML(
        "afterbegin",
        `<svg width="0" height="0" style="position:absolute;pointer-events:none;" aria-hidden="true">
          <defs>
            <filter id="stamp-grunge" x="-15%" y="-15%" width="130%" height="130%">
              <feTurbulence type="fractalNoise" baseFrequency="0.14" numOctaves="3" seed="7" result="noise" />
              <feColorMatrix type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 10 -6.8" in="noise" result="specks" />
              <feComposite in="SourceGraphic" in2="specks" operator="out" result="distressed" />
              <feDropShadow dx="0" dy="1.5" stdDeviation="1.4" flood-color="#000000" flood-opacity="0.75" />
            </filter>
          </defs>
        </svg>`
      );
    }

     
     const shellHtml = `
      <header class="tags-topbar">
        <div class="tags-topbar-left">
          <button type="button" id="tagsMenuBtn" class="tags-menu-btn" aria-label="Open menu">☰</button>
          <img class="tags-topbar-logo" src="${TAGS_CONFIG.logoPath}" alt="TAGS" />
          <span class="tags-topbar-title">${pageTitle}</span>
          ${roleMeta.label ? `<span class="tags-role-pill ${roleMeta.cls}">${roleMeta.label}</span>` : ""}
        </div>
        <div id="tagsTopbarRight" class="tags-topbar-right"></div>
      </header>

      <div id="tagsDrawerBackdrop" class="tags-drawer-backdrop"></div>
      <aside id="tagsDrawer" class="tags-drawer" aria-label="App navigation">
        <div class="tags-drawer-head">
          <div class="tags-badge-wrap">
            <img src="${TAGS_CONFIG.logoPath}" alt="TAGS Badge" />
            <span class="tags-badge-version">${TAGS_CONFIG.version}</span>
            ${roleMeta.label ? `<span class="tags-badge-stamp ${roleMeta.cls}">${roleMeta.label}</span>` : ""}
          </div>
          <div class="tags-drawer-user">${displayName}</div>
          ${buildingLabel ? `<div class="tags-drawer-sub">${buildingLabel}</div>` : ""}
        </div>

        ${viewAsHtml}

        <nav class="tags-drawer-nav">
          ${navLinks
            .map(
              (link) =>
                `<a class="tags-drawer-link ${activePage === link.id ? "active" : ""}" href="${link.href}">${link.label}</a>`
            )
            .join("")}
        </nav>

        <div class="tags-drawer-foot">
          <div class="tags-btn-row">
            <button type="button" id="tagsThemeToggleBtn" class="tags-shell-btn">
              ${isLight ? "🌙 Night Mode" : "☀️ Day Mode"}
            </button>
            <button type="button" id="tagsLogoutBtn" class="tags-shell-btn danger">Log Out</button>
          </div>
        </div>
      </aside>
    `;

    const mountTarget = options.mountId
      ? document.getElementById(options.mountId)
      : document.body;

    if (mountTarget === document.body) {
      document.body.insertAdjacentHTML("afterbegin", shellHtml);
    } else if (mountTarget) {
      mountTarget.innerHTML = shellHtml;
    }

    const drawer = document.getElementById("tagsDrawer");
    const backdrop = document.getElementById("tagsDrawerBackdrop");
    const openDrawer = () => {
      drawer?.classList.add("open");
      backdrop?.classList.add("open");
    };
    const closeDrawer = () => {
      drawer?.classList.remove("open");
      backdrop?.classList.remove("open");
    };

    document.getElementById("tagsMenuBtn")?.addEventListener("click", openDrawer);
    backdrop?.addEventListener("click", closeDrawer);
    document.getElementById("tagsThemeToggleBtn")?.addEventListener("click", toggleTheme);
    document.getElementById("tagsLogoutBtn")?.addEventListener("click", () => {
      clearSession();
      window.location.replace(TAGS_CONFIG.routes.login);
    });

    document.querySelectorAll(".tags-viewas-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        sessionStorage.setItem(TAGS_CONFIG.viewAsKey, btn.dataset.viewas);
        window.location.reload();
      });
    });

    return { session, actualRole, effectiveRole, roleMeta };
  }

  global.TAGS_CONFIG = TAGS_CONFIG;
  global.TAGS_SHELL = {
    getSession,
    clearSession,
    normalizeRole,
    getEffectiveRole,
    getRoleMeta,
    applyTheme,
    toggleTheme,
    redirectIfLoggedIn,
    requireAuth,
    mountShell
  };
})(window);
