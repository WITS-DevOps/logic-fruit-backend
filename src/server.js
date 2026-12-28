import express from "express";
import cors from "cors";
import "dotenv/config";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

import { connectDB } from "./config/db.js";
import { isS3Configured } from "./config/s3.js";
import { isLocalStorageActive } from "./config/storageMode.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { protectApi } from "./middleware/adminSession.js";
import {
  isAllowedOrigin,
  neverRunScripts,
  onlyOwnRecords,
  requireKnownOrigin,
  securityHeaders,
} from "./middleware/security.js";

import blogRoutes from "./routes/blogRoutes.js";
import newsRoutes from "./routes/newsRoutes.js";
import whitepaperRoutes from "./routes/whitepaperRoutes.js";
import productRoutes from "./routes/productRoutes.js";
import uploadRoutes from "./routes/uploadRoutes.js";
import jobRoutes from "./routes/jobRoutes.js";
import inquiryRoutes from "./routes/inquiryRoutes.js";
import consentRoutes from "./routes/consentRoutes.js";
import emailRoutes from "./routes/emailRoutes.js";
import emailTemplateRoutes from "./routes/emailTemplateRoutes.js";
import adminAuthRoutes from "./routes/adminAuthRoutes.js";
import { generateDynamicSitemapXml } from "./services/sitemapService.js";


const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Initialize Express app
const app = express();
app.disable("x-powered-by");
const PORT = process.env.PORT || 5000;

// Connect to Database
connectDB();

app.use(securityHeaders);

// Middleware: CORS
// Only our own websites (plus CLIENT_URL and STAGING_URL) can use this API from a browser
app.use(
  cors({
    origin: (origin, callback) => callback(null, !origin || isAllowedOrigin(origin)),
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "X-Requested-With", "X-Environment", "X-CMS-Request"],
  })
);

// Middleware: only public routes are open, everything else needs a CMS login
app.use("/api", requireKnownOrigin, protectApi);

// Middleware: Body parsers
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Serve local uploads folder statically
app.use(
  "/uploads",
  express.static(path.join(__dirname, "../uploads"), {
    setHeaders: (res) => neverRunScripts(res, res.getHeader("Content-Type")),
  })
);

// Legacy WordPress uploads redirect (Redirects old email PDF links directly to media streaming endpoint)
app.get(["/wp-content/uploads/*", "/uploads/legacy-wp/*"], (req, res) => {
  const filename = path.basename(req.path);
  res.redirect(301, `/api/upload/media/legacy-wp/${filename}`);
});

// Root Endpoint (Quick status check for browser & monitoring)
app.get("/", (req, res) => {
  res.json({
    status: "ok",
    name: "Logic Fruit Backend API",
    platform: "Node Server",
    healthCheck: "/api/health",
  });
});

// System Health Check Endpoint
app.get("/api/health", (req, res) => {
  const isLocal = isLocalStorageActive();
  res.json({
    status: "ok",
    message: "Logic Fruit Backend API is running smoothly",
    // Technical details are only for people who are signed in
    ...(req.isAdmin && {
      mode: isLocal ? "local" : "aws",
      database: isLocal
        ? "Local File Storage (backend/data/local_db.json)"
        : `AWS DynamoDB (${process.env.DYNAMODB_TABLE_NAME || "logicfruit_cms"})`,
      storage: isLocal
        ? "Local Storage (/uploads)"
        : (isS3Configured() ? `AWS S3 (${process.env.AWS_S3_BUCKET_NAME})` : "AWS S3 (Not configured)"),
      email: process.env.SMTP_USER
        ? `Configured (${process.env.SMTP_USER})`
        : "Not configured",
    }),
    timestamp: new Date().toISOString(),
  });
});

// API Routes
app.use("/api/admin", adminAuthRoutes);
app.use("/api/upload", uploadRoutes);
app.use("/api/blogs", onlyOwnRecords("blog"), blogRoutes);
app.use("/api/news", onlyOwnRecords("news"), newsRoutes);
app.use("/api/whitepapers", onlyOwnRecords("whitepaper"), whitepaperRoutes);
app.use("/api/products", onlyOwnRecords("product"), productRoutes);
app.use("/api/jobs", onlyOwnRecords("job"), jobRoutes);
app.use("/api/inquiries", onlyOwnRecords("inquiry"), inquiryRoutes);
app.use("/api/consents", onlyOwnRecords("consent"), consentRoutes);
app.use("/api/email", emailRoutes);
app.use("/api/email-templates", emailTemplateRoutes);


// Dynamic Sitemap Endpoint (used by Vite frontend & Googlebot)
app.get("/api/sitemap.xml", async (req, res) => {
  try {
    const xml = await generateDynamicSitemapXml();
    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.send(xml);
  } catch (err) {
    console.error("❌ Could not generate sitemap:", err.message);
    res.status(500).json({ success: false, message: "Could not generate sitemap" });
  }
});

// 404 Handler
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: `API Route ${req.originalUrl} not found`,
  });
});

// Global Error Handler
app.use(errorHandler);

// Start Server
app.listen(PORT, () => {
  console.log(`🚀 Server running on http://localhost:${PORT}`);
  console.log(`📊 Health Check: http://localhost:${PORT}/api/health`);
});

export default app;
