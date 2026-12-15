// --------------------------------------------------
// Akto PCAP Analyzer - frontend application
// --------------------------------------------------

const dropzone = document.getElementById("dropzone");
const fileInput = document.getElementById("fileInput");
const browseButton = document.getElementById("browseButton");
const statusEl = document.getElementById("status");
const errorEl = document.getElementById("error");
const resultsEl = document.getElementById("results");
const resetButton = document.getElementById("resetButton");

const number = (value) => Number(value ?? 0).toLocaleString();
const getElement = (id) => document.getElementById(id);

function setText(id, value) {
  const element = getElement(id);
  if (!element) {
    console.warn(`Missing HTML element: #${id}`);
    return;
  }
  element.textContent = value;
}

// --------------------------------------------------
// FILE PICKER AND DROPZONE
// --------------------------------------------------

browseButton?.addEventListener("click", (event) => {
  event.stopPropagation();
  fileInput?.click();
});

dropzone?.addEventListener("click", (event) => {
  if (event.target.closest("button")) return;
  fileInput?.click();
});

dropzone?.addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    fileInput?.click();
  }
});

fileInput?.addEventListener("change", () => {
  const file = fileInput.files?.[0];
  if (file) analyzeFile(file);
});

["dragenter", "dragover"].forEach((eventName) => {
  dropzone?.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropzone.classList.add("dragover");
  });
});

["dragleave", "drop"].forEach((eventName) => {
  dropzone?.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropzone.classList.remove("dragover");
  });
});

dropzone?.addEventListener("drop", (event) => {
  const file = event.dataTransfer?.files?.[0];
  if (file) analyzeFile(file);
});

// --------------------------------------------------
// RESET
// --------------------------------------------------

resetButton?.addEventListener("click", () => {
  if (resultsEl) resultsEl.hidden = true;

  if (errorEl) {
    errorEl.hidden = true;
    errorEl.textContent = "";
  }

  if (fileInput) fileInput.value = "";

  if (statusEl) {
    statusEl.textContent = "Waiting for a file.";
    statusEl.classList.remove("loading");
  }

  dropzone?.focus();
});

// --------------------------------------------------
// UPLOAD AND ANALYSIS
// --------------------------------------------------

async function analyzeFile(file) {
  const extension = file.name.toLowerCase().split(".").pop();

  if (!["pcap", "pcapng"].includes(extension)) {
    showError("Choose a .pcap or .pcapng file.");
    return;
  }

  if (file.size > 100 * 1024 * 1024) {
    showError("The file is larger than the 100 MB upload limit.");
    return;
  }

  if (errorEl) {
    errorEl.hidden = true;
    errorEl.textContent = "";
  }

  if (resultsEl) resultsEl.hidden = true;

  if (statusEl) {
    statusEl.textContent =
      `Analyzing ${file.name}… This can take a little while.`;
    statusEl.classList.add("loading");
  }

  if (dropzone) {
    dropzone.style.pointerEvents = "none";
    dropzone.style.opacity = "0.6";
  }

  const formData = new FormData();
  formData.append("pcap", file);

  try {
    const response = await fetch("/analyze", {
      method: "POST",
      body: formData,
    });

    let payload;

    try {
      payload = await response.json();
    } catch {
      throw new Error("The server returned an invalid JSON response.");
    }

    if (!response.ok || payload.success === false) {
      throw new Error(
        payload.detail || payload.error || "Analysis failed."
      );
    }

    if (!payload.analysis) {
      console.error("Unexpected API response:", payload);
      throw new Error("The API response is missing the analysis object.");
    }

    console.log("API PAYLOAD:", payload);
    console.log("ANALYSIS:", payload.analysis);

    renderResults(payload.analysis);

    if (statusEl) {
      statusEl.textContent = "Analysis completed successfully.";
    }

    console.log("RENDER FUNCTION FINISHED");

  } catch (error) {
    console.error("Analysis failed:", error);

    showError(error.message || "An unexpected error occurred.");

    if (statusEl) {
      statusEl.textContent = "Analysis failed.";
    }

  } finally {
    if (statusEl) statusEl.classList.remove("loading");

    if (dropzone) {
      dropzone.style.pointerEvents = "auto";
      dropzone.style.opacity = "1";
    }
  }
}

// --------------------------------------------------
// MAIN RESULTS RENDERER
// --------------------------------------------------

function renderResults(data) {
  const traffic = data?.traffic_analytics;
  const security = data?.security_analytics;

  if (!traffic || !security) {
    console.error("Missing analytics sections:", data);
    throw new Error(
      "Analyzer response is missing traffic or security analytics."
    );
  }

  const trafficOverview = traffic.overview || {};
  const latency = traffic.latency || {};
  const trafficBytes = traffic.traffic || {};
  const trafficValidation = traffic.validation || {};

  const overview = security.overview || {};
  const sensitive = security.sensitive_data || {};
  const sensitiveTypes = sensitive.types || {};
  const burst = security.burst_detection || {};
  const validation = security.validation || {};
  const body = security.body_reconstruction || {};

  setText("resultFilename", data.file || "Analysis");

  // TRAFFIC OVERVIEW

  setText("completedRequests", number(trafficOverview.completed_requests));
  setText("requestsPerSecond", number(trafficOverview.requests_per_second));

  setText(
    "averageLatency",
    `${Number(latency.average_ms || 0).toFixed(3)} ms`
  );

  setText("totalBodyBytes", formatBytes(trafficBytes.total_body_bytes));
  setText("requestBytes", formatBytes(trafficBytes.request_body_bytes));
  setText("responseBytes", formatBytes(trafficBytes.response_body_bytes));
  setText("bodyBytes", formatBytes(trafficBytes.total_body_bytes));

  setText(
    "captureDuration",
    `${Number(trafficOverview.observed_duration_seconds || 0).toFixed(4)} s`
  );

  // LATENCY

  setText("latencyMin", `${Number(latency.min_ms || 0).toFixed(3)} ms`);
  setText("latencyMax", `${Number(latency.max_ms || 0).toFixed(3)} ms`);
  setText("latencyP50", `${Number(latency.p50_ms || 0).toFixed(3)} ms`);
  setText("latencyP90", `${Number(latency.p90_ms || 0).toFixed(3)} ms`);
  setText("latencyP95", `${Number(latency.p95_ms || 0).toFixed(3)} ms`);
  setText("latencyP99", `${Number(latency.p99_ms || 0).toFixed(3)} ms`);

  setText(
    "latencyValidation",
    `Latency records: ${number(trafficValidation.latency_records)} · HTTP transactions: ${number(trafficValidation.http_transactions)} · ${trafficValidation.counts_match ? "Counts match" : "Counts differ"}`
  );

  // HTTP DISTRIBUTIONS

  renderMethodRows(traffic.methods || {}, trafficOverview.total_requests);

  renderKeyValueList(
    "statusList",
    traffic.statuses || {},
    "No HTTP status codes found."
  );

  renderKeyValueList(
    "endpointList",
    traffic.endpoints || {},
    "No endpoints found.",
    true
  );

  // SECURITY OVERVIEW

  setText("totalRequests", number(overview.total_requests));
  setText("validRequests", number(overview.valid_requests));
  setText("flaggedRequests", number(overview.flagged_requests));
  setText("flaggedUsers", number(burst.flagged_users));

  // GREEN = VALID, RED = FLAGGED

  renderValidityDonut(
    overview.valid_requests,
    overview.flagged_requests,
    overview.total_requests
  );

  // SENSITIVE DATA

  setText("sensitiveTotal", number(sensitive.total));
  setText("emailCount", number(sensitiveTypes.email));
  setText("phoneCount", number(sensitiveTypes.phone));
  setText("ssnCount", number(sensitiveTypes.ssn));

  setText(
    "bodyMatches",
    `Request matches: ${number(sensitive.request_body_matches)} · Response matches: ${number(sensitive.response_body_matches)}`
  );

  // BURST DETECTION

  setText("burstTotal", number(burst.burst_requests));

  setText(
    "thresholdText",
    `Threshold: > ${number(burst.threshold_requests_per_second)} req/sec`
  );

  renderActorList(burst.actors || {});

  // SECURITY VALIDATION

  setText("invalidUnion", number(validation.invalid_union));
  setText("categoryOverlap", number(validation.category_overlap));
  setText("mappedChunks", number(body.mapped_chunks));
  setText("orphanChunks", number(body.orphan_chunks));

  const isConsistent =
    Number(validation.total_classified) ===
    Number(overview.total_requests);

  const validationStatus = getElement("validationStatus");

  if (validationStatus) {
    validationStatus.textContent = isConsistent
      ? "TOTALS RECONCILE"
      : "CHECK TOTALS";

    validationStatus.classList.toggle("red-pill", !isConsistent);
  }

  if (resultsEl) resultsEl.hidden = false;
}

// --------------------------------------------------
// HTTP METHOD TABLE
// --------------------------------------------------

function renderMethodRows(methods, totalRequests) {
  const methodRows = getElement("methodRows");
  if (!methodRows) return;

  methodRows.replaceChildren();

  const entries = Object.entries(methods || {}).sort((a, b) => {
    const countA = typeof a[1] === "number" ? a[1] : Number(a[1]?.count || 0);
    const countB = typeof b[1] === "number" ? b[1] : Number(b[1]?.count || 0);
    return countB - countA;
  });

  if (!entries.length) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 3;
    cell.textContent = "No HTTP methods found.";
    row.append(cell);
    methodRows.append(row);
    return;
  }

  for (const [method, stats] of entries) {
    const count =
      typeof stats === "number" ? stats : Number(stats?.count || 0);

    const percentage =
      stats && typeof stats === "object" && stats.percentage != null
        ? Number(stats.percentage)
        : Number(totalRequests) > 0
          ? (count / Number(totalRequests)) * 100
          : 0;

    const row = document.createElement("tr");

    for (const value of [method, number(count), `${percentage.toFixed(2)}%`]) {
      const cell = document.createElement("td");
      cell.textContent = value;
      row.append(cell);
    }

    methodRows.append(row);
  }
}

// --------------------------------------------------
// STATUS CODE AND ENDPOINT LISTS
// --------------------------------------------------

function renderKeyValueList(elementId, values, emptyMessage, isEndpoint = false) {
  const container = getElement(elementId);
  if (!container) return;

  container.replaceChildren();

  const entries = Object.entries(values || {}).slice(0, 8);

  if (!entries.length) {
    const empty = document.createElement("p");
    empty.className = "muted small";
    empty.textContent = emptyMessage;
    container.append(empty);
    return;
  }

  const maxValue = Math.max(
    1,
    ...entries.map(([, value]) => Number(value) || 0)
  );

  for (const [label, rawValue] of entries) {
    const value = Number(rawValue) || 0;

    const row = document.createElement("div");
    row.className = "data-row";

    const name = document.createElement("span");
    name.textContent = label;

    if (isEndpoint) name.className = "endpoint-name";

    const count = document.createElement("strong");
    count.textContent = number(value);

    row.append(name, count);

    if (isEndpoint) {
      const track = document.createElement("span");
      track.className = "endpoint-bar-track";
      track.setAttribute("aria-hidden", "true");

      const bar = document.createElement("span");
      bar.className = "endpoint-bar-fill";
      bar.style.width = `${(value / maxValue) * 100}%`;

      track.append(bar);
      row.append(track);
    }

    container.append(row);
  }
}

// --------------------------------------------------
// VALID VS. FLAGGED DONUT
// --------------------------------------------------

function renderValidityDonut(validValue, invalidValue, totalValue) {
  const valid = Math.max(0, Number(validValue) || 0);
  const invalid = Math.max(0, Number(invalidValue) || 0);

  const classifiedTotal = valid + invalid;
  const total = Math.max(0, Number(totalValue) || classifiedTotal);

  const validSegment = getElement("validDonutSegment");
  const invalidSegment = getElement("invalidDonutSegment");
  const centerValue = getElement("donutCenterValue");
  const centerLabel = getElement("donutCenterLabel");
  const validLegend = getElement("validLegendCount");
  const invalidLegend = getElement("invalidLegendCount");
  const donut = getElement("validityDonut");

  if (
    !validSegment || !invalidSegment ||
    !centerValue || !centerLabel ||
    !validLegend || !invalidLegend || !donut
  ) {
    console.warn("Donut chart markup is incomplete. Check index.html.");
    return;
  }

  const validPercent =
    classifiedTotal > 0 ? (valid / classifiedTotal) * 100 : 0;

  const invalidPercent =
    classifiedTotal > 0 ? (invalid / classifiedTotal) * 100 : 0;

  // GREEN SEGMENT

  validSegment.setAttribute(
    "stroke-dasharray",
    `${validPercent} ${100 - validPercent}`
  );

  validSegment.setAttribute("stroke-dashoffset", "0");

  // RED SEGMENT

  invalidSegment.setAttribute(
    "stroke-dasharray",
    `${invalidPercent} ${100 - invalidPercent}`
  );

  invalidSegment.setAttribute(
    "stroke-dashoffset",
    `${-validPercent}`
  );

  // LEGEND COUNTS

  validSegment.setAttribute("aria-label", `${number(valid)} valid requests`);
  invalidSegment.setAttribute("aria-label", `${number(invalid)} flagged requests`);

  validLegend.textContent = number(valid);
  invalidLegend.textContent = number(invalid);

  // CENTER TEXT

  const showCenter = (value, label) => {
    centerValue.textContent = number(value);
    centerLabel.textContent = label;
  };

  const showTotal = () => showCenter(total, "TOTAL REQUESTS");
  const showValid = () => showCenter(valid, "VALID REQUESTS");
  const showInvalid = () => showCenter(invalid, "FLAGGED REQUESTS");

  // HOVER + KEYBOARD INTERACTION

  validSegment.onmouseenter = showValid;
  validSegment.onfocus = showValid;
  validSegment.onmouseleave = showTotal;
  validSegment.onblur = showTotal;

  invalidSegment.onmouseenter = showInvalid;
  invalidSegment.onfocus = showInvalid;
  invalidSegment.onmouseleave = showTotal;
  invalidSegment.onblur = showTotal;

  donut.setAttribute(
    "aria-label",
    `${number(valid)} valid requests and ${number(invalid)} flagged requests`
  );

  showTotal();
}

// Expose chart function for browser-console testing.
window.renderValidityDonut = renderValidityDonut;

// --------------------------------------------------
// ACTOR BREAKDOWN
// --------------------------------------------------

function renderActorList(actorData) {
  const actorList = getElement("actorList");
  if (!actorList) return;

  actorList.replaceChildren();

  const actors = Object.entries(actorData || {}).sort(
    (a, b) => Number(b[1]?.requests || 0) - Number(a[1]?.requests || 0)
  );

  if (!actors.length) {
    actorList.className = "actor-list muted small";
    actorList.textContent = "No actor-tagged requests found.";
    return;
  }

  actorList.className = "actor-list";

  for (const [actorId, actor] of actors) {
    const row = document.createElement("div");
    row.className = "actor-row";

    const name = document.createElement("span");
    name.className = "actor-name";
    name.textContent = actorId;

    const meta = document.createElement("span");
    meta.className = `actor-meta ${actor.flagged ? "flagged" : "safe"}`;

    const rate = actor.rate_is_infinite
      ? "∞"
      : Number(actor.requests_per_second || 0).toFixed(2);

    meta.textContent =
      `${number(actor.requests)} req · ${rate}/sec · ${actor.flagged ? "FLAGGED" : "OK"}`;

    row.append(name, meta);
    actorList.append(row);
  }
}

// --------------------------------------------------
// FORMATTING AND ERRORS
// --------------------------------------------------

function formatBytes(value) {
  const bytes = Number(value) || 0;

  if (bytes < 1024) return `${number(bytes)} B`;

  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(2)} KB`;
  }

  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function showError(message) {
  if (!errorEl) return;

  errorEl.textContent = message;
  errorEl.hidden = false;
}