import type { RequestHandler } from "express";

// Both development listeners stay local. Roles are determined by the listener,
// never by a header or query parameter supplied by the browser.
export const localOnly: RequestHandler = (req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  if (!["localhost", "127.0.0.1", "[::1]"].includes(req.hostname) ||
      req.headers["sec-fetch-site"] === "cross-site" ||
      (req.headers.origin && req.headers.origin !== "http://" + req.headers.host)) {
    res.status(403).json({ error: "仅允许本机同源访问" });
    return;
  }
  next();
};
