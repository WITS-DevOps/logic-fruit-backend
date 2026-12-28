// Simple, friendly error handler middleware
export function errorHandler(err, req, res, next) {
  console.error("❌ Error:", err.message);

  // Multer file size error
  if (err.code === "LIMIT_FILE_SIZE") {
    return res.status(400).json({
      success: false,
      message: "File is too large. Maximum allowed size is 50MB.",
    });
  }

  if (res.headersSent) return next(err);

  // Messages of unexpected errors can reveal how the server works, so they stay in its log
  const status = err.status || 500;
  res.status(status).json({
    success: false,
    message: status < 500 && err.message ? err.message : "An unexpected error occurred on the server.",
  });
}
