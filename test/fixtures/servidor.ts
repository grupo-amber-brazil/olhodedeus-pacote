// Processo à parte: o registro do OTel é global, e cada registro precisa de um processo limpo.
//   node servidor.js <web|worker>
// Imprime a porta. `/com-etapa` abre um span SERVER interno que termina antes da linha de fora, como o Next faz.
import { createRequire } from "node:module";
import { SpanKind, trace } from "@opentelemetry/api";

const modo = process.argv[2];
if (modo === "web") {
  process.env.NEXT_RUNTIME = "nodejs";
  const { registerGodeye } = await import("../../src/register-web.js");
  await registerGodeye({ source: "teste-web", timeoutMs: 5000 });
} else {
  const { registerGodeyeWorker } = await import("../../src/register-worker.js");
  await registerGodeyeWorker({ source: "teste-worker", timeoutMs: 5000 });
}

const http = createRequire(import.meta.url)("node:http") as typeof import("node:http");
const servidor = http.createServer((req, res) => {
  const url = req.url ?? "";
  if (url.startsWith("/com-etapa")) {
    trace.getTracer("next.js").startSpan("etapa", {
      kind: SpanKind.SERVER,
      attributes: { "http.method": "GET", "http.route": "/etapa", "http.status_code": 200 },
    }).end();
  }
  if (url.startsWith("/lanca")) {
    setTimeout(() => req.socket.destroy(), 20);
    throw new Error("falhou");
  }
  const espera = url.startsWith("/lento") ? 150 : 0;
  setTimeout(() => res.end("ok"), espera);
});
process.on("uncaughtException", () => {});
servidor.on("upgrade", (req, socket) => {
  if (req.url === "/ws-aceito") socket.write("HTTP/1.1 101 Switching Protocols\r\n\r\n");
  if (req.url === "/ws-recusado") return void socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
  if (req.url === "/ws-sem-rota") return;
  socket.end();
});
servidor.listen(0, "127.0.0.1", () => {
  const endereco = servidor.address();
  if (endereco && typeof endereco === "object") process.stdout.write(`PORTA=${endereco.port}\n`);
});
