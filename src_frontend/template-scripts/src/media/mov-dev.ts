import { createReadStream } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";

// Vite開発時もWorkerは同一オリジンに限定し、ビルド済みのJSとWasmをそのまま使う。
export function serveMovAsset(req: IncomingMessage, res: ServerResponse, next: () => void) {
  const name =
    /^\/assets\/(mov-ffmpeg-[\w.-]+\.(?:js|wasm|zip)|geocode-frontend-sources\.zip|template-third-party-licenses\.txt)$/.exec(
      req.url ?? "",
    )?.[1];
  if (!name) return next();
  const source = createReadStream(new URL(`../../dist/${name}`, import.meta.url));
  source.on("error", () => {
    res.statusCode = 404;
    res.end("Run npm run build in template-scripts first.");
  });
  const types: Record<string, string> = {
    js: "application/javascript",
    wasm: "application/wasm",
    zip: "application/zip",
    txt: "text/plain; charset=utf-8",
  };
  res.setHeader("Content-Type", types[name.split(".").pop()!]!);
  if (name.endsWith(".zip")) res.setHeader("Content-Disposition", "attachment");
  source.pipe(res);
}
