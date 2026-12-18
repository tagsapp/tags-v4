/* ==========================================================================
   TAGS v4.0 — Standalone Live Print Preview & Column Layout Engine
   Drop-in module for docket.html (zero HTML changes required)
   ========================================================================== */
(function (global) {
  "use strict";

  const WIDTHS_KEY = "tags_v4_print_col_widths";
  const DEFAULT_WEIGHTS = {
    row_num: 4,
    driver: 14,
    tracking_id: 9,
    file_date: 8,
    viol_date: 8,
    type_sub: 13,
    article: 7,
    supervisor: 10,
    summary: 16,
    steward: 8,
    claimed: 8,
    paid: 8,
    status_notes: 22,
  };

  let customWidths = loadSavedWidths();
  let selectedColKey = null;
  let currentScale = 1;
  let initialized = false;

  function loadSavedWidths() {
    try {
      const raw = localStorage.getItem(WIDTHS_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }

  function saveWidths() {
    try {
      localStorage.setItem(WIDTHS_KEY, JSON.stringify(customWidths));
    } catch (_) {}
  }

  function injectStyles() {
    if (document.getElementById("pb-styles")) return;
    const style = document.createElement("style");
    style.id = "pb-styles";
    style.textContent = `
      #export-setup-overlay .custom-modal.pb-expanded {
        max-width: 920px;
      }

      /* Hide the original duplicate column checkbox grid */
      #export-col-list.pb-hidden-orig,
      .pb-hidden-orig {
        display: none !important;
      }

      .pb-wrap {
        margin-top: 10px;
        border: 1px solid var(--border);
        border-radius: 10px;
        background: var(--bg-input);
        padding: 10px;
      }

      .pb-toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
        margin-bottom: 8px;
      }

      .pb-title {
        font-size: 11px;
        font-weight: 800;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--text-muted);
      }

      .pb-hint {
        font-size: 11px;
        color: var(--accent);
        font-weight: 600;
      }

      .pb-pill-bar {
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
        margin-bottom: 8px;
      }

      .pb-col-pill {
        padding: 4px 8px;
        border-radius: 999px;
        font-size: 11px;
        font-weight: 700;
        border: 1px solid var(--border);
        background: var(--bg-subtle);
        color: var(--text-muted);
        cursor: pointer;
        user-select: none;
      }
      .pb-col-pill.active {
        background: var(--accent-soft);
        border-color: var(--accent);
        color: var(--accent);
      }

      /* Tap-to-nudge width bar for mobile & quick tweaks */
      .pb-nudge-bar {
        display: none;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 6px;
        padding: 7px 9px;
        margin-bottom: 8px;
        border-radius: 8px;
        background: var(--bg-card);
        border: 1px solid var(--accent);
      }
      .pb-nudge-bar.open {
        display: flex;
      }
      .pb-nudge-name {
        font-size: 12px;
        font-weight: 800;
        color: var(--text-main);
      }
      .pb-nudge-pct {
        font-size: 11px;
        font-weight: 700;
        color: var(--accent);
        margin-left: 4px;
      }
      .pb-nudge-btns {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 4px;
      }
      .pb-nudge-btn {
        padding: 4px 8px;
        border-radius: 6px;
        border: 1px solid var(--border);
        background: var(--bg-subtle);
        color: var(--text-main);
        font-size: 11px;
        font-weight: 700;
        cursor: pointer;
      }
      .pb-nudge-btn:active {
        transform: scale(0.96);
      }
      .pb-nudge-btn.danger {
        color: var(--danger);
        border-color: rgba(239, 68, 68, 0.4);
        background: var(--danger-soft);
      }

      /* Auto-scaled full-sheet stage */
      .pb-stage {
        width: 100%;
        background: #334155;
        border-radius: 8px;
        padding: 10px;
        display: flex;
        justify-content: center;
        overflow: hidden;
      }

      .pb-paper-sizer {
        position: relative;
        flex-shrink: 0;
      }

      .pb-paper {
        position: absolute;
        top: 0;
        left: 0;
        background: #ffffff;
        color: #000000;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
        padding: 18px;
        border-radius: 3px;
        width: 820px;
        transform-origin: top left;
      }
      .pb-paper.is-portrait {
        width: 600px;
      }

      .pb-paper-header {
        text-align: center;
        font-weight: 800;
        font-size: 14px;
        margin-bottom: 2px;
      }
      .pb-paper-meta {
        text-align: center;
        font-size: 10.5px;
        color: #334155;
        margin-bottom: 8px;
      }
      .pb-paper-footer {
        text-align: right;
        font-size: 10px;
        color: #475569;
        margin-top: 8px;
      }

      .pb-table {
        width: 100%;
        border-collapse: collapse;
        table-layout: fixed;
        color: #000000;
      }

      .pb-table th,
      .pb-table td {
        border: 1px solid #000000;
        padding: 4px 5px;
        text-align: left;
        vertical-align: top;
        overflow: hidden;
        text-overflow: ellipsis;
        word-wrap: break-word;
      }

      .pb-table th {
        position: relative;
        background: #e2e8f0;
        font-weight: 800;
        text-transform: uppercase;
        font-size: 0.85em;
        user-select: none;
        cursor: pointer;
        transition: background-color 0.12s;
      }
      .pb-table th.pb-col-selected {
        background: #bae6fd;
        box-shadow: inset 0 0 0 2px #0284c7;
      }

      .pb-resizer {
        position: absolute;
        top: 0;
        right: -5px;
        width: 10px;
        height: 100%;
        cursor: col-resize;
        z-index: 5;
        touch-action: none;
      }
      .pb-resizer::after {
        content: "";
        position: absolute;
        top: 2px;
        bottom: 2px;
        left: 4px;
        width: 2px;
        background: rgba(2, 132, 199, 0.45);
        border-radius: 2px;
      }
      .pb-resizer:hover::after,
      .pb-resizer.dragging::after {
        background: #0284c7;
        width: 3px;
      }

      .pb-more-note {
        text-align: center;
        font-size: 10.5px;
        color: #64748b;
        font-style: italic;
        padding: 6px;
      }

      @media print {
        .print-table {
          table-layout: fixed !important;
        }
      }
    `;
    document.head.appendChild(style);
  }

  function getNormalizedWidths(cols) {
    const raw = cols.map((c) => {
      const saved = Number(customWidths[c.key]);
      if (Number.isFinite(saved) && saved >= 3) return saved;
      return DEFAULT_WEIGHTS[c.key] || 10;
    });
    const total = raw.reduce((a, b) => a + b, 0) || 100;
    const map = {};
    cols.forEach((c, idx) => {
      map[c.key] = (raw[idx] / total) * 100;
    });
    return map;
  }

  function resetColumnWidths() {
    customWidths = {};
    selectedColKey = null;
    saveWidths();
    renderLivePreview();
  }

  function toggleColumnByKey(colKey) {
    const chk = document.querySelector(`.exp-col-chk[value="${colKey}"]`);
    if (!chk) return;
    const checkedCount = document.querySelectorAll(".exp-col-chk:checked").length;
    if (chk.checked && checkedCount <= 1) return;
    chk.checked = !chk.checked;
    if (!chk.checked && selectedColKey === colKey) selectedColKey = null;
    renderLivePreview();
  }

  function nudgeSelectedColumn(mode) {
    if (!selectedColKey || typeof global.getSelectedExportRows !== "function") return;
    const { cols } = global.getSelectedExportRows();
    const widths = getNormalizedWidths(cols);

    // Seed all visible columns so nudging stays proportional
    cols.forEach((c) => {
      customWidths[c.key] = widths[c.key];
    });

    const cur = customWidths[selectedColKey] || 10;
    if (mode === "minus") {
      customWidths[selectedColKey] = Math.max(4, cur - 3.5);
    } else if (mode === "plus") {
      customWidths[selectedColKey] = Math.min(48, cur + 3.5);
    } else if (mode === "narrow") {
      customWidths[selectedColKey] = 6;
    } else if (mode === "med") {
      customWidths[selectedColKey] = 13;
    } else if (mode === "wide") {
      customWidths[selectedColKey] = 24;
    }

    saveWidths();
    renderLivePreview();
  }

  function mountPreviewUI() {
    const modal = document.querySelector("#export-setup-overlay .custom-modal");
    if (!modal || document.getElementById("pb-preview-wrap")) return;

    modal.classList.add("pb-expanded");

    // Hide original checkbox grid + its heading label
    const origGrid = document.getElementById("export-col-list");
    if (origGrid) {
      origGrid.classList.add("pb-hidden-orig");
      if (origGrid.previousElementSibling?.classList.contains("input-label")) {
        origGrid.previousElementSibling.classList.add("pb-hidden-orig");
      }
    }

    const btnRow = modal.querySelector(".modal-btn-row");
    const wrap = document.createElement("div");
    wrap.id = "pb-preview-wrap";
    wrap.className = "pb-wrap";
    wrap.innerHTML = `
      <div class="pb-toolbar">
        <span class="pb-title">Columns &amp; Live Sheet Preview</span>
        <span class="pb-hint">Tap a column header to resize</span>
        <button type="button" class="mini-pill-btn" id="pb-reset-widths-btn">↺ Reset Widths</button>
      </div>
      <div class="pb-pill-bar" id="pb-pill-bar"></div>
      <div class="pb-nudge-bar" id="pb-nudge-bar"></div>
      <div class="pb-stage" id="pb-stage">
        <div class="pb-paper-sizer" id="pb-paper-sizer">
          <div class="pb-paper" id="pb-paper"></div>
        </div>
      </div>
    `;
    modal.insertBefore(wrap, btnRow);

    document.getElementById("pb-reset-widths-btn")?.addEventListener("click", resetColumnWidths);

    ["exp-orientation", "exp-fontsize", "exp-inc-header", "exp-inc-footer"].forEach((id) => {
      document.getElementById(id)?.addEventListener("change", renderLivePreview);
    });
    document.querySelectorAll(".exp-col-chk").forEach((chk) => {
      chk.addEventListener("change", renderLivePreview);
    });

    window.addEventListener("resize", fitPaperToStage);
  }

  function renderPillBar() {
    const bar = document.getElementById("pb-pill-bar");
    if (!bar) return;
    const chks = Array.from(document.querySelectorAll(".exp-col-chk"));
    bar.innerHTML = chks
      .map((chk) => {
        const label = chk.parentElement?.textContent?.trim() || chk.value;
        return `<button type="button" class="pb-col-pill ${chk.checked ? "active" : ""}" data-col="${chk.value}">${chk.checked ? "✓ " : "+ "}${label}</button>`;
      })
      .join("");

    bar.querySelectorAll(".pb-col-pill").forEach((btn) => {
      btn.addEventListener("click", () => toggleColumnByKey(btn.dataset.col));
    });
  }

  function renderNudgeBar(cols, widths) {
    const bar = document.getElementById("pb-nudge-bar");
    if (!bar) return;
    const activeCol = cols.find((c) => c.key === selectedColKey);
    if (!activeCol) {
      bar.classList.remove("open");
      bar.innerHTML = "";
      return;
    }

    const esc = global.escapeHtml || ((s) => String(s ?? ""));
    const pct = Math.round(widths[activeCol.key] || 10);

    bar.classList.add("open");
    bar.innerHTML = `
      <div>
        <span class="pb-nudge-name">${esc(activeCol.label)}</span>
        <span class="pb-nudge-pct">${pct}%</span>
      </div>
      <div class="pb-nudge-btns">
        <button type="button" class="pb-nudge-btn" data-act="minus">−</button>
        <button type="button" class="pb-nudge-btn" data-act="plus">+</button>
        <button type="button" class="pb-nudge-btn" data-act="narrow">Narrow</button>
        <button type="button" class="pb-nudge-btn" data-act="med">Med</button>
        <button type="button" class="pb-nudge-btn" data-act="wide">Wide</button>
        <button type="button" class="pb-nudge-btn danger" data-act="hide">Hide</button>
      </div>
    `;

    bar.querySelectorAll(".pb-nudge-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const act = btn.dataset.act;
        if (act === "hide") {
          toggleColumnByKey(selectedColKey);
        } else {
          nudgeSelectedColumn(act);
        }
      });
    });
  }

  function fitPaperToStage() {
    const stage = document.getElementById("pb-stage");
    const sizer = document.getElementById("pb-paper-sizer");
    const paper = document.getElementById("pb-paper");
    if (!stage || !sizer || !paper) return;

    const availableW = Math.max(220, stage.clientWidth - 20);
    const logicalW = paper.classList.contains("is-portrait") ? 600 : 820;
    currentScale = Math.min(1, availableW / logicalW);

    paper.style.transform = `scale(${currentScale})`;
    const scaledW = Math.round(logicalW * currentScale);
    const scaledH = Math.ceil(paper.offsetHeight * currentScale);
    sizer.style.width = `${scaledW}px`;
    sizer.style.height = `${scaledH}px`;
  }

  function renderLivePreview() {
    mountPreviewUI();
    renderPillBar();

    const paper = document.getElementById("pb-paper");
    if (!paper || typeof global.getSelectedExportRows !== "function") return;

    const { cols, rows } = global.getSelectedExportRows();
    const ori = document.getElementById("exp-orientation")?.value || "landscape";
    const fontSize = document.getElementById("exp-fontsize")?.value || "11px";
    const incHeader = document.getElementById("exp-inc-header")?.checked ?? true;
    const incFooter = document.getElementById("exp-inc-footer")?.checked ?? true;
    const widths = getNormalizedWidths(cols);

    if (selectedColKey && !cols.some((c) => c.key === selectedColKey)) {
      selectedColKey = null;
    }
    renderNudgeBar(cols, widths);

    paper.classList.toggle("is-portrait", ori === "portrait");

    const previewRows = rows.slice(0, 7);
    const esc = global.escapeHtml || ((s) => String(s ?? ""));
    const headerHtml = incHeader
      ? `<div class="pb-paper-header">Local 710 Grievance Docket — Preview</div>
         <div class="pb-paper-meta">${ori.toUpperCase()} • ${rows.length} Case${rows.length === 1 ? "" : "s"}</div>`
      : "";
    const footerHtml = incFooter
      ? `<div class="pb-paper-footer">Total Rows: ${rows.length} • TAGS ${global.TAGS_CONFIG?.version || "v4.0"}</div>`
      : "";

    const colgroupHtml = `<colgroup>${cols
      .map((c) => `<col data-col-key="${c.key}" style="width:${widths[c.key].toFixed(2)}%;" />`)
      .join("")}</colgroup>`;

    const thHtml = cols
      .map((c, idx) => {
        const resizer =
          idx < cols.length - 1
            ? `<span class="pb-resizer" data-left="${c.key}" data-right="${cols[idx + 1].key}" title="Drag to resize"></span>`
            : "";
        const selCls = selectedColKey === c.key ? "pb-col-selected" : "";
        return `<th class="${selCls}" data-col-key="${c.key}"><span>${esc(c.label)}</span>${resizer}</th>`;
      })
      .join("");

    const tbodyHtml = previewRows
      .map((r) => `<tr>${r.map((cell) => `<td>${esc(cell)}</td>`).join("")}</tr>`)
      .join("");

    const moreHtml =
      rows.length > previewRows.length
        ? `<div class="pb-more-note">… + ${rows.length - previewRows.length} more row${rows.length - previewRows.length === 1 ? "" : "s"} included when printed</div>`
        : "";

    paper.innerHTML = `
      ${headerHtml}
      <table class="pb-table" style="font-size:${fontSize};">
        ${colgroupHtml}
        <thead><tr>${thHtml}</tr></thead>
        <tbody>${tbodyHtml}</tbody>
      </table>
      ${moreHtml}
      ${footerHtml}
    `;

    // Tap column header to open/switch the nudge bar
    paper.querySelectorAll("th[data-col-key]").forEach((th) => {
      th.addEventListener("click", () => {
        const key = th.dataset.colKey;
        selectedColKey = selectedColKey === key ? null : key;
        renderLivePreview();
      });
    });

    // Desktop / tablet drag-to-resize dividers (scale-compensated)
    paper.querySelectorAll(".pb-resizer").forEach((handle) => {
      handle.addEventListener("click", (e) => e.stopPropagation());
      handle.addEventListener("pointerdown", (e) => startColumnDrag(e, handle, cols, widths));
    });

    requestAnimationFrame(fitPaperToStage);
  }

  function startColumnDrag(e, handle, cols, currentWidths) {
    e.preventDefault();
    e.stopPropagation();
    const table = handle.closest("table");
    if (!table) return;

    const leftKey = handle.dataset.left;
    const rightKey = handle.dataset.right;
    const logicalTableW = (table.getBoundingClientRect().width / (currentScale || 1)) || 600;
    const startX = e.clientX;
    const startLeftPct = currentWidths[leftKey];
    const startRightPct = currentWidths[rightKey];
    const pairTotal = startLeftPct + startRightPct;
    const minPct = 4;

    cols.forEach((c) => {
      customWidths[c.key] = currentWidths[c.key];
    });

    handle.classList.add("dragging");
    handle.setPointerCapture?.(e.pointerId);

    const leftColEl = table.querySelector(`col[data-col-key="${leftKey}"]`);
    const rightColEl = table.querySelector(`col[data-col-key="${rightKey}"]`);

    const onMove = (ev) => {
      const logicalDelta = (ev.clientX - startX) / (currentScale || 1);
      const deltaPct = (logicalDelta / logicalTableW) * 100;
      const nextLeft = Math.max(minPct, Math.min(pairTotal - minPct, startLeftPct + deltaPct));
      const nextRight = pairTotal - nextLeft;

      customWidths[leftKey] = nextLeft;
      customWidths[rightKey] = nextRight;

      if (leftColEl) leftColEl.style.width = `${nextLeft.toFixed(2)}%`;
      if (rightColEl) rightColEl.style.width = `${nextRight.toFixed(2)}%`;
    };

    const onUp = () => {
      handle.classList.remove("dragging");
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      saveWidths();
      fitPaperToStage();
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function patchDocketExportFunctions() {
    if (initialized) return;
    initialized = true;
    injectStyles();

    if (typeof global.openExportSetupModal === "function") {
      const origOpen = global.openExportSetupModal;
      global.openExportSetupModal = function (...args) {
        origOpen.apply(this, args);
        renderLivePreview();
      };
    }

    if (typeof global.applyExportPreset === "function") {
      const origPreset = global.applyExportPreset;
      global.applyExportPreset = function (...args) {
        origPreset.apply(this, args);
        renderLivePreview();
      };
    }

    if (typeof global.loadCustomPreset === "function") {
      const origLoad = global.loadCustomPreset;
      global.loadCustomPreset = function (...args) {
        origLoad.apply(this, args);
        customWidths = loadSavedWidths();
        renderLivePreview();
      };
    }

    if (typeof global.runConfiguredExport === "function") {
      const origRun = global.runConfiguredExport;
      global.runConfiguredExport = function (format) {
        if (format !== "print") {
          return origRun.apply(this, arguments);
        }

        global.updatePrintPageRule?.();
        const { cols, rows } = global.getSelectedExportRows();
        const widths = getNormalizedWidths(cols);
        const incHeader = document.getElementById("exp-inc-header")?.checked ?? true;
        const incFooter = document.getElementById("exp-inc-footer")?.checked ?? true;
        const fontSize = document.getElementById("exp-fontsize")?.value || "11px";
        const esc = global.escapeHtml || ((s) => String(s ?? ""));
        const nextLocalLabel =
          global.nextLocalHearingObj && typeof global.formatToUsDate === "function"
            ? global.formatToUsDate(global.nextLocalHearingObj.dateStr)
            : "TBD";

        global.closeExportSetupModal?.();

        const headerHtml = incHeader
          ? `<div class="print-header">Local 710 Grievance Docket — ${global.isArchiveView ? "Archive" : "Active Board"}</div>
             <div class="print-meta">Generated: ${new Date().toLocaleString("en-US")} | Next Local: ${esc(nextLocalLabel)} | Cases: ${rows.length}</div>`
          : "";
        const footerHtml = incFooter
          ? `<div class="print-footer-note">Total Rows: ${rows.length} • TAGS ${global.TAGS_CONFIG?.version || "v4.0"}</div>`
          : "";

        const colgroupHtml = `<colgroup>${cols
          .map((c) => `<col style="width:${widths[c.key].toFixed(2)}%;" />`)
          .join("")}</colgroup>`;

        const tableHtml = `
          ${headerHtml}
          <table class="print-table" style="font-size:${fontSize};table-layout:fixed;">
            ${colgroupHtml}
            <thead>
              <tr>${cols.map((c) => `<th>${esc(c.label)}</th>`).join("")}</tr>
            </thead>
            <tbody>
              ${rows
                .map(
                  (r) =>
                    `<tr>${r
                      .map(
                        (cell, i) =>
                          `<td${cols[i]?.key === "status_notes" ? ' style="white-space:pre-wrap;line-height:1.3;"' : ""}>${esc(cell)}</td>`
                      )
                      .join("")}</tr>`
                )
                .join("")}
            </tbody>
          </table>
          ${footerHtml}`;

        const printSec = document.getElementById("print-section");
        if (printSec) printSec.innerHTML = tableHtml;
        window.print();
      };
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", patchDocketExportFunctions);
  } else {
    patchDocketExportFunctions();
  }

  global.TAGSPrintBuilder = {
    renderLivePreview,
    resetColumnWidths,
  };
})(window);
