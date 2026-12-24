import type { Request, RequestHandler } from "express";
import { isIP } from "node:net";
import { localOnly } from "../localOnly.ts";

function forwarded(req: Request) {
  return Object.keys(req.headers).some(key => key === "forwarded" || key.startsWith("x-forwarded-"));
}

// Published loopback ports also serve SSH tunnels. Never identify an admin
// from forwarded headers. The production admin requires HTTP Basic separately.
export const direct: RequestHandler = (req, res, next) => {
  if (forwarded(req) || !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i.test(req.headers.host ?? "")) {
    res.sendStatus(403);
    return;
  }
  localOnly(req, res, next);
};

export function visitorAccess(origin = "", peer = ""): RequestHandler {
  if (!origin && !peer) return direct;
  const site = new URL(origin);
  if (!isIP(peer) || site.protocol !== "https:" || site.origin !== origin || !site.hostname.includes(".") ||
      isIP(site.hostname) || site.hostname.endsWith(".localhost")) {
    throw Error("不正确的 HTTPS 来源或代理 IP");
  }
  return (req, res, next) => {
    if (!forwarded(req)) return direct(req, res, next);
    const h = req.headers;
    // Do not enable Express trust proxy globally. Only the configured TCP
    // peer may assert the fixed HTTPS origin. X-Forwarded-For is never trusted.
    if (req.socket.remoteAddress !== peer || h.host !== site.host || h["x-forwarded-host"] !== site.host ||
        h["x-forwarded-proto"] !== "https" || h.forwarded !== undefined ||
        (h.origin !== undefined && h.origin !== site.origin) ||
        (h["sec-fetch-site"] === "cross-site" && !(req.path === "/" && h["sec-fetch-mode"] === "navigate"))) {
      res.sendStatus(403);
      return;
    }
    res.set("Cache-Control", "no-store");
    next();
  };
}
