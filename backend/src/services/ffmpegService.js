import { spawn } from "node:child_process";

function spawnAsync(cmd, args, { cwd, env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      env,
      windowsHide: true,
    });

    let stderr = "";
    let stdout = "";
    child.stderr.on("data", (d) => {
      stderr += d.toString();
    });
    child.stdout.on("data", (d) => {
      stdout += d.toString();
    });

    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) return resolve({ stdout, stderr, code });
      const err = new Error(`ffmpeg exited with code ${code}`);
      err.stderr = stderr;
      reject(err);
    });
  });
}

export async function runFfmpeg(args) {
  const ffmpegBin = process.env.FFMPEG_BIN || "ffmpeg";
  return spawnAsync(ffmpegBin, args);
}

export async function extractFrames({ inputPath, outputDir, fps, width = 160, height = 90 }) {
  // fps can be an integer or a rational like "1/2".
  const fpsFilter = `fps=${fps}`;
  const scaleFilter = height ? `scale=${width}:${height}` : `scale=${width}:-1`;

  const args = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    inputPath,
    "-vf",
    `${fpsFilter},${scaleFilter}`,
    "-q:v",
    "2",
    `${outputDir}/frame_%06d.jpg`,
  ];
  await runFfmpeg(args);
}

export async function detectScenes({ inputPath, threshold = 0.4 }) {
  // Uses ffmpeg's scene detection filter; parses `pts_time:` from showinfo.
  const args = [
    "-hide_banner",
    "-loglevel",
    "info",
    "-i",
    inputPath,
    "-vf",
    `select='gt(scene,${threshold})',showinfo`,
    "-an",
    "-f",
    "null",
    "-",
  ];
  const { stderr } = await runFfmpeg(args);

  const times = [];
  const regex = /pts_time:([0-9]+(?:\.[0-9]+)?)/g;
  let match;
  while ((match = regex.exec(stderr)) !== null) {
    const t = Number.parseFloat(match[1]);
    if (Number.isFinite(t)) times.push(t);
  }

  // showinfo can print duplicates; keep unique-ish and sort
  times.sort((a, b) => a - b);
  const unique = [];
  const eps = 0.25;
  for (const t of times) {
    if (unique.length === 0) unique.push(t);
    else if (Math.abs(unique[unique.length - 1] - t) > eps) unique.push(t);
  }
  return unique;
}

