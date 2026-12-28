import multer from "multer";
import path from "path";

// The file name decides the ending, so it has to fit the type
const EXTENSIONS = {
  "image/jpeg": [".jpg", ".jpeg"],
  "image/jpg": [".jpg", ".jpeg"],
  "image/png": [".png"],
  "image/webp": [".webp"],
  "image/svg+xml": [".svg"],
  "image/gif": [".gif"],
  "video/mp4": [".mp4", ".m4v"],
  "video/webm": [".webm"],
  "video/ogg": [".ogg", ".ogv"],
  "video/quicktime": [".mov", ".qt"],
  "application/pdf": [".pdf"],
};

// Use memory storage so we can send the file buffer directly to S3
const storage = multer.memoryStorage();

// File filter to allow common image types, videos, and PDFs
function fileFilter(req, file, cb) {
  const extension = path.extname(file.originalname).toLowerCase();

  if (EXTENSIONS[file.mimetype]?.includes(extension)) {
    cb(null, true);
  } else {
    const error = new Error("Only images (.jpg, .png, .webp, .svg, .gif), videos (.mp4, .webm, .ogg, .mov) and PDF documents are allowed");
    error.status = 400;
    cb(error, false);
  }
}

// Multer upload instance with a generous 200MB limit (videos and large whitepaper PDFs)
export const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: 200 * 1024 * 1024, // 200MB
  },
});

// How each type of file starts. Text formats such as SVG have no fixed start.
const SIGNATURES = {
  ".jpg": (b) => b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])),
  ".png": (b) => b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])),
  ".gif": (b) => b.toString("latin1", 0, 4) === "GIF8",
  ".webp": (b) => b.toString("latin1", 8, 12) === "WEBP",
  ".pdf": (b) => b.toString("latin1", 0, 1024).includes("%PDF-"),
};
SIGNATURES[".jpeg"] = SIGNATURES[".jpg"];

/**
 * Throws when a file is not really what its name says.
 */
export function assertGenuineFile(file) {
  const looksRight = SIGNATURES[path.extname(file.originalname).toLowerCase()];
  if (looksRight && !looksRight(file.buffer)) {
    const error = new Error(`"${file.originalname}" is damaged or not the type of file its name says.`);
    error.status = 400;
    throw error;
  }
}
