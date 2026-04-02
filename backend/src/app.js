import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import path from "path";
import { apiRouter } from "./routes.js";

dotenv.config();

export function createApp() {
  const app = express();

  app.use(
    cors({
      origin: process.env.FRONTEND_ORIGIN || "http://localhost:5173",
      credentials: true,
    }),
  );

  app.use(express.json({ limit: "5mb" }));

  app.get("/healthz", (_req, res) => {
    res.json({ ok: true });
  });

  app.use("/api", apiRouter);
  // Compatibility with the deliverables spec (also serve at `/upload`, `/analyze`, `/suggestions`).
  app.use(apiRouter);

  // Serve uploaded videos if needed for the player/debugging.
  // Note: production should use a proper object store/CDN.
  const uploadsDir = path.resolve(process.cwd(), "uploads");
  app.use("/uploads", express.static(uploadsDir));

  return app;
}

