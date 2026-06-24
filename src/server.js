const crypto = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { spawn } = require("node:child_process");

const express = require("express");
const multer = require("multer");
const ffmpegPath = require("ffmpeg-static");

const app = express();
const rootDir = path.resolve(__dirname, "..");
const publicDir = path.join(rootDir, "public");
const jobsDir = path.join(rootDir, "jobs");
const uploadDir = path.join(jobsDir, "uploads");
const outputDir = path.join(jobsDir, "outputs");
const port = Number(process.env.PORT || 5174);
const maxUploadMb = clampNumber(process.env.MAX_UPLOAD_MB, 1, 500, 50);
const maxUploadBytes = Math.round(maxUploadMb * 1024 * 1024);
const maxQueuedJobs = Math.round(clampNumber(process.env.MAX_QUEUED_JOBS, 1, 20, 3));
const maxConcurrentJobs = Math.round(clampNumber(process.env.MAX_CONCURRENT_JOBS, 1, 4, 1));
const outputTtlMinutes = clampNumber(process.env.OUTPUT_TTL_MINUTES, 1, 1440, 30);
const outputTtlMs = outputTtlMinutes * 60 * 1000;
const jobRecordTtlMs = Math.max(outputTtlMs * 2, 60 * 60 * 1000);

for (const dir of [jobsDir, uploadDir, outputDir]) {
  fs.mkdirSync(dir, { recursive: true });
}

const jobs = new Map();
let activeJobs = 0;

const upload = multer({
  storage: multer.diskStorage({
    destination: uploadDir,
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || "").toLowerCase() || ".mp4";
      cb(null, `${crypto.randomUUID()}${ext}`);
    }
  }),
  limits: {
    fileSize: maxUploadBytes
  },
  fileFilter: (_req, file, cb) => {
    if (!file.mimetype.startsWith("video/") && !/\.(mp4|mov|webm|mkv|avi)$/i.test(file.originalname || "")) {
      cb(new Error("Upload a video file."));
      return;
    }
    cb(null, true);
  }
});

app.use(express.static(publicDir));

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    ffmpeg: ffmpegPath,
    limits: publicLimits()
  });
});

app.get("/api/config", (_req, res) => {
  res.json(publicLimits());
});

app.post("/api/jobs", upload.single("video"), async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: "Missing video file." });
    return;
  }

  if (pendingJobCount() >= maxQueuedJobs) {
    await cleanupFile(req.file.path);
    res.status(429).json({ error: "The demo queue is full. Try again in a few minutes." });
    return;
  }

  const settings = readSettings(req.body);
  const jobId = crypto.randomUUID();
  const extension = settings.outputMode === "transparent" ? "webm" : "mp4";
  const outputPath = path.join(outputDir, `${jobId}.${extension}`);
  const job = {
    id: jobId,
    status: "queued",
    progress: 0,
    durationSeconds: null,
    processedSeconds: 0,
    inputPath: req.file.path,
    outputPath,
    outputName: `keyed-${Date.now()}.${extension}`,
    originalName: req.file.originalname,
    settings,
    createdAt: new Date().toISOString(),
    startedAt: null,
    finishedAt: null,
    error: null,
    stderrTail: ""
  };

  jobs.set(jobId, job);
  processQueue();
  res.status(202).json(publicJob(job));
});

app.get("/api/jobs/:id", (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) {
    res.status(404).json({ error: "Job not found." });
    return;
  }
  res.json(publicJob(job));
});

app.post("/api/jobs/:id/cancel", async (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) {
    res.status(404).json({ error: "Job not found." });
    return;
  }

  if (job.status === "queued") {
    job.status = "cancelled";
    job.finishedAt = new Date().toISOString();
    await cleanupFile(job.inputPath);
    res.json(publicJob(job));
    return;
  }

  if (job.process && !job.process.killed && job.status === "running") {
    job.status = "cancelled";
    job.process.kill("SIGTERM");
  }

  res.json(publicJob(job));
});

app.get("/api/jobs/:id/download", (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job || job.status !== "done") {
    res.status(404).json({ error: "Output is not ready." });
    return;
  }
  res.download(job.outputPath, job.outputName);
});

app.use((err, _req, res, _next) => {
  if (err.code === "LIMIT_FILE_SIZE") {
    res.status(413).json({ error: `Video is too large. This demo allows up to ${maxUploadMb} MB.` });
    return;
  }
  res.status(400).json({ error: err.message || "Request failed." });
});

app.listen(port, () => {
  console.log(`Background removal web app running at http://127.0.0.1:${port}`);
  console.log(`Upload limit: ${maxUploadMb} MB; concurrent jobs: ${maxConcurrentJobs}; queue size: ${maxQueuedJobs}`);
});

function readSettings(body) {
  const outputMode = body.outputMode === "solid" ? "solid" : "transparent";
  const keyColor = normalizeColor(body.keyColor, "00ff00");
  const backgroundColor = normalizeColor(body.backgroundColor, "111827");

  return {
    outputMode,
    keyColor,
    backgroundColor,
    similarity: clampNumber(body.similarity, 0.01, 1, 0.24),
    blend: clampNumber(body.blend, 0, 0.4, 0.08),
    crf: Math.round(clampNumber(body.crf, 8, 45, outputMode === "transparent" ? 28 : 20)),
    preserveAudio: body.preserveAudio === "true",
    despill: body.despill === "true"
  };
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

function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, number));
}

function pendingJobCount() {
  return [...jobs.values()].filter((job) => job.status === "queued" || job.status === "running").length;
}

function processQueue() {
  if (activeJobs >= maxConcurrentJobs) {
    return;
  }

  const nextJob = [...jobs.values()].find((job) => job.status === "queued");
  if (!nextJob) {
    return;
  }

  runJob(nextJob);
}

function runJob(job) {
  job.status = "running";
  job.startedAt = new Date().toISOString();
  activeJobs += 1;

  const args = buildFfmpegArgs(job);
  job.command = `${ffmpegPath} ${args.join(" ")}`;

  const child = spawn(ffmpegPath, args, {
    windowsHide: true,
    stdio: ["ignore", "ignore", "pipe"]
  });

  job.process = child;

  child.stderr.on("data", (chunk) => {
    const text = chunk.toString();
    job.stderrTail = `${job.stderrTail}${text}`.slice(-7000);
    updateProgress(job, text);
  });

  child.on("error", async (error) => {
    await cleanupFile(job.inputPath);
    await cleanupFile(job.outputPath);
    await finishJob(job, "error", error.message);
  });

  child.on("close", async (code) => {
    await cleanupFile(job.inputPath);

    if (job.status === "cancelled") {
      await cleanupFile(job.outputPath);
      await finishJob(job, "cancelled");
      return;
    }

    if (code === 0 && fs.existsSync(job.outputPath)) {
      job.progress = 1;
      await finishJob(job, "done");
      return;
    }

    await cleanupFile(job.outputPath);
    await finishJob(job, "error", `FFmpeg exited with code ${code}.`);
  });
}

async function finishJob(job, status, error = null) {
  if (job.finishedAt) {
    return;
  }

  activeJobs = Math.max(0, activeJobs - 1);
  job.status = status;
  job.error = error;
  job.finishedAt = new Date().toISOString();

  if (status === "done") {
    scheduleFileCleanup(job.outputPath, outputTtlMs);
  }

  const recordTimer = setTimeout(async () => {
    await cleanupFile(job.outputPath);
    jobs.delete(job.id);
  }, jobRecordTtlMs);
  recordTimer.unref?.();

  processQueue();
}

function scheduleFileCleanup(filePath, delayMs) {
  const fileTimer = setTimeout(async () => {
    await cleanupFile(filePath);
  }, delayMs);
  fileTimer.unref?.();
}

function publicLimits() {
  return {
    maxUploadMb,
    maxQueuedJobs,
    maxConcurrentJobs,
    outputTtlMinutes
  };
}

function buildFfmpegArgs(job) {
  const { settings } = job;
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

    const args = [
      "-y",
      "-hide_banner",
      "-i",
      job.inputPath,
      "-filter_complex",
      filter,
      "-map",
      "[v]"
    ];

    if (settings.preserveAudio) {
      args.push("-map", "0:a?", "-c:a", "aac", "-b:a", "160k");
    } else {
      args.push("-an");
    }

    args.push(
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      String(settings.crf),
      "-movflags",
      "+faststart",
      job.outputPath
    );
    return args;
  }

  const videoFilter = `${chroma.join(",")},format=yuva420p`;
  const args = [
    "-y",
    "-hide_banner",
    "-i",
    job.inputPath,
    "-vf",
    videoFilter,
    "-map",
    "0:v:0"
  ];

  if (settings.preserveAudio) {
    args.push("-map", "0:a?", "-c:a", "libopus", "-b:a", "128k");
  } else {
    args.push("-an");
  }

  args.push(
    "-c:v",
    "libvpx-vp9",
    "-pix_fmt",
    "yuva420p",
    "-auto-alt-ref",
    "0",
    "-row-mt",
    "1",
    "-b:v",
    "0",
    "-crf",
    String(settings.crf),
    job.outputPath
  );
  return args;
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

function updateProgress(job, text) {
  const durationMatch = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (durationMatch) {
    job.durationSeconds = parseTimestamp(durationMatch);
  }

  const timeMatches = [...text.matchAll(/time=\s*(\d+):(\d+):(\d+(?:\.\d+)?)/g)];
  if (!timeMatches.length || !job.durationSeconds) {
    return;
  }

  const current = parseTimestamp(timeMatches[timeMatches.length - 1]);
  job.processedSeconds = current;
  job.progress = Math.max(job.progress, Math.min(0.99, current / job.durationSeconds));
}

function parseTimestamp(match) {
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

function publicJob(job) {
  return {
    id: job.id,
    status: job.status,
    progress: job.progress,
    durationSeconds: job.durationSeconds,
    processedSeconds: job.processedSeconds,
    originalName: job.originalName,
    outputName: job.outputName,
    outputMode: job.settings.outputMode,
    error: job.error,
    stderrTail: job.status === "error" ? job.stderrTail : undefined,
    downloadUrl: job.status === "done" ? `/api/jobs/${job.id}/download` : null,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt
  };
}

async function cleanupFile(filePath) {
  if (!filePath) {
    return;
  }
  try {
    await fsp.unlink(filePath);
  } catch (error) {
    if (error.code !== "ENOENT") {
      console.warn(`Could not remove ${filePath}: ${error.message}`);
    }
  }
}
