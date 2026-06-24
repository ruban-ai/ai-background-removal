const elements = {
  serverStatus: document.querySelector("#serverStatus"),
  dropZone: document.querySelector("#dropZone"),
  videoInput: document.querySelector("#videoInput"),
  fileMeta: document.querySelector("#fileMeta"),
  previewVideo: document.querySelector("#previewVideo"),
  emptyPreview: document.querySelector("#emptyPreview"),
  form: document.querySelector("#processForm"),
  outputMode: document.querySelector("#outputMode"),
  keyColor: document.querySelector("#keyColor"),
  keyHex: document.querySelector("#keyHex"),
  backgroundControl: document.querySelector("#backgroundControl"),
  backgroundColor: document.querySelector("#backgroundColor"),
  backgroundHex: document.querySelector("#backgroundHex"),
  similarity: document.querySelector("#similarity"),
  similarityValue: document.querySelector("#similarityValue"),
  blend: document.querySelector("#blend"),
  blendValue: document.querySelector("#blendValue"),
  crf: document.querySelector("#crf"),
  crfValue: document.querySelector("#crfValue"),
  despill: document.querySelector("#despill"),
  preserveAudio: document.querySelector("#preserveAudio"),
  processButton: document.querySelector("#processButton"),
  cancelButton: document.querySelector("#cancelButton"),
  jobStatus: document.querySelector("#jobStatus"),
  jobPercent: document.querySelector("#jobPercent"),
  progressBar: document.querySelector("#progressBar"),
  downloadLink: document.querySelector("#downloadLink")
};

let selectedFile = null;
let objectUrl = null;
let activeJobId = null;
let pollTimer = null;
let appConfig = {
  maxUploadMb: 50
};

init();

function init() {
  checkHealth();
  bindFileDrop();
  bindControls();
  bindProcessing();
}

async function checkHealth() {
  try {
    const response = await fetch("/api/health");
    if (!response.ok) {
      throw new Error("Server check failed.");
    }
    const payload = await response.json();
    appConfig = payload.limits || appConfig;
    elements.serverStatus.textContent = payload.ffmpeg ? "FFmpeg ready" : "FFmpeg missing";
    elements.serverStatus.className = payload.ffmpeg ? "status-pill ready" : "status-pill error";
    if (!selectedFile) {
      elements.fileMeta.textContent = `MP4, MOV, WebM, MKV, AVI up to ${appConfig.maxUploadMb} MB`;
    }
  } catch (error) {
    elements.serverStatus.textContent = "Server offline";
    elements.serverStatus.className = "status-pill error";
  }
}

function bindFileDrop() {
  elements.videoInput.addEventListener("change", () => {
    const [file] = elements.videoInput.files;
    if (file) {
      setFile(file);
    }
  });

  for (const eventName of ["dragenter", "dragover"]) {
    elements.dropZone.addEventListener(eventName, (event) => {
      event.preventDefault();
      elements.dropZone.classList.add("dragging");
    });
  }

  for (const eventName of ["dragleave", "drop"]) {
    elements.dropZone.addEventListener(eventName, (event) => {
      event.preventDefault();
      elements.dropZone.classList.remove("dragging");
    });
  }

  elements.dropZone.addEventListener("drop", (event) => {
    const [file] = event.dataTransfer.files;
    if (file) {
      setFile(file);
    }
  });

  elements.previewVideo.addEventListener("click", sampleVideoColor);
}

function bindControls() {
  syncColorPair(elements.keyColor, elements.keyHex);
  syncColorPair(elements.backgroundColor, elements.backgroundHex);

  bindSlider(elements.similarity, elements.similarityValue);
  bindSlider(elements.blend, elements.blendValue);
  bindSlider(elements.crf, elements.crfValue);

  elements.outputMode.addEventListener("change", () => {
    const solid = elements.outputMode.value === "solid";
    elements.backgroundControl.hidden = !solid;
    elements.crf.value = solid ? "20" : "28";
    elements.crfValue.textContent = elements.crf.value;
  });
  elements.backgroundControl.hidden = true;
}

function bindProcessing() {
  elements.form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!selectedFile) {
      return;
    }

    stopPolling();
    setBusy(true);
    resetProgress("Uploading", 0);
    elements.downloadLink.hidden = true;
    elements.downloadLink.removeAttribute("href");

    const formData = new FormData();
    formData.append("video", selectedFile);
    formData.append("outputMode", elements.outputMode.value);
    formData.append("keyColor", elements.keyColor.value);
    formData.append("backgroundColor", elements.backgroundColor.value);
    formData.append("similarity", elements.similarity.value);
    formData.append("blend", elements.blend.value);
    formData.append("crf", elements.crf.value);
    formData.append("despill", String(elements.despill.checked));
    formData.append("preserveAudio", String(elements.preserveAudio.checked));

    try {
      const response = await fetch("/api/jobs", {
        method: "POST",
        body: formData
      });
      const payload = await response.json();
      if (!response.ok) {
        throw new Error(payload.error || "Upload failed.");
      }

      activeJobId = payload.id;
      updateFromJob(payload);
      pollTimer = window.setInterval(pollJob, 700);
    } catch (error) {
      setBusy(false);
      resetProgress(error.message, 0);
    }
  });

  elements.cancelButton.addEventListener("click", async () => {
    if (!activeJobId) {
      return;
    }
    await fetch(`/api/jobs/${activeJobId}/cancel`, { method: "POST" });
    stopPolling();
    setBusy(false);
    resetProgress("Cancelled", 0);
    activeJobId = null;
  });
}

function setFile(file) {
  const maxBytes = (appConfig.maxUploadMb || 50) * 1024 * 1024;
  if (file.size > maxBytes) {
    selectedFile = null;
    elements.processButton.disabled = true;
    elements.fileMeta.textContent = `${file.name} is larger than ${appConfig.maxUploadMb} MB`;
    resetProgress("Choose a smaller video", 0);
    return;
  }

  selectedFile = file;
  elements.processButton.disabled = false;
  elements.fileMeta.textContent = `${file.name} - ${formatBytes(file.size)}`;
  elements.emptyPreview.classList.add("hidden");
  elements.previewVideo.classList.add("loaded");

  if (objectUrl) {
    URL.revokeObjectURL(objectUrl);
  }
  objectUrl = URL.createObjectURL(file);
  elements.previewVideo.src = objectUrl;
  elements.previewVideo.load();

  resetProgress("Ready", 0);
  elements.downloadLink.hidden = true;
}

function syncColorPair(colorInput, textInput) {
  colorInput.addEventListener("input", () => {
    textInput.value = colorInput.value;
  });

  textInput.addEventListener("input", () => {
    const normalized = normalizeHex(textInput.value);
    if (normalized) {
      colorInput.value = normalized;
      textInput.value = normalized;
    }
  });
}

function bindSlider(input, output) {
  input.addEventListener("input", () => {
    output.textContent = input.value;
  });
}

function sampleVideoColor(event) {
  const video = elements.previewVideo;
  if (!video.videoWidth || !video.videoHeight) {
    return;
  }

  const rect = video.getBoundingClientRect();
  const x = Math.round((event.clientX - rect.left) * (video.videoWidth / rect.width));
  const y = Math.round((event.clientY - rect.top) * (video.videoHeight / rect.height));
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  const [red, green, blue] = context.getImageData(x, y, 1, 1).data;
  const hex = rgbToHex(red, green, blue);
  elements.keyColor.value = hex;
  elements.keyHex.value = hex;
}

async function pollJob() {
  if (!activeJobId) {
    return;
  }

  try {
    const response = await fetch(`/api/jobs/${activeJobId}`);
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || "Job not found.");
    }
    updateFromJob(payload);

    if (["done", "error", "cancelled"].includes(payload.status)) {
      stopPolling();
      setBusy(false);
      if (payload.status !== "done") {
        activeJobId = null;
      }
    }
  } catch (error) {
    stopPolling();
    setBusy(false);
    resetProgress(error.message, 0);
  }
}

function updateFromJob(job) {
  const progress = Math.max(0, Math.min(1, Number(job.progress || 0)));
  const percent = Math.round(progress * 100);
  elements.progressBar.style.width = `${percent}%`;
  elements.jobPercent.textContent = `${percent}%`;

  if (job.status === "done") {
    elements.jobStatus.textContent = "Complete";
    elements.downloadLink.href = job.downloadUrl;
    elements.downloadLink.download = job.outputName;
    elements.downloadLink.hidden = false;
    return;
  }

  if (job.status === "error") {
    elements.jobStatus.textContent = job.error || "Processing failed";
    return;
  }

  if (job.status === "running") {
    elements.jobStatus.textContent = job.durationSeconds
      ? `Processing ${formatTime(job.processedSeconds)} / ${formatTime(job.durationSeconds)}`
      : "Processing";
    return;
  }

  elements.jobStatus.textContent = job.status;
}

function resetProgress(status, progress) {
  const percent = Math.round(progress * 100);
  elements.jobStatus.textContent = status;
  elements.jobPercent.textContent = `${percent}%`;
  elements.progressBar.style.width = `${percent}%`;
}

function setBusy(busy) {
  elements.processButton.disabled = busy || !selectedFile;
  elements.cancelButton.disabled = !busy;
}

function stopPolling() {
  if (pollTimer) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

function normalizeHex(value) {
  const trimmed = value.trim();
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  if (/^[0-9a-f]{6}$/i.test(trimmed)) {
    return `#${trimmed.toLowerCase()}`;
  }
  return null;
}

function rgbToHex(red, green, blue) {
  return `#${[red, green, blue]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("")}`;
}

function formatBytes(bytes) {
  const units = ["B", "KB", "MB", "GB"];
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function formatTime(seconds) {
  const safeSeconds = Math.max(0, Math.floor(seconds || 0));
  const minutes = Math.floor(safeSeconds / 60);
  const rest = safeSeconds % 60;
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}
