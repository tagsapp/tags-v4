/* ==========================================================================
   TAGS v4.0 — Built-In Rear-Camera Document Scanner & Multi-Page PDF Builder
   Combines Native Camera Handoff (full lenses + real flash burst) with
   Live Viewfinder (ImageCapture + torch) and 4-Corner Auto-Crop / PDF Stitcher
   Drop next to docket.html and load via <script src="scanner.js"></script>
   ========================================================================== */
(function () {
  "use strict";

  const FILTER_STORAGE_KEY = "tags_scanner_filter";
  const CAMERA_STORAGE_KEY = "tags_scanner_camera_id";
  const LENS_CAPS_KEY = "tags_scanner_lens_caps";
  const LETTER_W_PX = 1530; // 180 DPI @ 8.5 in
  const LETTER_H_PX = 1980; // 180 DPI @ 11.0 in
  const LETTER_W_PT = 612;  // 8.5 in * 72 pt
  const LETTER_H_PT = 792;  // 11.0 in * 72 pt

  let modalInjected = false;
  let mediaStream = null;
  let videoTrack = null;
  let imageCapture = null;

  // Torch / LED state
  let torchOn = false;
  let pendingTorchOn = false;
  let isCapturing = false;
  let hudToastTimer = null;

  // Rear camera lens enumeration state
  let availableRearCameras = [];
  let selectedCameraId = localStorage.getItem(CAMERA_STORAGE_KEY) || "";
  let lensCapsCache = {};
  try {
    lensCapsCache = JSON.parse(localStorage.getItem(LENS_CAPS_KEY) || "{}") || {};
  } catch (_) {
    lensCapsCache = {};
  }

  // Session state
  let sessionMode = "batch"; // "batch" (+ Scan) | "single" (+ Add Doc)
  let rosterList = [];
  let onCompleteCallback = null;
  let activeFilter = localStorage.getItem(FILTER_STORAGE_KEY) || "enhanced";
  if (!["enhanced", "bw", "original"].includes(activeFilter)) {
    activeFilter = "enhanced";
  }

  // Current packet pages: [{ rawCanvas, corners, filter, previewUrl, jpegBytes }]
  let currentPages = [];
  let editingPageIndex = -1; // -1 = live camera view, >= 0 = crop/filter editor for that page
  let savedBatchPackets = []; // [{ name, bytes, blob, mime, sizeKB, pageCount }]

  // Interactive crop state
  let dragCornerIdx = -1;
  let cropDisplayMetrics = { drawX: 0, drawY: 0, drawW: 1, drawH: 1, scale: 1 };

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function saveLensCap(deviceId, hasTorch) {
    if (!deviceId) return;
    lensCapsCache[deviceId] = { hasTorch: Boolean(hasTorch) };
    try {
      localStorage.setItem(LENS_CAPS_KEY, JSON.stringify(lensCapsCache));
    } catch (_) {}
  }

  function buildTimestampString() {
    const d = new Date();
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    const hh = String(d.getHours()).padStart(2, "0");
    const min = String(d.getMinutes()).padStart(2, "0");
    const ss = String(d.getSeconds()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}_${hh}${min}${ss}`;
  }

  function sanitizeFilenamePrefix(raw) {
    const clean = String(raw || "")
      .trim()
      .replace(/[^a-zA-Z0-9_-]+/g, "_")
      .replace(/^_+|_+$/g, "");
    return clean || "Scan";
  }

  function buildFinalPdfFilename(rawPrefix) {
    const prefix = sanitizeFilenamePrefix(rawPrefix);
    return `${prefix}_${buildTimestampString()}.pdf`;
  }

  function showHudToast(msg, durationMs = 2600) {
    const el = document.getElementById("tsc-hud-toast");
    if (!el) return;
    clearTimeout(hudToastTimer);
    el.textContent = msg;
    el.classList.add("show");
    hudToastTimer = setTimeout(() => {
      el.classList.remove("show");
    }, durationMs);
  }

  /* --------------------------------------------------------------------------
     INJECT SCOPED STYLES & FULL-SCREEN MODAL DOM
     -------------------------------------------------------------------------- */
  function ensureScannerModal() {
    if (modalInjected) return;
    modalInjected = true;

    const style = document.createElement("style");
    style.id = "tags-scanner-styles";
    style.textContent = `
      .tsc-overlay {
        position: fixed;
        inset: 0;
        background: #05080f;
        color: #f1f5f9;
        z-index: 5000;
        display: none;
        flex-direction: column;
        height: 100dvh;
        max-height: 100dvh;
        overflow: hidden;
        user-select: none;
        -webkit-user-select: none;
      }
      .tsc-overlay.open { display: flex; }

      .tsc-topbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 5px;
        padding: 9px 10px;
        background: #0f1624;
        border-bottom: 1px solid #243044;
        flex-shrink: 0;
      }
      .tsc-title-wrap {
        display: flex;
        align-items: center;
        gap: 5px;
        min-width: 0;
      }
      .tsc-title {
        font-size: 13px;
        font-weight: 800;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .tsc-saved-badge {
        background: rgba(34, 197, 94, 0.18);
        color: #22c55e;
        border: 1px solid rgba(34, 197, 94, 0.45);
        font-size: 10px;
        font-weight: 800;
        padding: 2px 6px;
        border-radius: 999px;
        white-space: nowrap;
        flex-shrink: 0;
      }
      .tsc-top-btns {
        display: flex;
        align-items: center;
        gap: 4px;
        flex-shrink: 0;
      }
      .tsc-pill-btn {
        background: #1b2434;
        border: 1px solid #2d3b54;
        color: #f1f5f9;
        border-radius: 8px;
        padding: 5px 7px;
        font-size: 11px;
        font-weight: 700;
        cursor: pointer;
        height: 32px;
        display: inline-flex;
        align-items: center;
        gap: 3px;
        white-space: nowrap;
      }
      .tsc-pill-btn.active {
        background: rgba(56, 189, 248, 0.2);
        border-color: #38bdf8;
        color: #38bdf8;
      }
      .tsc-pill-btn.pro-cam {
        background: rgba(34, 197, 94, 0.18);
        border-color: #22c55e;
        color: #4ade80;
      }
      .tsc-pill-btn.flash-armed {
        background: rgba(245, 158, 11, 0.24);
        border-color: #f59e0b;
        color: #fbbf24;
      }
      .tsc-pill-btn.danger {
        background: rgba(239, 68, 68, 0.16);
        border-color: rgba(239, 68, 68, 0.45);
        color: #ef4444;
      }

      /* Naming Bar (Batch Mode) */
      .tsc-namebar {
        background: #131a26;
        border-bottom: 1px solid #243044;
        padding: 8px 12px;
        flex-shrink: 0;
        position: relative;
      }
      .tsc-name-row {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .tsc-name-input {
        flex: 1;
        height: 36px;
        background: #0b0f17;
        border: 1px solid #2d3b54;
        border-radius: 8px;
        color: #f1f5f9;
        padding: 0 10px;
        font-size: 13px;
        outline: none;
      }
      .tsc-name-input:focus { border-color: #38bdf8; }
      .tsc-file-preview {
        font-size: 10.5px;
        color: #94a3b8;
        margin-top: 4px;
        font-family: monospace;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .tsc-roster-menu {
        position: absolute;
        left: 12px;
        right: 12px;
        top: 48px;
        background: #182131;
        border: 1px solid #38bdf8;
        border-radius: 9px;
        max-height: 185px;
        overflow-y: auto;
        z-index: 5050;
        box-shadow: 0 12px 28px rgba(0,0,0,0.65);
        display: none;
      }
      .tsc-roster-menu.open { display: block; }
      .tsc-roster-opt {
        padding: 9px 12px;
        border-bottom: 1px solid #243044;
        font-size: 13px;
        font-weight: 700;
        display: flex;
        justify-content: space-between;
        align-items: center;
        cursor: pointer;
      }
      .tsc-roster-opt:last-child { border-bottom: none; }
      .tsc-roster-opt:active { background: rgba(56, 189, 248, 0.2); }

      /* Main Stage (Camera or Crop Editor) */
      .tsc-stage {
        position: relative;
        flex: 1;
        min-height: 0;
        background: #05080f;
        display: flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
      }
      .tsc-video {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
      }
      .tsc-guide-wrap {
        position: absolute;
        inset: 0;
        pointer-events: none;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 10px;
      }
      .tsc-guide-box {
        height: 100%;
        max-height: 100%;
        aspect-ratio: 8.5 / 11;
        max-width: 100%;
        border: 2px solid rgba(56, 189, 248, 0.78);
        border-radius: 8px;
        box-shadow: 0 0 0 9999px rgba(5, 8, 15, 0.38);
        position: relative;
      }
      .tsc-guide-label {
        position: absolute;
        top: 8px;
        left: 50%;
        transform: translateX(-50%);
        background: rgba(15, 22, 36, 0.85);
        color: #38bdf8;
        font-size: 11px;
        font-weight: 800;
        padding: 3px 9px;
        border-radius: 999px;
        white-space: nowrap;
      }
      .tsc-hud-toast {
        position: absolute;
        bottom: 14px;
        left: 50%;
        transform: translateX(-50%);
        background: rgba(15, 22, 36, 0.92);
        border: 1px solid #38bdf8;
        color: #f1f5f9;
        font-size: 11.5px;
        font-weight: 700;
        padding: 6px 12px;
        border-radius: 999px;
        white-space: nowrap;
        max-width: 92%;
        overflow: hidden;
        text-overflow: ellipsis;
        pointer-events: none;
        opacity: 0;
        transition: opacity 0.18s;
        z-index: 20;
      }
      .tsc-hud-toast.show { opacity: 1; }

      .tsc-focus-ring {
        position: absolute;
        width: 64px;
        height: 64px;
        border: 2px solid #22c55e;
        border-radius: 50%;
        transform: translate(-50%, -50%) scale(1.15);
        pointer-events: none;
        opacity: 0;
        transition: opacity 0.2s, transform 0.2s;
      }
      .tsc-focus-ring.show {
        opacity: 1;
        transform: translate(-50%, -50%) scale(1);
      }

      .tsc-cam-fallback {
        padding: 24px;
        text-align: center;
        max-width: 340px;
      }

      /* Crop & Filter Canvas Editor */
      .tsc-editor-wrap {
        position: relative;
        width: 100%;
        height: 100%;
        display: none;
        flex-direction: column;
      }
      .tsc-editor-wrap.open { display: flex; }
      .tsc-crop-canvas {
        flex: 1;
        width: 100%;
        height: 100%;
        touch-action: none;
        display: block;
      }
      .tsc-editor-toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 8px 12px;
        background: #0f1624;
        border-top: 1px solid #243044;
        overflow-x: auto;
        flex-shrink: 0;
      }
      .tsc-filter-group {
        display: flex;
        gap: 6px;
      }

      /* Thumbnail Strip */
      .tsc-thumb-strip {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 8px 12px;
        background: #0b0f17;
        border-top: 1px solid #243044;
        overflow-x: auto;
        flex-shrink: 0;
        min-height: 68px;
      }
      .tsc-thumb {
        position: relative;
        width: 44px;
        height: 56px;
        border-radius: 6px;
        border: 2px solid #2d3b54;
        background: #131a26;
        flex-shrink: 0;
        overflow: hidden;
        cursor: pointer;
      }
      .tsc-thumb.active { border-color: #38bdf8; }
      .tsc-thumb img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
      }
      .tsc-thumb-num {
        position: absolute;
        bottom: 1px;
        left: 2px;
        background: rgba(0,0,0,0.75);
        color: #fff;
        font-size: 9px;
        font-weight: 800;
        padding: 0 4px;
        border-radius: 3px;
      }
      .tsc-thumb-del {
        position: absolute;
        top: -2px;
        right: -2px;
        width: 18px;
        height: 18px;
        background: #ef4444;
        color: #fff;
        border: none;
        border-radius: 50%;
        font-size: 11px;
        font-weight: 900;
        line-height: 1;
        cursor: pointer;
      }
      .tsc-add-page-btn {
        height: 56px;
        padding: 0 11px;
        border-radius: 8px;
        border: 1.5px dashed #38bdf8;
        background: rgba(56, 189, 248, 0.1);
        color: #38bdf8;
        font-size: 11.5px;
        font-weight: 800;
        white-space: nowrap;
        cursor: pointer;
        flex-shrink: 0;
      }
      .tsc-add-page-btn.pro {
        border-color: #22c55e;
        background: rgba(34, 197, 94, 0.12);
        color: #4ade80;
      }

      /* Bottom Shutter & Action Bar */
      .tsc-bottombar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 10px 12px calc(10px + env(safe-area-inset-bottom, 0px));
        background: #0f1624;
        border-top: 1px solid #243044;
        flex-shrink: 0;
      }
      .tsc-shutter-btn {
        width: 62px;
        height: 62px;
        border-radius: 50%;
        border: 4px solid #38bdf8;
        background: #ffffff;
        cursor: pointer;
        flex-shrink: 0;
        box-shadow: 0 0 0 3px rgba(56, 189, 248, 0.25);
      }
      .tsc-shutter-btn:active { transform: scale(0.93); }
      .tsc-shutter-btn:disabled { opacity: 0.45; cursor: not-allowed; }
      .tsc-action-btn {
        height: 42px;
        border-radius: 9px;
        border: 1px solid #2d3b54;
        background: #1b2434;
        color: #f1f5f9;
        font-size: 12.5px;
        font-weight: 800;
        padding: 0 12px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 5px;
      }
      .tsc-action-btn:disabled { opacity: 0.45; cursor: not-allowed; }
      .tsc-action-btn.primary {
        background: #22c55e;
        border-color: #22c55e;
        color: #052e16;
      }
      .tsc-action-btn.secondary {
        background: rgba(56, 189, 248, 0.16);
        border-color: #38bdf8;
        color: #38bdf8;
      }
    `;
    document.head.appendChild(style);

    const modal = document.createElement("div");
    modal.id = "tags-scanner-modal";
    modal.className = "tsc-overlay";
    modal.innerHTML = `
      <div class="tsc-topbar">
        <div class="tsc-title-wrap">
          <span class="tsc-title" id="tsc-modal-title">Scan</span>
          <span class="tsc-saved-badge hidden" id="tsc-saved-badge">0</span>
        </div>
        <div class="tsc-top-btns">
          <button type="button" class="tsc-pill-btn pro-cam" id="tsc-native-cam-btn" title="Open Phone Native Camera (All Lenses + Real Flash)">📸 Native Cam</button>
          <button type="button" class="tsc-pill-btn hidden" id="tsc-lens-btn" title="Switch Browser Rear Lens">📷 Lens</button>
          <button type="button" class="tsc-pill-btn hidden" id="tsc-torch-btn" title="Toggle LED Light">🔦 Flash</button>
          <button type="button" class="tsc-pill-btn" id="tsc-import-img-btn" title="Pick Existing Image">📁</button>
          <button type="button" class="tsc-pill-btn danger" id="tsc-close-btn">✕</button>
        </div>
      </div>

      <div class="tsc-namebar" id="tsc-namebar">
        <div class="tsc-name-row">
          <input
            type="text"
            id="tsc-driver-input"
            class="tsc-name-input"
            placeholder="Driver name (optional — roster autocomplete)"
            autocomplete="off"
          />
          <button type="button" class="tsc-pill-btn" id="tsc-clear-name-btn" title="Clear Name">Clear</button>
        </div>
        <div class="tsc-file-preview" id="tsc-file-preview">File: Scan_YYYY-MM-DD_HHmmss.pdf</div>
        <div class="tsc-roster-menu" id="tsc-roster-menu"></div>
      </div>

      <div class="tsc-stage" id="tsc-stage">
        <video id="tsc-video" class="tsc-video" autoplay playsinline muted></video>
        <div class="tsc-guide-wrap" id="tsc-guide-wrap">
          <div class="tsc-guide-box">
            <span class="tsc-guide-label">Align 8.5 × 11 Page Inside Frame</span>
          </div>
        </div>
        <div class="tsc-hud-toast" id="tsc-hud-toast"></div>
        <div class="tsc-focus-ring" id="tsc-focus-ring"></div>

        <div class="tsc-cam-fallback hidden" id="tsc-cam-fallback">
          <div style="font-size:15px;font-weight:800;margin-bottom:8px;">Live Preview Unavailable</div>
          <div id="tsc-cam-err-msg" style="font-size:12.5px;color:#94a3b8;margin-bottom:14px;">
            Use your phone's Native Camera with real flash or pick an existing photo.
          </div>
          <button type="button" class="tsc-action-btn primary" id="tsc-fallback-native-btn" style="width:100%;margin-bottom:8px;">
            📸 Open Phone Native Camera
          </button>
          <button type="button" class="tsc-action-btn secondary" id="tsc-fallback-pick-btn" style="width:100%;">
            📁 Choose Photo from Device
          </button>
        </div>

        <div class="tsc-editor-wrap" id="tsc-editor-wrap">
          <canvas id="tsc-crop-canvas" class="tsc-crop-canvas"></canvas>
          <div class="tsc-editor-toolbar">
            <div class="tsc-filter-group">
              <button type="button" class="tsc-pill-btn" data-filter="enhanced">Enhanced Color</button>
              <button type="button" class="tsc-pill-btn" data-filter="bw">B&amp;W Crisp Ink</button>
              <button type="button" class="tsc-pill-btn" data-filter="original">Original</button>
            </div>
            <div style="display:flex;gap:6px;">
              <button type="button" class="tsc-pill-btn" id="tsc-redetect-btn">Auto Corners</button>
              <button type="button" class="tsc-pill-btn" id="tsc-reset-corners-btn">Full Frame</button>
            </div>
          </div>
        </div>
      </div>

      <div class="tsc-thumb-strip" id="tsc-thumb-strip"></div>

      <div class="tsc-bottombar" id="tsc-bottombar"></div>

      <input type="file" id="tsc-native-capture-input" accept="image/*" capture="environment" style="display:none;" />
      <input type="file" id="tsc-hidden-img-input" accept="image/jpeg,image/png,image/webp" multiple style="display:none;" />
    `;
    document.body.appendChild(modal);

    bindModalEvents();
  }

  /* --------------------------------------------------------------------------
     EVENT BINDINGS
     -------------------------------------------------------------------------- */
  function bindModalEvents() {
    document.getElementById("tsc-close-btn").addEventListener("click", closeScannerModal);
    document.getElementById("tsc-torch-btn").addEventListener("click", toggleTorch);
    document.getElementById("tsc-lens-btn").addEventListener("click", cycleRearCamera);

    const nativeBtn = document.getElementById("tsc-native-cam-btn");
    const fallbackNativeBtn = document.getElementById("tsc-fallback-native-btn");
    const nativeInput = document.getElementById("tsc-native-capture-input");

    nativeBtn.addEventListener("click", triggerNativeCameraCapture);
    fallbackNativeBtn.addEventListener("click", triggerNativeCameraCapture);
    nativeInput.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      nativeInput.value = "";
      if (!file) return;
      await ingestImageFileAsPage(file);
    });

    const imgBtn = document.getElementById("tsc-import-img-btn");
    const fallbackBtn = document.getElementById("tsc-fallback-pick-btn");
    const hiddenInput = document.getElementById("tsc-hidden-img-input");

    imgBtn.addEventListener("click", () => hiddenInput.click());
    fallbackBtn.addEventListener("click", () => hiddenInput.click());
    hiddenInput.addEventListener("change", async (e) => {
      const files = Array.from(e.target.files || []);
      hiddenInput.value = "";
      if (!files.length) return;
      for (const f of files) {
        await ingestImageFileAsPage(f);
      }
    });

    // Tap-to-focus on live video
    const video = document.getElementById("tsc-video");
    video.addEventListener("click", async (e) => {
      const rect = video.getBoundingClientRect();
      const ring = document.getElementById("tsc-focus-ring");
      ring.style.left = `${e.clientX - rect.left}px`;
      ring.style.top = `${e.clientY - rect.top}px`;
      ring.classList.add("show");
      setTimeout(() => ring.classList.remove("show"), 650);

      if (videoTrack && typeof videoTrack.applyConstraints === "function") {
        try {
          const caps = videoTrack.getCapabilities ? videoTrack.getCapabilities() : {};
          if (Array.isArray(caps.focusMode)) {
            if (caps.focusMode.includes("single-shot")) {
              await videoTrack.applyConstraints({ advanced: [{ focusMode: "single-shot" }] });
            } else if (caps.focusMode.includes("continuous")) {
              await videoTrack.applyConstraints({ advanced: [{ focusMode: "continuous" }] });
            }
          }
        } catch (_) {}
      }
    });

    // Driver autocomplete (READ-ONLY against rosterList)
    const driverInput = document.getElementById("tsc-driver-input");
    const rosterMenu = document.getElementById("tsc-roster-menu");
    driverInput.addEventListener("input", () => {
      updateFilenamePreview();
      renderRosterAutocomplete();
    });
    driverInput.addEventListener("focus", () => {
      renderRosterAutocomplete();
    });
    document.getElementById("tsc-clear-name-btn").addEventListener("click", () => {
      driverInput.value = "";
      rosterMenu.classList.remove("open");
      updateFilenamePreview();
    });

    document.addEventListener("click", (e) => {
      if (!e.target.closest("#tsc-namebar")) {
        rosterMenu.classList.remove("open");
      }
    });

    // Filter pills (sticky in localStorage)
    document.querySelectorAll(".tsc-filter-group .tsc-pill-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const chosen = btn.getAttribute("data-filter");
        if (!chosen) return;
        activeFilter = chosen;
        localStorage.setItem(FILTER_STORAGE_KEY, activeFilter);
        if (editingPageIndex >= 0 && currentPages[editingPageIndex]) {
          currentPages[editingPageIndex].filter = activeFilter;
          renderCropCanvas();
        }
        syncFilterButtonState();
      });
    });

    document.getElementById("tsc-redetect-btn").addEventListener("click", () => {
      if (editingPageIndex < 0 || !currentPages[editingPageIndex]) return;
      const pg = currentPages[editingPageIndex];
      pg.corners = detectDocumentCorners(pg.rawCanvas);
      renderCropCanvas();
    });

    document.getElementById("tsc-reset-corners-btn").addEventListener("click", () => {
      if (editingPageIndex < 0 || !currentPages[editingPageIndex]) return;
      const pg = currentPages[editingPageIndex];
      pg.corners = getDefaultGuideCorners(pg.rawCanvas.width, pg.rawCanvas.height);
      renderCropCanvas();
    });

    // Pointer drag for 4-corner handles
    const cropCanvas = document.getElementById("tsc-crop-canvas");
    cropCanvas.addEventListener("pointerdown", handleCropPointerDown);
    cropCanvas.addEventListener("pointermove", handleCropPointerMove);
    cropCanvas.addEventListener("pointerup", handleCropPointerUp);
    cropCanvas.addEventListener("pointercancel", handleCropPointerUp);
  }

  function triggerNativeCameraCapture() {
    // Release WebRTC camera lock first so Samsung's native Camera app gets full hardware access
    stopCamera();
    const nativeInput = document.getElementById("tsc-native-capture-input");
    if (nativeInput) nativeInput.click();
  }

  function syncFilterButtonState() {
    document.querySelectorAll(".tsc-filter-group .tsc-pill-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-filter") === activeFilter);
    });
  }

  function syncTorchButtonUI() {
    const torchBtn = document.getElementById("tsc-torch-btn");
    if (!torchBtn) return;
    if (torchOn) {
      torchBtn.textContent = "🔦 ON";
      torchBtn.classList.add("flash-armed");
    } else {
      torchBtn.textContent = "🔦 Flash";
      torchBtn.classList.remove("flash-armed");
    }
  }

  function updateFilenamePreview() {
    const inp = document.getElementById("tsc-driver-input");
    const prev = document.getElementById("tsc-file-preview");
    if (!inp || !prev) return;
    prev.textContent = `File: ${buildFinalPdfFilename(inp.value)}`;
  }

  function renderRosterAutocomplete() {
    const inp = document.getElementById("tsc-driver-input");
    const menu = document.getElementById("tsc-roster-menu");
    const q = (inp.value || "").trim().toLowerCase();

    if (!q || !rosterList.length) {
      menu.classList.remove("open");
      return;
    }

    const matches = rosterList
      .filter((m) => {
        const full = `${m.first_name || ""} ${m.last_name || ""}`.trim().toLowerCase();
        const empId = String(m.employee_id || "").toLowerCase();
        return full.includes(q) || empId.includes(q);
      })
      .slice(0, 8);

    if (!matches.length) {
      menu.classList.remove("open");
      return;
    }

    menu.innerHTML = matches
      .map((m) => {
        const full = `${m.first_name || ""} ${m.last_name || ""}`.trim();
        const empId = m.employee_id || "";
        return `
          <div class="tsc-roster-opt" data-fullname="${escapeHtml(full)}">
            <span>${escapeHtml(full)}</span>
            <span style="font-size:11px;color:#38bdf8;font-family:monospace;">#${escapeHtml(empId)}</span>
          </div>`;
      })
      .join("");

    menu.querySelectorAll(".tsc-roster-opt").forEach((el) => {
      el.addEventListener("click", () => {
        inp.value = el.getAttribute("data-fullname") || "";
        menu.classList.remove("open");
        updateFilenamePreview();
      });
    });

    menu.classList.add("open");
  }

  /* --------------------------------------------------------------------------
     CAMERA, IMAGECAPTURE STILL-PHOTO API & REAR-LENS SWITCHER
     -------------------------------------------------------------------------- */
  async function refreshRearCameraList(activeDeviceId) {
    const lensBtn = document.getElementById("tsc-lens-btn");
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== "function") {
      lensBtn?.classList.add("hidden");
      return;
    }

    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = devices.filter((d) => d.kind === "videoinput" && d.deviceId);
      const rearOnly = videoInputs.filter((d) => !/front|user|selfie/i.test(d.label || ""));
      availableRearCameras = rearOnly.length > 0 ? rearOnly : videoInputs;

      if (activeDeviceId && availableRearCameras.some((c) => c.deviceId === activeDeviceId)) {
        selectedCameraId = activeDeviceId;
      } else if (!selectedCameraId && availableRearCameras.length > 0) {
        selectedCameraId = availableRearCameras[0].deviceId;
      }

      if (lensBtn && availableRearCameras.length > 1) {
        const idx = Math.max(
          0,
          availableRearCameras.findIndex((c) => c.deviceId === selectedCameraId)
        );
        lensBtn.textContent = `📷 ${idx + 1}/${availableRearCameras.length}`;
        lensBtn.title = `Active: ${availableRearCameras[idx]?.label || `Lens ${idx + 1}`} (Tap to switch rear lens)`;
        lensBtn.classList.remove("hidden");
      } else if (lensBtn) {
        lensBtn.classList.add("hidden");
      }
    } catch (_) {
      lensBtn?.classList.add("hidden");
    }
  }

  async function cycleRearCamera() {
    if (availableRearCameras.length < 2) return;
    const curIdx = availableRearCameras.findIndex((c) => c.deviceId === selectedCameraId);
    const nextIdx = curIdx >= 0 ? (curIdx + 1) % availableRearCameras.length : 1;
    selectedCameraId = availableRearCameras[nextIdx].deviceId;
    localStorage.setItem(CAMERA_STORAGE_KEY, selectedCameraId);
    await startRearCamera();
    showHudToast(`Switched to Lens ${nextIdx + 1}/${availableRearCameras.length}`);
  }

  async function startRearCamera() {
    stopCamera();
    const video = document.getElementById("tsc-video");
    const guide = document.getElementById("tsc-guide-wrap");
    const fallback = document.getElementById("tsc-cam-fallback");
    const torchBtn = document.getElementById("tsc-torch-btn");

    video.classList.remove("hidden");
    guide.classList.remove("hidden");
    fallback.classList.add("hidden");

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showCameraFallback("Live browser preview not available — tap Native Camera below.");
      return;
    }

    try {
      if (!selectedCameraId && navigator.mediaDevices.enumerateDevices) {
        const preDevices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
        const rearPre = preDevices.filter(
          (d) => d.kind === "videoinput" && d.deviceId && !/front|user|selfie/i.test(d.label || "")
        );
        if (rearPre.length > 0) {
          selectedCameraId = rearPre[0].deviceId;
        }
      }

      const videoConstraints = selectedCameraId
        ? {
            deviceId: { exact: selectedCameraId },
            width: { ideal: 2560 },
            height: { ideal: 1920 },
          }
        : {
            facingMode: { ideal: "environment" },
            width: { ideal: 2560 },
            height: { ideal: 1920 },
          };

      try {
        mediaStream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false,
        });
      } catch (firstErr) {
        if (selectedCameraId) {
          selectedCameraId = "";
          localStorage.removeItem(CAMERA_STORAGE_KEY);
          mediaStream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: "environment" },
              width: { ideal: 2560 },
              height: { ideal: 1920 },
            },
            audio: false,
          });
        } else {
          throw firstErr;
        }
      }

      video.srcObject = mediaStream;
      await video.play();

      videoTrack = mediaStream.getVideoTracks()[0] || null;
      imageCapture = null;

      if (videoTrack && typeof window.ImageCapture === "function") {
        try {
          imageCapture = new window.ImageCapture(videoTrack);
        } catch (_) {
          imageCapture = null;
        }
      }

      const activeSettings = videoTrack?.getSettings ? videoTrack.getSettings() : {};
      const activeId = activeSettings.deviceId || selectedCameraId || "";

      // Enforce 1x zoom & continuous autofocus on the active lens
      if (videoTrack && typeof videoTrack.getCapabilities === "function" && typeof videoTrack.applyConstraints === "function") {
        try {
          const caps = videoTrack.getCapabilities();
          const adv = [];
          if (caps && caps.zoom && typeof caps.zoom.min === "number") {
            adv.push({ zoom: Math.min(1, Math.max(caps.zoom.min, 1)) });
          }
          if (caps && Array.isArray(caps.focusMode) && caps.focusMode.includes("continuous")) {
            adv.push({ focusMode: "continuous" });
          }
          if (adv.length > 0) {
            await videoTrack.applyConstraints({ advanced: adv });
          }
        } catch (_) {}
      }

      await refreshRearCameraList(activeId);

      torchBtn.classList.remove("hidden");
      torchOn = false;
      syncTorchButtonUI();

      if (pendingTorchOn) {
        pendingTorchOn = false;
        try {
          await videoTrack.applyConstraints({ advanced: [{ torch: true }] });
          torchOn = true;
          saveLensCap(activeId, true);
          syncTorchButtonUI();
          showHudToast("Switched lens with LED Light ON");
        } catch (_) {
          torchOn = false;
          syncTorchButtonUI();
          showHudToast("Use 📸 Native Cam for real hardware flash");
        }
      }
    } catch (err) {
      pendingTorchOn = false;
      showCameraFallback(err.message || "Camera permission denied.");
    }
  }

  function showCameraFallback(msg) {
    document.getElementById("tsc-video").classList.add("hidden");
    document.getElementById("tsc-guide-wrap").classList.add("hidden");
    document.getElementById("tsc-torch-btn").classList.add("hidden");
    document.getElementById("tsc-lens-btn").classList.add("hidden");
    document.getElementById("tsc-cam-err-msg").textContent = msg;
    document.getElementById("tsc-cam-fallback").classList.remove("hidden");
  }

  function stopCamera() {
    if (mediaStream) {
      mediaStream.getTracks().forEach((t) => t.stop());
      mediaStream = null;
    }
    videoTrack = null;
    imageCapture = null;
    torchOn = false;
  }

  async function toggleTorch() {
    if (!videoTrack || typeof videoTrack.applyConstraints !== "function") {
      showHudToast("Tap 📸 Native Cam for full camera + flash");
      return;
    }

    const nextState = !torchOn;
    try {
      await videoTrack.applyConstraints({ advanced: [{ torch: nextState }] });
      torchOn = nextState;
      if (torchOn && selectedCameraId) saveLensCap(selectedCameraId, true);
      syncTorchButtonUI();
    } catch (_) {
      torchOn = false;
      syncTorchButtonUI();
      if (selectedCameraId) saveLensCap(selectedCameraId, false);

      // Automatically hop to the flash-capable rear lens and turn LED on
      if (nextState && availableRearCameras.length > 1) {
        const flashLens =
          availableRearCameras.find(
            (c) => c.deviceId !== selectedCameraId && lensCapsCache[c.deviceId]?.hasTorch === true
          ) || availableRearCameras.find((c) => c.deviceId !== selectedCameraId);

        if (flashLens) {
          pendingTorchOn = true;
          selectedCameraId = flashLens.deviceId;
          localStorage.setItem(CAMERA_STORAGE_KEY, selectedCameraId);
          await startRearCamera();
          return;
        }
      }
      showHudToast("Use 📸 Native Cam for full camera + flash");
    }
  }

  /* --------------------------------------------------------------------------
     STILL-PHOTO CAPTURE (IMAGECAPTURE.TAKEPHOTO + VIDEO FRAME FALLBACK)
     -------------------------------------------------------------------------- */
  async function blobToScaledCanvas(blob, maxDim = 2600) {
    if (typeof createImageBitmap === "function") {
      const bitmap = await createImageBitmap(blob);
      try {
        let w = bitmap.width;
        let h = bitmap.height;
        if (Math.max(w, h) > maxDim) {
          const ratio = maxDim / Math.max(w, h);
          w = Math.round(w * ratio);
          h = Math.round(h * ratio);
        }
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        canvas.getContext("2d").drawImage(bitmap, 0, 0, w, h);
        return canvas;
      } finally {
        if (typeof bitmap.close === "function") bitmap.close();
      }
    }

    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("Could not decode photo blob"));
        el.src = url;
      });
      let w = img.naturalWidth || img.width;
      let h = img.naturalHeight || img.height;
      if (Math.max(w, h) > maxDim) {
        const ratio = maxDim / Math.max(w, h);
        w = Math.round(w * ratio);
        h = Math.round(h * ratio);
      }
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      canvas.getContext("2d").drawImage(img, 0, 0, w, h);
      return canvas;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function captureFromVideo() {
    if (isCapturing) return;
    const video = document.getElementById("tsc-video");
    if (!video || !video.videoWidth || !video.videoHeight) {
      triggerNativeCameraCapture();
      return;
    }

    isCapturing = true;
    const shutterBtn = document.getElementById("tsc-shutter-btn");
    if (shutterBtn) shutterBtn.disabled = true;

    try {
      // Primary: True full-sensor still capture via ImageCapture API
      if (imageCapture && typeof imageCapture.takePhoto === "function") {
        try {
          const photoBlob = await imageCapture.takePhoto();
          const rawCanvas = await blobToScaledCanvas(photoBlob, 2600);
          addRawCanvasAsPage(rawCanvas);
          return;
        } catch (_) {}
      }

      // Fallback: High-res <video> stream frame capture
      const rawCanvas = document.createElement("canvas");
      rawCanvas.width = video.videoWidth;
      rawCanvas.height = video.videoHeight;
      rawCanvas.getContext("2d").drawImage(video, 0, 0, rawCanvas.width, rawCanvas.height);
      addRawCanvasAsPage(rawCanvas);
    } finally {
      isCapturing = false;
      const btnNow = document.getElementById("tsc-shutter-btn");
      if (btnNow) btnNow.disabled = false;
    }
  }

  async function ingestImageFileAsPage(file) {
    const rawCanvas = await blobToScaledCanvas(file, 2600);
    addRawCanvasAsPage(rawCanvas);
  }

  function addRawCanvasAsPage(rawCanvas) {
    const corners = detectDocumentCorners(rawCanvas);
    const pageObj = {
      rawCanvas,
      corners,
      filter: activeFilter,
      previewUrl: "",
      jpegBytes: null,
    };
    currentPages.push(pageObj);
    editingPageIndex = currentPages.length - 1;
    enterEditorView();
  }

  /* --------------------------------------------------------------------------
     AUTO 4-CORNER DOCUMENT DETECTION (FAST PURE-JS BRIGHTNESS + EDGE PASS)
     -------------------------------------------------------------------------- */
  function getDefaultGuideCorners(w, h) {
    const targetAspect = 8.5 / 11;
    let boxW = w * 0.88;
    let boxH = boxW / targetAspect;
    if (boxH > h * 0.90) {
      boxH = h * 0.90;
      boxW = boxH * targetAspect;
    }
    const left = (w - boxW) / 2;
    const top = (h - boxH) / 2;
    return [
      { x: left, y: top },
      { x: left + boxW, y: top },
      { x: left + boxW, y: top + boxH },
      { x: left, y: top + boxH },
    ];
  }

  function detectDocumentCorners(srcCanvas) {
    const srcW = srcCanvas.width;
    const srcH = srcCanvas.height;
    const fallback = getDefaultGuideCorners(srcW, srcH);

    try {
      const targetW = 240;
      const scale = targetW / srcW;
      const w = targetW;
      const h = Math.max(120, Math.round(srcH * scale));

      const tmp = document.createElement("canvas");
      tmp.width = w;
      tmp.height = h;
      const ctx = tmp.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(srcCanvas, 0, 0, w, h);

      const imgData = ctx.getImageData(0, 0, w, h).data;
      const lum = new Float32Array(w * h);
      const paperScore = new Uint8Array(w * h);

      let centerSum = 0;
      let centerCount = 0;
      const cx0 = Math.floor(w * 0.28);
      const cx1 = Math.floor(w * 0.72);
      const cy0 = Math.floor(h * 0.25);
      const cy1 = Math.floor(h * 0.75);

      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const r = imgData[i];
          const g = imgData[i + 1];
          const b = imgData[i + 2];
          const yVal = 0.299 * r + 0.587 * g + 0.114 * b;
          const maxC = Math.max(r, g, b);
          const minC = Math.min(r, g, b);
          const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
          lum[y * w + x] = yVal;

          if (x >= cx0 && x <= cx1 && y >= cy0 && y <= cy1 && sat < 0.28) {
            centerSum += yVal;
            centerCount++;
          }
        }
      }

      if (centerCount < 50) return fallback;
      const centerMean = centerSum / centerCount;
      if (centerMean < 95) return fallback;

      const thresh = Math.max(105, centerMean * 0.76);
      for (let y = 2; y < h - 2; y++) {
        for (let x = 2; x < w - 2; x++) {
          const idx = y * w + x;
          const i = idx * 4;
          const r = imgData[i];
          const g = imgData[i + 1];
          const b = imgData[i + 2];
          const maxC = Math.max(r, g, b);
          const minC = Math.min(r, g, b);
          const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
          if (lum[idx] >= thresh && sat < 0.34) {
            paperScore[idx] = 1;
          }
        }
      }

      const clean = new Uint8Array(w * h);
      let paperPixels = 0;
      for (let y = 3; y < h - 3; y++) {
        for (let x = 3; x < w - 3; x++) {
          const idx = y * w + x;
          if (!paperScore[idx]) continue;
          const neighbors =
            paperScore[idx - 1] +
            paperScore[idx + 1] +
            paperScore[idx - w] +
            paperScore[idx + w] +
            paperScore[idx - w - 1] +
            paperScore[idx + w + 1];
          if (neighbors >= 5) {
            clean[idx] = 1;
            paperPixels++;
          }
        }
      }

      const areaRatio = paperPixels / (w * h);
      if (areaRatio < 0.18 || areaRatio > 0.92) {
        return fallback;
      }

      let tl = null, tr = null, br = null, bl = null;
      let minSum = Infinity, maxSum = -Infinity;
      let maxDiff = -Infinity, minDiff = Infinity;

      for (let y = 3; y < h - 3; y++) {
        for (let x = 3; x < w - 3; x++) {
          if (!clean[y * w + x]) continue;
          const s = x + y;
          const d = x - y;
          if (s < minSum) { minSum = s; tl = { x, y }; }
          if (s > maxSum) { maxSum = s; br = { x, y }; }
          if (d > maxDiff) { maxDiff = d; tr = { x, y }; }
          if (d < minDiff) { minDiff = d; bl = { x, y }; }
        }
      }

      if (!tl || !tr || !br || !bl) return fallback;

      const topW = Math.hypot(tr.x - tl.x, tr.y - tl.y);
      const botW = Math.hypot(br.x - bl.x, br.y - bl.y);
      const leftH = Math.hypot(bl.x - tl.x, bl.y - tl.y);
      const rightH = Math.hypot(br.x - tr.x, br.y - tr.y);

      if (
        topW < w * 0.25 ||
        botW < w * 0.25 ||
        leftH < h * 0.25 ||
        rightH < h * 0.25
      ) {
        return fallback;
      }

      const inv = 1 / scale;
      return [
        { x: Math.round(tl.x * inv), y: Math.round(tl.y * inv) },
        { x: Math.round(tr.x * inv), y: Math.round(tr.y * inv) },
        { x: Math.round(br.x * inv), y: Math.round(br.y * inv) },
        { x: Math.round(bl.x * inv), y: Math.round(bl.y * inv) },
      ];
    } catch (_) {
      return fallback;
    }
  }

  /* --------------------------------------------------------------------------
     INTERACTIVE 4-CORNER EDITOR + ZOOM LOUPE
     -------------------------------------------------------------------------- */
  function enterEditorView() {
    document.getElementById("tsc-video").classList.add("hidden");
    document.getElementById("tsc-guide-wrap").classList.add("hidden");
    document.getElementById("tsc-cam-fallback").classList.add("hidden");
    document.getElementById("tsc-editor-wrap").classList.add("open");

    const pg = currentPages[editingPageIndex];
    if (pg) {
      activeFilter = pg.filter || activeFilter;
      syncFilterButtonState();
    }
    renderBottomBar();
    renderThumbStrip();
    requestAnimationFrame(renderCropCanvas);
  }

  function exitEditorToCamera() {
    editingPageIndex = -1;
    document.getElementById("tsc-editor-wrap").classList.remove("open");
    if (mediaStream) {
      document.getElementById("tsc-video").classList.remove("hidden");
      document.getElementById("tsc-guide-wrap").classList.remove("hidden");
    } else {
      startRearCamera();
    }
    renderBottomBar();
    renderThumbStrip();
  }

  function renderCropCanvas() {
    const pg = currentPages[editingPageIndex];
    if (!pg) return;
    const canvas = document.getElementById("tsc-crop-canvas");
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(200, Math.floor(rect.width * dpr));
    canvas.height = Math.max(200, Math.floor(rect.height * dpr));

    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const pad = 22 * dpr;
    const availW = canvas.width - pad * 2;
    const availH = canvas.height - pad * 2;
    const scale = Math.min(availW / pg.rawCanvas.width, availH / pg.rawCanvas.height);
    const drawW = pg.rawCanvas.width * scale;
    const drawH = pg.rawCanvas.height * scale;
    const drawX = (canvas.width - drawW) / 2;
    const drawY = (canvas.height - drawH) / 2;

    cropDisplayMetrics = { drawX, drawY, drawW, drawH, scale, dpr };

    ctx.drawImage(pg.rawCanvas, drawX, drawY, drawW, drawH);

    const pts = pg.corners.map((c) => ({
      x: drawX + c.x * scale,
      y: drawY + c.y * scale,
    }));

    ctx.save();
    ctx.fillStyle = "rgba(5, 8, 15, 0.55)";
    ctx.beginPath();
    ctx.rect(drawX, drawY, drawW, drawH);
    ctx.moveTo(pts[0].x, pts[0].y);
    ctx.lineTo(pts[3].x, pts[3].y);
    ctx.lineTo(pts[2].x, pts[2].y);
    ctx.lineTo(pts[1].x, pts[1].y);
    ctx.closePath();
    ctx.fill("evenodd");
    ctx.restore();

    ctx.save();
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 2.5 * dpr;
    ctx.beginPath();
    pts.forEach((p, idx) => {
      if (idx === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    ctx.closePath();
    ctx.stroke();

    const handleR = 13 * dpr;
    pts.forEach((p, idx) => {
      ctx.beginPath();
      ctx.arc(p.x, p.y, handleR, 0, Math.PI * 2);
      ctx.fillStyle = idx === dragCornerIdx ? "#22c55e" : "rgba(15, 22, 36, 0.9)";
      ctx.fill();
      ctx.lineWidth = 3 * dpr;
      ctx.strokeStyle = idx === dragCornerIdx ? "#ffffff" : "#38bdf8";
      ctx.stroke();
    });
    ctx.restore();

    if (dragCornerIdx >= 0 && pg.corners[dragCornerIdx]) {
      const c = pg.corners[dragCornerIdx];
      const loupeSize = 110 * dpr;
      const lx = dragCornerIdx === 0 || dragCornerIdx === 3 ? canvas.width - loupeSize - 14 * dpr : 14 * dpr;
      const ly = 14 * dpr;
      const srcPatch = 150;

      ctx.save();
      ctx.beginPath();
      ctx.arc(lx + loupeSize / 2, ly + loupeSize / 2, loupeSize / 2, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = "#000";
      ctx.fillRect(lx, ly, loupeSize, loupeSize);
      ctx.drawImage(
        pg.rawCanvas,
        c.x - srcPatch / 2,
        c.y - srcPatch / 2,
        srcPatch,
        srcPatch,
        lx,
        ly,
        loupeSize,
        loupeSize
      );
      ctx.strokeStyle = "#22c55e";
      ctx.lineWidth = 1.5 * dpr;
      ctx.beginPath();
      ctx.moveTo(lx + loupeSize / 2, ly);
      ctx.lineTo(lx + loupeSize / 2, ly + loupeSize);
      ctx.moveTo(lx, ly + loupeSize / 2);
      ctx.lineTo(lx + loupeSize, ly + loupeSize / 2);
      ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.beginPath();
      ctx.arc(lx + loupeSize / 2, ly + loupeSize / 2, loupeSize / 2, 0, Math.PI * 2);
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 3 * dpr;
      ctx.stroke();
      ctx.restore();
    }
  }

  function handleCropPointerDown(e) {
    const pg = currentPages[editingPageIndex];
    if (!pg) return;
    const canvas = document.getElementById("tsc-crop-canvas");
    const rect = canvas.getBoundingClientRect();
    const { drawX, drawY, scale, dpr } = cropDisplayMetrics;
    const px = (e.clientX - rect.left) * dpr;
    const py = (e.clientY - rect.top) * dpr;

    let bestIdx = -1;
    let bestDist = 42 * dpr;
    pg.corners.forEach((c, idx) => {
      const cx = drawX + c.x * scale;
      const cy = drawY + c.y * scale;
      const dist = Math.hypot(px - cx, py - cy);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = idx;
      }
    });

    if (bestIdx >= 0) {
      dragCornerIdx = bestIdx;
      canvas.setPointerCapture(e.pointerId);
      renderCropCanvas();
    }
  }

  function handleCropPointerMove(e) {
    if (dragCornerIdx < 0) return;
    const pg = currentPages[editingPageIndex];
    if (!pg) return;
    const canvas = document.getElementById("tsc-crop-canvas");
    const rect = canvas.getBoundingClientRect();
    const { drawX, drawY, scale, dpr } = cropDisplayMetrics;
    const px = (e.clientX - rect.left) * dpr;
    const py = (e.clientY - rect.top) * dpr;

    const rawX = Math.max(0, Math.min(pg.rawCanvas.width, (px - drawX) / scale));
    const rawY = Math.max(0, Math.min(pg.rawCanvas.height, (py - drawY) / scale));
    pg.corners[dragCornerIdx] = { x: rawX, y: rawY };
    renderCropCanvas();
  }

  function handleCropPointerUp(e) {
    if (dragCornerIdx < 0) return;
    const canvas = document.getElementById("tsc-crop-canvas");
    try {
      canvas.releasePointerCapture(e.pointerId);
    } catch (_) {}
    dragCornerIdx = -1;
    renderCropCanvas();
  }

  /* --------------------------------------------------------------------------
     4-POINT PERSPECTIVE WARP + BLUE-INK / WHITE-PAPER DOCUMENT FILTERS
     -------------------------------------------------------------------------- */
  function solveLinearSystem8(A, b) {
    const n = 8;
    const M = A.map((row, i) => [...row, b[i]]);
    for (let col = 0; col < n; col++) {
      let maxRow = col;
      for (let row = col + 1; row < n; row++) {
        if (Math.abs(M[row][col]) > Math.abs(M[maxRow][col])) maxRow = row;
      }
      [M[col], M[maxRow]] = [M[maxRow], M[col]];
      const pivot = M[col][col] || 1e-12;
      for (let j = col; j <= n; j++) M[col][j] /= pivot;
      for (let row = 0; row < n; row++) {
        if (row === col) continue;
        const factor = M[row][col];
        for (let j = col; j <= n; j++) M[row][j] -= factor * M[col][j];
      }
    }
    return M.map((row) => row[n]);
  }

  function computeInverseHomography(dstW, dstH, srcPts) {
    const dstPts = [
      { x: 0, y: 0 },
      { x: dstW, y: 0 },
      { x: dstW, y: dstH },
      { x: 0, y: dstH },
    ];
    const A = [];
    const b = [];
    for (let i = 0; i < 4; i++) {
      const dx = dstPts[i].x;
      const dy = dstPts[i].y;
      const sx = srcPts[i].x;
      const sy = srcPts[i].y;
      A.push([dx, dy, 1, 0, 0, 0, -dx * sx, -dy * sx]);
      b.push(sx);
      A.push([0, 0, 0, dx, dy, 1, -dx * sy, -dy * sy]);
      b.push(sy);
    }
    const h = solveLinearSystem8(A, b);
    return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
  }

  function renderProcessedPage(pageObj) {
    const srcCanvas = pageObj.rawCanvas;
    const srcW = srcCanvas.width;
    const srcH = srcCanvas.height;
    const srcCtx = srcCanvas.getContext("2d", { willReadFrequently: true });
    const srcData = srcCtx.getImageData(0, 0, srcW, srcH).data;

    const dstW = LETTER_W_PX;
    const dstH = LETTER_H_PX;
    const outCanvas = document.createElement("canvas");
    outCanvas.width = dstW;
    outCanvas.height = dstH;
    const outCtx = outCanvas.getContext("2d");
    const outImg = outCtx.createImageData(dstW, dstH);
    const out = outImg.data;

    const H = computeInverseHomography(dstW, dstH, pageObj.corners);
    const h0 = H[0], h1 = H[1], h2 = H[2];
    const h3 = H[3], h4 = H[4], h5 = H[5];
    const h6 = H[6], h7 = H[7], h8 = H[8];

    for (let y = 0; y < dstH; y++) {
      let numX = h1 * y + h2;
      let numY = h4 * y + h5;
      let den = h7 * y + h8;

      for (let x = 0; x < dstW; x++) {
        const invW = 1 / den;
        const sx = numX * invW;
        const sy = numY * invW;

        const x0 = sx | 0;
        const y0 = sy | 0;
        const dstIdx = (y * dstW + x) * 4;

        if (x0 >= 0 && y0 >= 0 && x0 < srcW - 1 && y0 < srcH - 1) {
          const fx = sx - x0;
          const fy = sy - y0;
          const w00 = (1 - fx) * (1 - fy);
          const w10 = fx * (1 - fy);
          const w01 = (1 - fx) * fy;
          const w11 = fx * fy;

          const i00 = (y0 * srcW + x0) * 4;
          const i10 = i00 + 4;
          const i01 = i00 + srcW * 4;
          const i11 = i01 + 4;

          out[dstIdx] = srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11;
          out[dstIdx + 1] = srcData[i00 + 1] * w00 + srcData[i10 + 1] * w10 + srcData[i01 + 1] * w01 + srcData[i11 + 1] * w11;
          out[dstIdx + 2] = srcData[i00 + 2] * w00 + srcData[i10 + 2] * w10 + srcData[i01 + 2] * w01 + srcData[i11 + 2] * w11;
          out[dstIdx + 3] = 255;
        } else {
          out[dstIdx] = 255;
          out[dstIdx + 1] = 255;
          out[dstIdx + 2] = 255;
          out[dstIdx + 3] = 255;
        }

        numX += h0;
        numY += h3;
        den += h6;
      }
    }

    const mode = pageObj.filter || activeFilter;
    if (mode !== "original") {
      const hist = new Uint32Array(256);
      let samples = 0;
      for (let i = 0; i < out.length; i += 32) {
        const inkLum = Math.round(0.38 * out[i] + 0.52 * out[i + 1] + 0.1 * out[i + 2]);
        hist[inkLum]++;
        samples++;
      }

      let cum = 0;
      let blackPt = 35;
      let whitePt = 215;
      for (let v = 0; v < 256; v++) {
        cum += hist[v];
        if (cum >= samples * 0.015) {
          blackPt = Math.min(95, v);
          break;
        }
      }
      cum = 0;
      for (let v = 255; v >= 0; v--) {
        cum += hist[v];
        if (cum >= samples * 0.18) {
          whitePt = Math.max(150, v);
          break;
        }
      }
      const span = Math.max(40, whitePt - blackPt);

      if (mode === "bw") {
        for (let i = 0; i < out.length; i += 4) {
          const lum = 0.38 * out[i] + 0.52 * out[i + 1] + 0.1 * out[i + 2];
          let norm = (lum - blackPt) / span;
          norm = Math.max(0, Math.min(1, norm));
          const boosted = norm > 0.72 ? 1 : norm < 0.25 ? norm * 0.45 : Math.pow(norm, 1.35);
          const g = Math.round(boosted * 255);
          out[i] = g;
          out[i + 1] = g;
          out[i + 2] = g;
        }
      } else if (mode === "enhanced") {
        for (let i = 0; i < out.length; i += 4) {
          const lum = 0.299 * out[i] + 0.587 * out[i + 1] + 0.114 * out[i + 2];
          if (lum >= whitePt * 0.94) {
            out[i] = 255;
            out[i + 1] = 255;
            out[i + 2] = 255;
          } else {
            const scaleC = 255 / span;
            out[i] = Math.max(0, Math.min(255, Math.round((out[i] - blackPt) * scaleC)));
            out[i + 1] = Math.max(0, Math.min(255, Math.round((out[i + 1] - blackPt) * scaleC)));
            out[i + 2] = Math.max(0, Math.min(255, Math.round((out[i + 2] - blackPt) * scaleC)));
          }
        }
      }
    }

    outCtx.putImageData(outImg, 0, 0);
    const dataUrl = outCanvas.toDataURL("image/jpeg", 0.84);
    const b64 = dataUrl.split(",")[1];
    const bin = atob(b64);
    const jpegBytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      jpegBytes[i] = bin.charCodeAt(i);
    }

    pageObj.previewUrl = dataUrl;
    pageObj.jpegBytes = jpegBytes;
    return pageObj;
  }

  /* --------------------------------------------------------------------------
     PURE-JS MULTI-PAGE PDF 1.4 BUILDER (US LETTER 612 x 792 PT)
     -------------------------------------------------------------------------- */
  function buildPdfFromJpegPages(pages) {
    const enc = new TextEncoder();
    const chunks = [];
    const offsets = [0];
    let byteLen = 0;

    function pushStr(str) {
      const b = enc.encode(str);
      chunks.push(b);
      byteLen += b.length;
    }

    function pushBytes(u8) {
      chunks.push(u8);
      byteLen += u8.length;
    }

    function startObj(objNum) {
      offsets[objNum] = byteLen;
      pushStr(`${objNum} 0 obj\n`);
    }

    function endObj() {
      pushStr(`\nendobj\n`);
    }

    pushStr("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");

    const pageCount = pages.length;
    startObj(1);
    pushStr("<< /Type /Catalog /Pages 2 0 R >>");
    endObj();

    const kidsRefs = [];
    for (let i = 0; i < pageCount; i++) {
      kidsRefs.push(`${3 + i * 3} 0 R`);
    }
    startObj(2);
    pushStr(`<< /Type /Pages /Kids [ ${kidsRefs.join(" ")} ] /Count ${pageCount} >>`);
    endObj();

    for (let i = 0; i < pageCount; i++) {
      const pg = pages[i];
      const pageObjNum = 3 + i * 3;
      const contentObjNum = pageObjNum + 1;
      const imgObjNum = pageObjNum + 2;

      startObj(pageObjNum);
      pushStr(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${LETTER_W_PT} ${LETTER_H_PT}] ` +
          `/Resources << /XObject << /Im0 ${imgObjNum} 0 R >> >> /Contents ${contentObjNum} 0 R >>`
      );
      endObj();

      const streamCmd = `q ${LETTER_W_PT} 0 0 ${LETTER_H_PT} 0 0 cm /Im0 Do Q`;
      startObj(contentObjNum);
      pushStr(`<< /Length ${streamCmd.length} >>\nstream\n${streamCmd}\nendstream`);
      endObj();

      startObj(imgObjNum);
      pushStr(
        `<< /Type /XObject /Subtype /Image /Width ${LETTER_W_PX} /Height ${LETTER_H_PX} ` +
          `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${pg.jpegBytes.length} >>\nstream\n`
      );
      pushBytes(pg.jpegBytes);
      pushStr("\nendstream");
      endObj();
    }

    const xrefOffset = byteLen;
    const totalObjs = offsets.length;
    pushStr(`xref\n0 ${totalObjs}\n`);
    pushStr("0000000000 65535 f \n");
    for (let i = 1; i < totalObjs; i++) {
      pushStr(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
    }
    pushStr(
      `trailer\n<< /Size ${totalObjs} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`
    );

    const pdfBytes = new Uint8Array(byteLen);
    let pos = 0;
    for (const c of chunks) {
      pdfBytes.set(c, pos);
      pos += c.length;
    }

    const blob = new Blob([pdfBytes], { type: "application/pdf" });
    return {
      bytes: pdfBytes,
      blob,
      mime: "application/pdf",
      sizeKB: Math.max(1, Math.round(pdfBytes.length / 1024)),
      pageCount,
    };
  }

  /* --------------------------------------------------------------------------
     UI RENDERING: THUMBNAIL STRIP & CONTEXTUAL BOTTOM BAR
     -------------------------------------------------------------------------- */
  function renderThumbStrip() {
    const strip = document.getElementById("tsc-thumb-strip");
    if (!strip) return;

    if (!currentPages.length) {
      strip.innerHTML = `<span style="font-size:12px;color:#94a3b8;font-weight:600;">Tap 📸 Native Cam for flash or snap below...</span>`;
      return;
    }

    const thumbsHtml = currentPages
      .map((pg, idx) => {
        const isActive = idx === editingPageIndex;
        const src = pg.previewUrl || pg.rawCanvas.toDataURL("image/jpeg", 0.45);
        return `
          <div class="tsc-thumb ${isActive ? "active" : ""}" data-idx="${idx}">
            <img src="${src}" alt="Page ${idx + 1}" />
            <span class="tsc-thumb-num">P${idx + 1}</span>
            <button type="button" class="tsc-thumb-del" data-del="${idx}" title="Remove Page">×</button>
          </div>`;
      })
      .join("");

    strip.innerHTML =
      thumbsHtml +
      `<button type="button" class="tsc-add-page-btn pro" id="tsc-strip-native-btn">+ 📸 Native Cam</button>` +
      `<button type="button" class="tsc-add-page-btn" id="tsc-strip-add-btn">+ Live Cam</button>`;

    strip.querySelectorAll(".tsc-thumb").forEach((el) => {
      el.addEventListener("click", (e) => {
        if (e.target.closest(".tsc-thumb-del")) return;
        editingPageIndex = Number(el.getAttribute("data-idx"));
        enterEditorView();
      });
    });

    strip.querySelectorAll(".tsc-thumb-del").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const idx = Number(btn.getAttribute("data-del"));
        currentPages.splice(idx, 1);
        if (!currentPages.length) {
          exitEditorToCamera();
        } else {
          editingPageIndex = Math.min(idx, currentPages.length - 1);
          enterEditorView();
        }
      });
    });

    document.getElementById("tsc-strip-native-btn").addEventListener("click", () => {
      if (editingPageIndex >= 0 && currentPages[editingPageIndex]) {
        renderProcessedPage(currentPages[editingPageIndex]);
      }
      triggerNativeCameraCapture();
    });

    document.getElementById("tsc-strip-add-btn").addEventListener("click", () => {
      if (editingPageIndex >= 0 && currentPages[editingPageIndex]) {
        renderProcessedPage(currentPages[editingPageIndex]);
      }
      exitEditorToCamera();
    });
  }

  function updateSavedPacketsBadge() {
    const badge = document.getElementById("tsc-saved-badge");
    if (!badge) return;
    if (sessionMode === "batch" && savedBatchPackets.length > 0) {
      badge.textContent = `${savedBatchPackets.length} Queued`;
      badge.classList.remove("hidden");
    } else {
      badge.classList.add("hidden");
    }
  }

  function renderBottomBar() {
    const bar = document.getElementById("tsc-bottombar");
    if (!bar) return;

    const totalPages = currentPages.length;
    const savedCount = savedBatchPackets.length;

    if (editingPageIndex >= 0 && currentPages[editingPageIndex]) {
      bar.innerHTML = `
        <button type="button" class="tsc-action-btn danger" id="tsc-retake-btn" style="flex:0.8;">Retake</button>
        <button type="button" class="tsc-action-btn secondary" id="tsc-keep-add-btn" style="flex:1.1;">Keep + Add Page</button>
        <button type="button" class="tsc-action-btn primary" id="tsc-keep-btn" style="flex:1.1;">Keep Page ✓</button>
      `;

      document.getElementById("tsc-retake-btn").addEventListener("click", () => {
        currentPages.splice(editingPageIndex, 1);
        exitEditorToCamera();
      });

      document.getElementById("tsc-keep-add-btn").addEventListener("click", () => {
        renderProcessedPage(currentPages[editingPageIndex]);
        exitEditorToCamera();
      });

      document.getElementById("tsc-keep-btn").addEventListener("click", () => {
        renderProcessedPage(currentPages[editingPageIndex]);
        editingPageIndex = -1;
        document.getElementById("tsc-editor-wrap").classList.remove("open");
        if (mediaStream) {
          document.getElementById("tsc-video").classList.remove("hidden");
          document.getElementById("tsc-guide-wrap").classList.remove("hidden");
        } else {
          startRearCamera();
        }
        renderThumbStrip();
        renderBottomBar();
      });
      return;
    }

    if (sessionMode === "single") {
      bar.innerHTML = `
        <div style="flex:1;font-size:12px;color:#94a3b8;font-weight:700;">
          ${totalPages ? `${totalPages} page${totalPages === 1 ? "" : "s"} ready` : "Snap page(s)"}
        </div>
        <button type="button" class="tsc-shutter-btn" id="tsc-shutter-btn" aria-label="Capture Page"></button>
        <button type="button" class="tsc-action-btn primary" id="tsc-finish-single-btn" style="flex:1;" ${totalPages ? "" : "disabled"}>
          Use PDF (${totalPages}p)
        </button>
      `;

      document.getElementById("tsc-shutter-btn").addEventListener("click", captureFromVideo);
      document.getElementById("tsc-finish-single-btn").addEventListener("click", finishSingleDocSession);
      return;
    }

    const totalPacketsReady = savedCount + (totalPages > 0 ? 1 : 0);
    bar.innerHTML = `
      <button type="button" class="tsc-action-btn secondary" id="tsc-save-next-btn" style="flex:1;" ${totalPages ? "" : "disabled"}>
        Save &amp; Scan Next
      </button>
      <button type="button" class="tsc-shutter-btn" id="tsc-shutter-btn" aria-label="Capture Page"></button>
      <button type="button" class="tsc-action-btn primary" id="tsc-finish-batch-btn" style="flex:1;" ${totalPacketsReady ? "" : "disabled"}>
        Done (${totalPacketsReady})
      </button>
    `;

    document.getElementById("tsc-shutter-btn").addEventListener("click", captureFromVideo);
    document.getElementById("tsc-save-next-btn").addEventListener("click", saveCurrentPacketAndScanNext);
    document.getElementById("tsc-finish-batch-btn").addEventListener("click", finishBatchSession);
  }

  /* --------------------------------------------------------------------------
     PACKET COMPILATION & COMPLETION HOOKS
     -------------------------------------------------------------------------- */
  function compileCurrentPagesToPdf(customNameRaw) {
    if (!currentPages.length) return null;
    for (let i = 0; i < currentPages.length; i++) {
      if (!currentPages[i].jpegBytes) {
        renderProcessedPage(currentPages[i]);
      }
    }
    const built = buildPdfFromJpegPages(currentPages);
    const name = buildFinalPdfFilename(customNameRaw);
    return {
      name,
      bytes: built.bytes,
      blob: built.blob,
      mime: built.mime,
      sizeKB: built.sizeKB,
      pageCount: built.pageCount,
    };
  }

  function saveCurrentPacketAndScanNext() {
    if (!currentPages.length) return;
    const driverInput = document.getElementById("tsc-driver-input");
    const packet = compileCurrentPagesToPdf(driverInput.value);
    if (!packet) return;

    savedBatchPackets.push(packet);
    currentPages = [];
    editingPageIndex = -1;
    driverInput.value = "";
    updateFilenamePreview();
    updateSavedPacketsBadge();
    renderThumbStrip();
    renderBottomBar();
  }

  function finishBatchSession() {
    if (currentPages.length > 0) {
      const driverInput = document.getElementById("tsc-driver-input");
      const packet = compileCurrentPagesToPdf(driverInput.value);
      if (packet) savedBatchPackets.push(packet);
    }
    const packets = [...savedBatchPackets];
    const cb = onCompleteCallback;
    closeScannerModal();
    if (typeof cb === "function" && packets.length > 0) {
      cb(packets);
    }
  }

  function finishSingleDocSession() {
    const packet = compileCurrentPagesToPdf("Doc");
    const cb = onCompleteCallback;
    closeScannerModal();
    if (typeof cb === "function" && packet) {
      cb(packet);
    }
  }

  function closeScannerModal() {
    stopCamera();
    pendingTorchOn = false;
    isCapturing = false;
    currentPages = [];
    savedBatchPackets = [];
    editingPageIndex = -1;
    dragCornerIdx = -1;
    const modal = document.getElementById("tags-scanner-modal");
    if (modal) {
      modal.classList.remove("open");
      document.getElementById("tsc-editor-wrap").classList.remove("open");
    }
  }

  /* --------------------------------------------------------------------------
     PUBLIC API ATTACHED TO window.TAGSScanner
     -------------------------------------------------------------------------- */
  window.TAGSScanner = {
    openForBatch({ roster = [], onBatchReady } = {}) {
      ensureScannerModal();
      sessionMode = "batch";
      rosterList = Array.isArray(roster) ? roster : [];
      onCompleteCallback = onBatchReady || null;
      currentPages = [];
      savedBatchPackets = [];
      editingPageIndex = -1;
      torchOn = false;

      document.getElementById("tsc-modal-title").textContent = "Scan";
      document.getElementById("tsc-namebar").classList.remove("hidden");
      document.getElementById("tsc-driver-input").value = "";
      updateFilenamePreview();
      updateSavedPacketsBadge();
      syncFilterButtonState();
      syncTorchButtonUI();
      renderThumbStrip();
      renderBottomBar();

      document.getElementById("tags-scanner-modal").classList.add("open");
      startRearCamera();
    },

    openForSingleDoc({ defaultTitle = "Document", onDocReady } = {}) {
      ensureScannerModal();
      sessionMode = "single";
      rosterList = [];
      onCompleteCallback = onDocReady || null;
      currentPages = [];
      savedBatchPackets = [];
      editingPageIndex = -1;
      torchOn = false;

      document.getElementById("tsc-modal-title").textContent = defaultTitle;
      document.getElementById("tsc-namebar").classList.add("hidden");
      updateSavedPacketsBadge();
      syncFilterButtonState();
      syncTorchButtonUI();
      renderThumbStrip();
      renderBottomBar();

      document.getElementById("tags-scanner-modal").classList.add("open");
      startRearCamera();
    },

    close: closeScannerModal,
  };
})();
