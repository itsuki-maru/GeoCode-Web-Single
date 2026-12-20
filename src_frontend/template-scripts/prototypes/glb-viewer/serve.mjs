import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { pathToFileURL } from "node:url";

// LAN 公開時もディレクトリや GLB を配信せず、ビルド済みの HTML だけを返す。
export function createViewerServer() {
  const html = readFileSync(new URL("./dist/index.html", import.meta.url));
  return createServer((request, response) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }
    if (request.url !== "/" && request.url !== "/index.html") {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": html.length,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    response.end(request.method === "HEAD" ? undefined : html);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const lan = process.argv.slice(2).includes("--lan");
  const port = 4189;
  createViewerServer().listen(port, lan ? "0.0.0.0" : "127.0.0.1", () => {
    console.log(`この PC で開く  http://127.0.0.1:${port}/`);
    if (lan) {
      console.log("同じ LAN の iPad で、この PC の接続先に対応する URL を開いてください。");
      for (const entry of Object.values(networkInterfaces()).flat()) {
        if (entry?.family === "IPv4" && !entry.internal) {
          console.log(`  http://${entry.address}:${port}/`);
        }
      }
    }
    console.log("Ctrl+C で停止します。");
  });
}
