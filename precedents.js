/* TAGS v4.0 — Two-Tier Precedent Library & In-Browser Black-Box PDF Redactor */
(function () {
  let ctx = null;
  let activeItem = null;
  let draftDocs = []; // [{ label, sourcePath, redactedPath, included }]
  let redactorState = null;

  function canPromoteLocal() {
    const role = String(ctx?.getCurrentMember?.()?.role || "").trim().toLowerCase();
    return ["ba", "business_agent", "admin", "super_admin", "superadmin"].includes(role);
  }

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /* PURE-JS MULTI-PAGE JPEG -> PDF BUILDER (PERMANENTLY FLATTENS REDACTIONS) */
  function buildPdfFromJpegPages(pages) {
    const enc = new TextEncoder();
    const chunks = [];
    let offset = 0;
    const offsets = [0]; // obj 0

    const pushBytes = (u8) => {
      chunks.push(u8);
      offset += u8.length;
    };
    const pushStr = (s) => pushBytes(enc.encode(s));

    pushStr("%PDF-1.4\n%\xFF\xFF\xFF\xFF\n");

    const pageObjNums = [];
    const totalObjs = 2 + pages.length * 3;
    // Obj 1: Catalog, Obj 2: Pages
    // For each page i:
    //   imgObj = 3 + i*3
    //   contentObj = 4 + i*3
    //   pageObj = 5 + i*3

    for (let i = 0; i < pages.length; i++) {
      pageObjNums.push(5 + i * 3);
    }

    // Obj 1: Catalog
    offsets[1] = offset;
    pushStr("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

    // Obj 2: Pages
    offsets[2] = offset;
    pushStr(
      `2 0 obj\n<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(" ")}] /Count ${pages.length} >>\nendobj\n`
    );

    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      const imgObj = 3 + i * 3;
      const contentObj = 4 + i * 3;
      const pageObj = 5 + i * 3;

      // Fit page width to 612pt (8.5in) maintaining exact aspect ratio
      const pdfW = 612;
      const pdfH = Math.round((p.height / p.width) * pdfW);

      // Image XObject
      offsets[imgObj] = offset;
      pushStr(
        `${imgObj} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpegBytes.length} >>\nstream\n`
      );
      pushBytes(p.jpegBytes);
      pushStr("\nendstream\nendobj\n");

      // Content Stream
      const contentStr = `q\n${pdfW} 0 0 ${pdfH} 0 0 cm\n/Im0 Do\nQ\n`;
      offsets[contentObj] = offset;
      pushStr(
        `${contentObj} 0 obj\n<< /Length ${contentStr.length} >>\nstream\n${contentStr}endstream\nendobj\n`
      );

      // Page Object
      offsets[pageObj] = offset;
      pushStr(
        `${pageObj} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pdfW} ${pdfH}] /Resources << /XObject << /Im0 ${imgObj} 0 R >> >> /Contents ${contentObj} 0 R >>\nendobj\n`
      );
    }

    const xrefOffset = offset;
    pushStr(`xref\n0 ${totalObjs + 1}\n`);
    pushStr("0000000000 65535 f \n");
    for (let i = 1; i <= totalObjs; i++) {
      pushStr(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
    }
    pushStr(`trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`);

    const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);
    const out = new Uint8Array(totalLen);
    let pos = 0;
    for (const c of chunks) {
      out.set(c, pos);
      pos += c.length;
    }
    return out;
  }

  function dataUrlToUint8Array(dataUrl) {
    const base64 = dataUrl.split(",")[1];
    const bin = atob(base64);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8;
  }

  /* INJECT MODALS & STYLES ONCE */
  function ensureDom() {
    if (document.getElementById("precedent-modal-overlay")) return;

    const style = document.createElement("style");
    style.textContent = `
      .prec-pill-btn {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 3px 8px;
        border-radius: 6px;
        border: 1px solid var(--border);
        background: var(--bg-subtle);
        color: var(--text-main);
        font-size: 11px;
        font-weight: 800;
        cursor: pointer;
      }
      .prec-pill-btn.is-active {
        background: rgba(168, 85, 247, 0.16);
        border-color: #a855f7;
        color: #c084fc;
      }
      html[data-theme="light"] .prec-pill-btn.is-active {
        color: #7e22ce;
      }
      .pill-precedent {
        background: rgba(168, 85, 247, 0.16);
        color: #c084fc;
        border: 1px solid rgba(168, 85, 247, 0.45);
      }
      html[data-theme="light"] .pill-precedent {
        color: #7e22ce;
      }
      .prec-takeaway-box {
        margin-top: 10px;
        padding: 9px 12px;
        border-radius: 8px;
        background: rgba(168, 85, 247, 0.1);
        border: 1px solid rgba(168, 85, 247, 0.4);
        font-size: 12.5px;
        line-height: 1.4;
      }
      .prec-doc-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 8px 10px;
        border-radius: 8px;
        background: var(--bg-input);
        border: 1px solid var(--border);
        margin-bottom: 6px;
        font-size: 12px;
      }
      .prec-scope-tabs {
        display: inline-flex;
        gap: 4px;
        background: var(--bg-input);
        border: 1px solid var(--border);
        border-radius: 8px;
        padding: 3px;
      }
      .prec-scope-tab {
        padding: 5px 10px;
        border-radius: 6px;
        border: none;
        background: transparent;
        color: var(--text-muted);
        font-size: 11.5px;
        font-weight: 800;
        cursor: pointer;
      }
      .prec-scope-tab.active {
        background: var(--accent);
        color: var(--accent-ink);
      }
      .redactor-overlay {
        position: fixed;
        inset: 0;
        background: #020617;
        z-index: 5000;
        display: none;
        flex-direction: column;
      }
      .redactor-toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 10px 14px;
        background: #0f172a;
        border-bottom: 1px solid #334155;
        color: #f8fafc;
      }
      .redactor-stage {
        flex: 1;
        overflow: auto;
        display: flex;
        align-items: flex-start;
        justify-content: center;
        padding: 14px;
      }
      .redactor-canvas-wrap {
        position: relative;
        display: inline-block;
        box-shadow: 0 8px 30px rgba(0, 0, 0, 0.6);
        touch-action: none;
        user-select: none;
      }
      .redactor-canvas-wrap canvas {
        display: block;
        max-width: 100%;
        height: auto;
        cursor: crosshair;
      }
    `;
    document.head.appendChild(style);

    const html = `
      <!-- PRECEDENT TAGGING & LOCAL PUBLISHING MODAL -->
      <div id="precedent-modal-overlay" class="modal-overlay" onclick="if(event.target===this)TAGSPrecedents.closeModal()">
        <div class="custom-modal" style="max-width: 580px;">
          <div class="modal-title">
            <span id="prec-modal-title">⚖️ Mark Precedent-Setting Case</span>
            <button type="button" class="icon-btn" style="width: 30px; height: 30px; font-size: 14px;" onclick="TAGSPrecedents.closeModal()">✕</button>
          </div>

          <div class="input-wrapper" style="margin-bottom: 12px;">
            <span class="input-label">Precedent Ruling / Takeaway Note *</span>
            <textarea id="prec-note-input" class="form-textarea" rows="2" placeholder="What ruling or contract interpretation does this case establish? (Required)"></textarea>
          </div>

          <div class="input-wrapper" style="margin-bottom: 12px;">
            <span class="input-label">Precedent Scope</span>
            <select id="prec-scope-select" onchange="TAGSPrecedents.handleScopeChange()">
              <option value="center">Center-Wide (This Building Only)</option>
              <option value="local" id="prec-opt-local">Local-Wide (Share Across Local 710)</option>
            </select>
            <div id="prec-scope-hint" style="font-size: 11px; color: var(--text-muted); margin-top: 3px;"></div>
          </div>

          <!-- LOCAL-WIDE REDACTION & SELECTIVE SHARING (BA / SUPER ADMIN ONLY) -->
          <div id="prec-local-sharing-box" class="hidden" style="padding: 12px; border-radius: 10px; background: var(--bg-subtle); border: 1px solid var(--border); margin-bottom: 12px;">
            <div style="font-size: 11.5px; font-weight: 800; color: var(--accent); text-transform: uppercase; letter-spacing: 0.4px; margin-bottom: 8px;">
              Cross-Barn Sharing &amp; Redaction (Other Barns Only)
            </div>
            <div style="font-size: 11px; color: var(--text-muted); margin-bottom: 10px;">
              Your building always keeps the original unredacted files. Private Steward Notes are never shared cross-barn.
            </div>

            <label style="display: flex; align-items: center; gap: 8px; font-size: 12px; font-weight: 700; margin-bottom: 7px; cursor: pointer;">
              <input type="checkbox" id="prec-mask-member" checked style="width: 16px; height: 16px; accent-color: var(--accent);" />
              <span>Mask Driver Name &amp; Employee ID for other barns</span>
            </label>

            <label style="display: flex; align-items: center; gap: 8px; font-size: 12px; font-weight: 700; margin-bottom: 10px; cursor: pointer;">
              <input type="checkbox" id="prec-share-body" checked style="width: 16px; height: 16px; accent-color: var(--accent);" />
              <span>Include Grievance Narrative &amp; Public Settlement Terms</span>
            </label>

            <div class="input-label" style="margin-bottom: 6px;">Select &amp; Redact Documents to Share Cross-Barn:</div>
            <div id="prec-docs-list"></div>
          </div>

          <div class="modal-btn-row">
            <button type="button" id="prec-btn-remove" class="btn-action btn-danger-soft hidden" onclick="TAGSPrecedents.removePrecedent()">Remove Flag</button>
            <button type="button" class="btn-action" style="flex: 1;" onclick="TAGSPrecedents.closeModal()">Cancel</button>
            <button type="button" id="prec-btn-save" class="btn-action btn-submit" style="flex: 1.4;" onclick="TAGSPrecedents.savePrecedent()">Save Precedent</button>
          </div>
        </div>
      </div>

      <!-- FULL-SCREEN IN-BROWSER BLACK-BOX PDF REDACTOR -->
      <div id="prec-redactor-overlay" class="redactor-overlay">
        <div class="redactor-toolbar">
          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
            <b id="redactor-doc-title" style="font-size: 13px;">Redact Document</b>
            <span style="font-size: 11px; color: #94a3b8;">Drag boxes over Name, ID, Phone, or Address</span>
          </div>
          <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
            <button type="button" class="mini-pill-btn" id="redactor-prev-pg" onclick="TAGSPrecedents.redactorStepPage(-1)">◀ Prev</button>
            <span id="redactor-page-lbl" style="font-size: 12px; font-weight: 800; padding: 0 4px;">Page 1/1</span>
            <button type="button" class="mini-pill-btn" id="redactor-next-pg" onclick="TAGSPrecedents.redactorStepPage(1)">Next ▶</button>
            <button type="button" class="mini-pill-btn" onclick="TAGSPrecedents.redactorUndo()">↩ Undo Box</button>
            <button type="button" class="mini-pill-btn danger" onclick="TAGSPrecedents.redactorClearPage()">Clear Page</button>
            <button type="button" class="mini-pill-btn" onclick="TAGSPrecedents.closeRedactor()">Cancel</button>
            <button type="button" class="btn-primary-sm" id="redactor-btn-save" onclick="TAGSPrecedents.saveRedactedCopy()">Save Redacted PDF</button>
          </div>
        </div>
        <div class="redactor-stage">
          <div class="redactor-canvas-wrap" id="redactor-canvas-wrap">
            <canvas id="redactor-canvas"></canvas>
          </div>
        </div>
      </div>
    `;
    document.body.insertAdjacentHTML("beforeend", html);
    wireRedactorPointerEvents();
  }

  function init(config) {
    ctx = config;
    ensureDom();
  }

  /* OPEN PRECEDENT MODAL */
  function openModal(item) {
    if (!item) return;
    ensureDom();
    activeItem = item;

    const isBA = canPromoteLocal();
    const isAlreadyLocal = item.is_precedent && item.precedent_scope === "local";
    const scopeSel = document.getElementById("prec-scope-select");
    const localOpt = document.getElementById("prec-opt-local");
    const scopeHint = document.getElementById("prec-scope-hint");

    document.getElementById("prec-modal-title").textContent = item.is_precedent
      ? "⚖️ Edit Precedent Setting"
      : "⚖️ Mark Precedent-Setting Case";

    document.getElementById("prec-note-input").value = item.precedent_note || "";
    document.getElementById("prec-mask-member").checked =
      item.precedent_mask_member !== undefined ? Boolean(item.precedent_mask_member) : true;
    document.getElementById("prec-share-body").checked =
      item.precedent_share_body !== undefined ? Boolean(item.precedent_share_body) : true;

    localOpt.disabled = !isBA;
    scopeSel.value = isAlreadyLocal && isBA ? "local" : "center";

    if (!isBA) {
      scopeHint.textContent = isAlreadyLocal
        ? "This case is a Local-Wide precedent (managed by BA / Super Admin)."
        : "Center-Wide keeps this case in your barn's Precedents Library. Local-Wide promotion is BA / Super Admin only.";
    } else {
      scopeHint.textContent = "Center-Wide stays inside your building. Local-Wide publishes to all barns under Local 710.";
    }

    // Build draft document list from original card docs + existing precedent_docs
    const origDocs = ctx.getCardDocs(item);
    const savedPrecDocs = Array.isArray(item.precedent_docs) ? item.precedent_docs : [];

    draftDocs = origDocs.map((d) => {
      const existing = savedPrecDocs.find(
        (p) => p.source_path === d.path || p.path === d.path || p.label === d.label
      );
      return {
        label: d.label,
        sourcePath: d.path,
        redactedPath: existing && existing.redacted ? existing.path : null,
        included: Boolean(existing),
      };
    });

    const rmBtn = document.getElementById("prec-btn-remove");
    const canRemove = item.is_precedent && (!isAlreadyLocal || isBA);
    rmBtn.classList.toggle("hidden", !canRemove);

    const saveBtn = document.getElementById("prec-btn-save");
    saveBtn.disabled = isAlreadyLocal && !isBA;

    handleScopeChange();
    renderDraftDocs();
    document.getElementById("precedent-modal-overlay").style.display = "flex";
  }

  function closeModal() {
    document.getElementById("precedent-modal-overlay").style.display = "none";
    activeItem = null;
  }

  function handleScopeChange() {
    const scope = document.getElementById("prec-scope-select").value;
    const box = document.getElementById("prec-local-sharing-box");
    box.classList.toggle("hidden", !(scope === "local" && canPromoteLocal()));
  }

  function renderDraftDocs() {
    const el = document.getElementById("prec-docs-list");
    if (!draftDocs.length) {
      el.innerHTML = `<div style="font-size:11.5px;color:var(--text-muted);padding:6px 0;">No PDFs/attachments on this case.</div>`;
      return;
    }
    el.innerHTML = draftDocs
      .map(
        (d, idx) => `
        <div class="prec-doc-row">
          <label style="display:flex;align-items:center;gap:7px;cursor:pointer;flex:1;min-width:0;">
            <input type="checkbox" ${d.included ? "checked" : ""} onchange="TAGSPrecedents.toggleDocInclude(${idx}, this.checked)" style="width:15px;height:15px;accent-color:var(--accent);" />
            <span style="font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(d.label)}</span>
            ${d.redactedPath ? `<span class="status-pill pill-settled" style="font-size:10px;padding:2px 6px;">Redacted</span>` : ""}
          </label>
          <button type="button" class="mini-pill-btn accent" onclick="TAGSPrecedents.openRedactor(${idx})">
            ${d.redactedPath ? "Re-Redact" : "⬛ Redact PDF"}
          </button>
        </div>`
      )
      .join("");
  }

  function toggleDocInclude(idx, checked) {
    if (draftDocs[idx]) draftDocs[idx].included = checked;
  }

  /* SAVE OR REMOVE PRECEDENT */
  async function savePrecedent() {
    if (!activeItem) return;
    const note = document.getElementById("prec-note-input").value.trim();
    if (!note) {
      alert("Please enter a short Precedent Ruling / Takeaway Note before saving.");
      document.getElementById("prec-note-input").focus();
      return;
    }

    const scope = canPromoteLocal() ? document.getElementById("prec-scope-select").value : "center";
    const maskMember = document.getElementById("prec-mask-member").checked;
    const shareBody = document.getElementById("prec-share-body").checked;

    const precedentDocsPayload =
      scope === "local"
        ? draftDocs
            .filter((d) => d.included)
            .map((d) => ({
              label: d.label,
              path: d.redactedPath || d.sourcePath,
              source_path: d.sourcePath,
              redacted: Boolean(d.redactedPath),
            }))
        : [];

    const btn = document.getElementById("prec-btn-save");
    btn.disabled = true;
    btn.textContent = "Saving...";

    const res = await fetch(
      `${ctx.SUPABASE_URL}/rest/v1/grievances?building_id=eq.${ctx.BUILDING_ID}&tracking_id=eq.${encodeURIComponent(activeItem.tracking_id)}`,
      {
        method: "PATCH",
        headers: ctx.restHeaders(),
        body: JSON.stringify({
          is_precedent: true,
          precedent_scope: scope,
          precedent_note: note,
          precedent_mask_member: maskMember,
          precedent_share_body: shareBody,
          precedent_docs: precedentDocsPayload,
        }),
      }
    );

    btn.disabled = false;
    btn.textContent = "Save Precedent";

    if (!res.ok) {
      alert(`Failed to save precedent (${res.status})`);
      return;
    }

    const rows = await res.json();
    closeModal();
    if (rows[0]) await ctx.onPrecedentUpdated(rows[0]);
  }

  async function removePrecedent() {
    if (!activeItem) return;
    if (!confirm("Remove the Precedent flag from this case?")) return;

    const res = await fetch(
      `${ctx.SUPABASE_URL}/rest/v1/grievances?building_id=eq.${ctx.BUILDING_ID}&tracking_id=eq.${encodeURIComponent(activeItem.tracking_id)}`,
      {
        method: "PATCH",
        headers: ctx.restHeaders(),
        body: JSON.stringify({
          is_precedent: false,
          precedent_scope: null,
          precedent_note: null,
          precedent_docs: [],
        }),
      }
    );

    if (!res.ok) {
      alert(`Failed to remove precedent flag (${res.status})`);
      return;
    }

    const rows = await res.json();
    closeModal();
    if (rows[0]) await ctx.onPrecedentUpdated(rows[0]);
  }

  /* IN-BROWSER BLACK-BOX PDF REDACTOR */
  async function openRedactor(docIdx) {
    const docEntry = draftDocs[docIdx];
    if (!docEntry) return;

    const overlay = document.getElementById("prec-redactor-overlay");
    document.getElementById("redactor-doc-title").textContent = `Redact: ${docEntry.label}`;
    document.getElementById("redactor-page-lbl").textContent = "Loading...";
    overlay.style.display = "flex";

    try {
      const cleanPath = String(docEntry.sourcePath).replace(/^\/+/, "");
      const { data: blob, error } = await ctx.sb.storage.from("grievance-pdfs").download(cleanPath);
      if (error || !blob) throw new Error(error?.message || "Could not download file");

      const pages = []; // [{ baseCanvas, width, height, boxes: [{x,y,w,h}] }]
      const isImg = /\.(png|jpe?g|webp|gif)$/i.test(cleanPath) || (blob.type && blob.type.startsWith("image/"));

      if (isImg) {
        const imgUrl = URL.createObjectURL(blob);
        const img = await new Promise((resolve, reject) => {
          const im = new Image();
          im.onload = () => resolve(im);
          im.onerror = reject;
          im.src = imgUrl;
        });
        const maxW = 1400;
        const scale = img.naturalWidth > maxW ? maxW / img.naturalWidth : 1;
        const c = document.createElement("canvas");
        c.width = Math.round(img.naturalWidth * scale);
        c.height = Math.round(img.naturalHeight * scale);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(imgUrl);
        pages.push({ baseCanvas: c, width: c.width, height: c.height, boxes: [] });
      } else {
        if (!window.pdfjsLib) throw new Error("PDF.js not loaded");
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const pdf = await window.pdfjsLib.getDocument({ data: bytes }).promise;
        for (let p = 1; p <= pdf.numPages; p++) {
          const page = await pdf.getPage(p);
          const baseVp = page.getViewport({ scale: 1 });
          const targetW = Math.min(1300, Math.max(900, baseVp.width * 1.6));
          const vp = page.getViewport({ scale: targetW / baseVp.width });
          const c = document.createElement("canvas");
          c.width = Math.floor(vp.width);
          c.height = Math.floor(vp.height);
          await page.render({ canvasContext: c.getContext("2d"), viewport: vp }).promise;
          pages.push({ baseCanvas: c, width: c.width, height: c.height, boxes: [] });
        }
      }

      redactorState = {
        docIdx,
        pages,
        pageIndex: 0,
        dragging: false,
        startX: 0,
        startY: 0,
        curBox: null,
      };
      renderRedactorPage();
    } catch (err) {
      alert(`Redactor load error: ${err.message}`);
      closeRedactor();
    }
  }

  function closeRedactor() {
    document.getElementById("prec-redactor-overlay").style.display = "none";
    redactorState = null;
  }

  function renderRedactorPage() {
    if (!redactorState) return;
    const p = redactorState.pages[redactorState.pageIndex];
    const canvas = document.getElementById("redactor-canvas");
    canvas.width = p.width;
    canvas.height = p.height;

    const g = canvas.getContext("2d");
    g.drawImage(p.baseCanvas, 0, 0);

    g.fillStyle = "#000000";
    for (const b of p.boxes) {
      g.fillRect(b.x, b.y, b.w, b.h);
    }

    if (redactorState.curBox) {
      const b = redactorState.curBox;
      g.fillStyle = "rgba(0, 0, 0, 0.78)";
      g.fillRect(b.x, b.y, b.w, b.h);
      g.strokeStyle = "#38bdf8";
      g.lineWidth = 3;
      g.strokeRect(b.x, b.y, b.w, b.h);
    }

    document.getElementById("redactor-page-lbl").textContent = `Page ${redactorState.pageIndex + 1}/${redactorState.pages.length}`;
    document.getElementById("redactor-prev-pg").disabled = redactorState.pageIndex === 0;
    document.getElementById("redactor-next-pg").disabled = redactorState.pageIndex >= redactorState.pages.length - 1;
  }

  function redactorStepPage(delta) {
    if (!redactorState) return;
    const next = redactorState.pageIndex + delta;
    if (next >= 0 && next < redactorState.pages.length) {
      redactorState.pageIndex = next;
      renderRedactorPage();
    }
  }

  function redactorUndo() {
    if (!redactorState) return;
    redactorState.pages[redactorState.pageIndex].boxes.pop();
    renderRedactorPage();
  }

  function redactorClearPage() {
    if (!redactorState) return;
    redactorState.pages[redactorState.pageIndex].boxes = [];
    renderRedactorPage();
  }

  function wireRedactorPointerEvents() {
    const canvas = document.getElementById("redactor-canvas");
    const getPos = (e) => {
      const rect = canvas.getBoundingClientRect();
      const scaleX = canvas.width / rect.width;
      const scaleY = canvas.height / rect.height;
      return {
        x: (e.clientX - rect.left) * scaleX,
        y: (e.clientY - rect.top) * scaleY,
      };
    };

    canvas.addEventListener("pointerdown", (e) => {
      if (!redactorState) return;
      canvas.setPointerCapture(e.pointerId);
      const pt = getPos(e);
      redactorState.dragging = true;
      redactorState.startX = pt.x;
      redactorState.startY = pt.y;
      redactorState.curBox = { x: pt.x, y: pt.y, w: 0, h: 0 };
    });

    canvas.addEventListener("pointermove", (e) => {
      if (!redactorState || !redactorState.dragging) return;
      const pt = getPos(e);
      redactorState.curBox = {
        x: Math.min(redactorState.startX, pt.x),
        y: Math.min(redactorState.startY, pt.y),
        w: Math.abs(pt.x - redactorState.startX),
        h: Math.abs(pt.y - redactorState.startY),
      };
      renderRedactorPage();
    });

    const finishBox = () => {
      if (!redactorState || !redactorState.dragging) return;
      redactorState.dragging = false;
      const b = redactorState.curBox;
      redactorState.curBox = null;
      if (b && b.w > 6 && b.h > 6) {
        redactorState.pages[redactorState.pageIndex].boxes.push(b);
      }
      renderRedactorPage();
    };

    canvas.addEventListener("pointerup", finishBox);
    canvas.addEventListener("pointercancel", finishBox);
  }

  async function saveRedactedCopy() {
    if (!redactorState || !activeItem) return;
    const btn = document.getElementById("redactor-btn-save");
    btn.disabled = true;
    btn.textContent = "Building PDF...";

    try {
      const jpegPages = redactorState.pages.map((p) => {
        const flat = document.createElement("canvas");
        flat.width = p.width;
        flat.height = p.height;
        const g = flat.getContext("2d");
        g.fillStyle = "#ffffff";
        g.fillRect(0, 0, p.width, p.height);
        g.drawImage(p.baseCanvas, 0, 0);
        g.fillStyle = "#000000";
        for (const b of p.boxes) g.fillRect(b.x, b.y, b.w, b.h);

        const dataUrl = flat.toDataURL("image/jpeg", 0.88);
        return {
          width: p.width,
          height: p.height,
          jpegBytes: dataUrlToUint8Array(dataUrl),
        };
      });

      const pdfBytes = buildPdfFromJpegPages(jpegPages);
      const storagePath = `${ctx.BUILDING_ID}/precedents/${activeItem.tracking_id}-${crypto.randomUUID().slice(0, 6)}-redacted.pdf`;

      btn.textContent = "Uploading...";
      const { error: upErr } = await ctx.sb.storage
        .from("grievance-pdfs")
        .upload(storagePath, pdfBytes, { contentType: "application/pdf", upsert: false });

      if (upErr) throw upErr;

      const entry = draftDocs[redactorState.docIdx];
      entry.redactedPath = storagePath;
      entry.included = true;

      closeRedactor();
      renderDraftDocs();
    } catch (err) {
      alert(`Failed to save redacted PDF: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = "Save Redacted PDF";
    }
  }

  /* FETCH CROSS-BARN LOCAL PRECEDENTS */
  async function fetchLocalPrecedents(localId) {
    if (!localId) return [];
    const res = await fetch(
      `${ctx.SUPABASE_URL}/rest/v1/v_local_precedents?local_id=eq.${encodeURIComponent(localId)}&order=settled_date.desc.nullslast,created_at.desc`,
      { headers: ctx.restHeaders() }
    );
    if (!res.ok) return [];
    return await res.json();
  }

  window.TAGSPrecedents = {
    init,
    openModal,
    closeModal,
    handleScopeChange,
    toggleDocInclude,
    savePrecedent,
    removePrecedent,
    openRedactor,
    closeRedactor,
    redactorStepPage,
    redactorUndo,
    redactorClearPage,
    saveRedactedCopy,
    fetchLocalPrecedents,
  };
})();
