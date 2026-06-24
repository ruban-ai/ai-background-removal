import { FFmpeg } from "https://unpkg.com/@ffmpeg/ffmpeg@0.12.15/dist/esm/index.js";
import { fetchFile, toBlobURL } from "https://unpkg.com/@ffmpeg/util@0.12.2/dist/esm/index.js";

const FFMPEG_CORE_BASE = "https://unpkg.com/@ffmpeg/core@0.12.10/dist/esm";
const BROWSER_LIMIT_MB = 150;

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
let outputUrl = null;
let ffmpeg = null;
let ffmpegLoaded = false;
let processing = false;

init();

function init() {
  announceBrowserMode();
  bindFileDrop();
  bindControls();
  bindProcessing();
}

function announceBrowserMode() {
  elements.serverStatus.textContent = "Browser mode";
  elements.serverStatus.className = "status-pill ready";
  elements.fileMeta.textContent = `MP4, MOV, WebM, MKV, AVI up to ${BROWSER_LIMIT_MB} MB`;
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
    updateOutputControls(true);
  });
  updateOutputControls(false);
}

function bindProcessing() {
  elements.form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!selectedFile || processing) {
      return;
    }

    setBusy(true);
    resetProgress("Preparing browser engine", 0);
    clearDownload();

    try {
      await ensureFfmpegLoaded();
      await processInBrowser();
    } catch (error) {
      const message = readableError(error);
      resetProgress(message, 0);
    } finally {
      setBusy(false);
    }
  });

  elements.cancelButton.addEventListener("click", () => {
    if (!processing || !ffmpeg) {
      return;
    }
    ffmpeg.terminate();
    ffmpeg = null;
    ffmpegLoaded = false;
    processing = false;
    setBusy(false);
    resetProgress("Cancelled", 0);
  });
}

function setFile(file) {
  const maxBytes = BROWSER_LIMIT_MB * 1024 * 1024;
  if (file.size > maxBytes) {
    selectedFile = null;
    elements.processButton.disabled = true;
    elements.fileMeta.textContent = `${file.name} is larger than ${BROWSER_LIMIT_MB} MB`;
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
  clearDownload();
}

async function ensureFfmpegLoaded() {
  if (ffmpegLoaded && ffmpeg) {
    return;
  }

  ffmpeg = new FFmpeg();
  ffmpeg.on("progress", ({ progress }) => {
    if (!processing) {
      return;
    }
    const safeProgress = Math.max(0, Math.min(0.99, Number(progress || 0)));
    resetProgress("Processing in browser", safeProgress);
  });

  ffmpeg.on("log", ({ message }) => {
    if (/frame=|time=|speed=/.test(message)) {
      elements.jobStatus.textContent = "Processing in browser";
    }
  });

  resetProgress("Loading FFmpeg WASM", 0);
  await ffmpeg.load({
    classWorkerURL: `${window.location.origin}/vendor/ffmpeg/worker.js`,
    coreURL: await toBlobURL(`${FFMPEG_CORE_BASE}/ffmpeg-core.js`, "text/javascript"),
    wasmURL: await toBlobURL(`${FFMPEG_CORE_BASE}/ffmpeg-core.wasm`, "application/wasm")
  });
  ffmpegLoaded = true;
}

async function processInBrowser() {
  processing = true;

  const settings = readSettings();
  const inputName = `input${extensionFor(selectedFile.name, ".mp4")}`;
  const outputName = `keyed-${Date.now()}.${settings.outputMode === "transparent" ? "webm" : "mp4"}`;

  resetProgress("Loading video into browser memory", 0.02);
  await ffmpeg.writeFile(inputName, await fetchFile(selectedFile));

  resetProgress("Processing in browser", 0.04);
  const exitCode = await ffmpeg.exec(buildFfmpegArgs(inputName, outputName, settings));
  if (exitCode !== 0) {
    throw new Error(`FFmpeg failed with exit code ${exitCode}.`);
  }

  resetProgress("Preparing download", 0.98);
  const data = await ffmpeg.readFile(outputName);
  if (!data || data.length === 0) {
    throw new Error("FFmpeg did not create a valid output file.");
  }
  const mimeType = settings.outputMode === "transparent" ? "video/webm" : "video/mp4";
  outputUrl = URL.createObjectURL(new Blob([data], { type: mimeType }));

  elements.downloadLink.href = outputUrl;
  elements.downloadLink.download = outputName;
  elements.downloadLink.textContent = `Download ${settings.outputMode === "transparent" ? "WebM" : "MP4"}`;
  elements.downloadLink.hidden = false;

  await safeDelete(inputName);
  await safeDelete(outputName);

  processing = false;
  resetProgress("Complete", 1);
}

function readSettings() {
  const outputMode = elements.outputMode.value === "transparent" ? "transparent" : "solid";
  return {
    outputMode,
    keyColor: normalizeColor(elements.keyColor.value, "00ff00"),
    backgroundColor: normalizeColor(elements.backgroundColor.value, "111827"),
    similarity: clampNumber(elements.similarity.value, 0.01, 1, 0.24),
    blend: clampNumber(elements.blend.value, 0, 0.4, 0.08),
    crf: Math.round(clampNumber(elements.crf.value, 8, 45, outputMode === "transparent" ? 32 : 23)),
    preserveAudio: elements.preserveAudio.checked,
    despill: elements.despill.checked
  };
}

function buildFfmpegArgs(inputName, outputName, settings) {
  const key = `0x${settings.keyColor}`;
  const chroma = [`chromakey=${key}:${settings.similarity}:${settings.blend}`];

  if (settings.despill) {
    chroma.push(`despill=type=${guessSpillType(settings.keyColor)}`);
  }

  if (settings.outputMode === "solid") {
    const foreground = `${chroma.join(",")},format=rgba`;
    const filter = [
      "[0:v]split=2[src][base]",
      `[src]${foreground}[fg]`,
      `[base]drawbox=x=0:y=0:w=iw:h=ih:color=0x${settings.backgroundColor}:t=fill[bg]`,
      "[bg][fg]overlay=shortest=1:format=auto,format=yuv420p,setsar=1[v]"
    ].join(";");

    const args = ["-i", inputName, "-filter_complex", filter, "-map", "[v]"];

    if (settings.preserveAudio) {
      args.push("-map", "0:a?", "-c:a", "aac", "-b:a", "128k");
    } else {
      args.push("-an");
    }

    args.push(
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-tune",
      "zerolatency",
      "-crf",
      String(settings.crf),
      "-movflags",
      "+faststart",
      outputName
    );
    return args;
  }

  const args = ["-i", inputName, "-vf", `${chroma.join(",")},format=yuva420p`, "-map", "0:v:0"];

  if (settings.preserveAudio) {
    args.push("-map", "0:a?", "-c:a", "libopus", "-b:a", "96k");
  } else {
    args.push("-an");
  }

  args.push(
    "-c:v",
    "libvpx",
    "-pix_fmt",
    "yuva420p",
    "-auto-alt-ref",
    "0",
    "-deadline",
    "realtime",
    "-cpu-used",
    "8",
    "-b:v",
    "1M",
    "-crf",
    String(settings.crf),
    outputName
  );
  return args;
}

async function safeDelete(fileName) {
  try {
    await ffmpeg.deleteFile(fileName);
  } catch (_error) {
    // The in-browser filesystem may already have released the file after termination.
  }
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

function updateOutputControls(resetCrf) {
  const solid = elements.outputMode.value === "solid";
  elements.backgroundControl.hidden = !solid;

  if (resetCrf) {
    elements.crf.value = solid ? "23" : "32";
    elements.crfValue.textContent = elements.crf.value;
  }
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

function resetProgress(status, progress) {
  const percent = Math.round(Math.max(0, Math.min(1, progress)) * 100);
  elements.jobStatus.textContent = status;
  elements.jobPercent.textContent = `${percent}%`;
  elements.progressBar.style.width = `${percent}%`;
}

function setBusy(busy) {
  processing = busy;
  elements.processButton.disabled = busy || !selectedFile;
  elements.cancelButton.disabled = !busy;
}

function clearDownload() {
  elements.downloadLink.hidden = true;
  elements.downloadLink.removeAttribute("href");
  if (outputUrl) {
    URL.revokeObjectURL(outputUrl);
    outputUrl = null;
  }
}

function normalizeColor(value, fallback) {
  let text = String(value || "").trim().replace(/^#/, "").replace(/^0x/i, "");
  if (/^[0-9a-f]{3}$/i.test(text)) {
    text = text.split("").map((char) => char + char).join("");
  }
  if (!/^[0-9a-f]{6}$/i.test(text)) {
    return fallback;
  }
  return text.toLowerCase();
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

function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, number));
}

function guessSpillType(hex) {
  const red = Number.parseInt(hex.slice(0, 2), 16);
  const green = Number.parseInt(hex.slice(2, 4), 16);
  const blue = Number.parseInt(hex.slice(4, 6), 16);

  if (blue > green && blue > red) {
    return "blue";
  }
  return "green";
}

function extensionFor(name, fallback) {
  const extension = name.match(/\.[a-z0-9]+$/i)?.[0]?.toLowerCase();
  return extension || fallback;
}

function rgbToHex(red, green, blue) {
  return `#${[red, green, blue]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("")}`;
}

function readableError(error) {
  const message = String(error?.message || error || "Processing failed.");
  if (/memory|out of bounds|allocation/i.test(message)) {
    return "Browser ran out of memory. Try a shorter or smaller video.";
  }
  if (/SharedArrayBuffer|cross-origin/i.test(message)) {
    return "Browser security headers are missing. Check Netlify headers and redeploy.";
  }
  return message;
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
