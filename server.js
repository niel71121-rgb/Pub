const http = require("http");
const fs = require("fs");
const path = require("path");

const pages = new Map([
  ["/", "index.html"],
  ["/index.html", "index.html"],
  ["/produk.html", "produk.html"]
]);
const port = Number(process.env.PORT || 3000);

http.createServer((req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD" }).end("Method not allowed");
    return;
  }

  const filename = pages.get(new URL(req.url, "http://localhost").pathname);
  if (!filename) {
    res.writeHead(404).end("Not found");
    return;
  }

  const filePath = path.join(__dirname, filename);
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "X-Content-Type-Options": "nosniff"
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  const stream = fs.createReadStream(filePath);
  stream.on("error", () => {
    if (!res.headersSent) res.writeHead(500);
    res.end("Could not read page");
  });
  stream.pipe(res);
}).listen(port, () => {
  console.log(`SERENIA tersedia di http://localhost:${port}`);
});
