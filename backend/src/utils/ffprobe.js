import { execFile } from "node:child_process";

function execFileAsync(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(err);
      resolve({ stdout, stderr });
    });
  });
}

export async function getDurationSec(filePath) {
  const ffprobeBin = process.env.FFPROBE_BIN || "ffprobe";
  const args = [
    "-v",
    "error",
    "-show_entries",
    "format=duration",
    "-of",
    "default=noprint_wrappers=1:nokey=1",
    filePath,
  ];

  const { stdout } = await execFileAsync(ffprobeBin, args);
  const parsed = Number.parseFloat(String(stdout).trim());
  return parsed;
}

