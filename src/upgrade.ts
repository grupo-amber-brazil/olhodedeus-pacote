// Pedido de troca de protocolo (`Upgrade: websocket`). O HttpInstrumentation só observa o evento `request` do servidor, e
// o Next atende `upgrade` por outro caminho, que também roda o middleware. Sem isto, bastava mandar o cabeçalho para o
// request não deixar linha.
import { context, propagation, ROOT_CONTEXT, SpanKind, trace } from "@opentelemetry/api";
import http, { type IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

import { godeyeRequestHook } from "./request-hook.js";

const JA_OBSERVADO = Symbol.for("godeye.upgrade");

/** Status da primeira linha que o servidor escreve no socket: `HTTP/1.1 101 Switching Protocols`. */
function statusDa(resposta: unknown): number | undefined {
  const inicio = typeof resposta === "string" ? resposta.slice(0, 16) : Buffer.isBuffer(resposta) ? resposta.toString("latin1", 0, 16) : "";
  const m = /^HTTP\/1\.[01] (\d{3})/.exec(inicio);
  return m ? Number(m[1]) : undefined;
}

function abrirSpan(req: IncomingMessage, socket: Duplex) {
  const contexto = propagation.extract(ROOT_CONTEXT, req.headers);
  const span = trace.getTracer("godeye-upgrade").startSpan(
    `${req.method} upgrade`,
    { kind: SpanKind.SERVER, attributes: { "http.method": req.method ?? "GET", "http.target": req.url ?? "/" } },
    contexto,
  );
  const userAgent = req.headers["user-agent"];
  if (userAgent) span.setAttribute("http.user_agent", userAgent);

  const terminar = span.end.bind(span);
  godeyeRequestHook(span, req);
  // Só a resposta ou o fim do socket terminam este span: ver `terminaSoComDesfecho`.
  span.end = () => {};
  let acabou = false;
  const fim = (status?: number) => {
    if (acabou) return;
    acabou = true;
    if (status) span.setAttribute("http.status_code", status);
    terminar();
  };
  const escrever = socket.write;
  socket.write = function (this: Duplex, ...args: unknown[]) {
    socket.write = escrever;
    fim(statusDa(args[0]));
    return Reflect.apply(escrever, this, args) as boolean;
  } as typeof socket.write;
  socket.once("close", () => fim());
  return trace.setSpan(contexto, span);
}

export function observarUpgrades(): void {
  const prototipo = http.Server.prototype as unknown as Record<PropertyKey, unknown>;
  if (prototipo[JA_OBSERVADO]) return;
  prototipo[JA_OBSERVADO] = true;
  const original = http.Server.prototype.emit;
  http.Server.prototype.emit = function (this: http.Server, evento: string | symbol, ...args: unknown[]) {
    const seguir = () => Reflect.apply(original, this, [evento, ...args]) as boolean;
    if (evento !== "upgrade") return seguir();
    let contexto;
    try {
      contexto = abrirSpan(args[0] as IncomingMessage, args[1] as Duplex);
    } catch {
      return seguir();
    }
    return context.with(contexto, seguir);
  } as typeof http.Server.prototype.emit;
}
