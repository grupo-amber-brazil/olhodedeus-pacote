// De quem é o request: IP do visitante, IP da conexão e localização.
//
// ⚠️ Este módulo importa `node:net`. No lado do Next ele só entra por `await import()` (register-web.ts): com import
// estático, o `next build` de app com middleware quebra com `UnhandledSchemeError: Reading from "node:net"`.
// `index.ts` e `span-processor.ts` não podem importá-lo.
import { SpanKind, SpanStatusCode, type Span } from "@opentelemetry/api";
import { isIP } from "node:net";
import type { ClientRequest, IncomingHttpHeaders, IncomingMessage } from "node:http";

import { ehDoCloudflare } from "./cloudflare-ranges.js";
import { setTraceEnrichment, type GeoDoRequest } from "./user-context.js";
import { guardarNoSpan, type DadosDoRequest } from "./request-data.js";

/** Tira espaço e porta, desfaz o IPv4 mapeado em IPv6. `undefined` para o que não é IP ou traz zona (`fe80::1%eth0`). */
export function normalizarIp(valor: string | undefined): string | undefined {
  let ip = valor?.trim();
  if (!ip || ip.includes("%")) return undefined;
  const comColchete = /^\[([^\]]+)\](?::\d+)?$/.exec(ip);
  if (comColchete) ip = comColchete[1];
  else if (/^[\d.]+:\d+$/.test(ip)) ip = ip.slice(0, ip.indexOf(":"));
  ip = ip.replace(/^::ffff:(?=[\d.]+$)/i, "");
  return isIP(ip) === 0 ? undefined : ip;
}

function texto(headers: IncomingHttpHeaders, nome: string): string | undefined {
  const v = headers[nome];
  return Array.isArray(v) ? v.join(", ") : v;
}

/**
 * Quem abriu a conexão com o balanceador: o último item do `x-forwarded-for`, que o balanceador acrescenta. Os itens
 * antes dele foram escritos por quem chamou. Sem o cabeçalho, o endereço do socket.
 */
function ipDaConexao(request: IncomingMessage): string | undefined {
  const ultimo = texto(request.headers, "x-forwarded-for")?.split(",").pop();
  return normalizarIp(ultimo) ?? normalizarIp(request.socket?.remoteAddress);
}

/** Apaga do mapa por trace a localização que outro request, com o mesmo `traceparent`, tenha deixado. */
const SEM_GEO: { [K in keyof Required<GeoDoRequest>]: undefined } = {
  geoCountry: undefined,
  geoRegion: undefined,
  geoRegionCode: undefined,
  geoCity: undefined,
  geoContinent: undefined,
  geoLat: undefined,
  geoLon: undefined,
  geoPostalCode: undefined,
  geoTimezone: undefined,
};

function curto(valor: string | undefined, max: number): string | undefined {
  const v = valor?.trim();
  return v && v.length <= max ? v : undefined;
}

function duasLetras(valor: string | undefined): string | undefined {
  const v = valor?.trim();
  return v && /^[A-Za-z]{2}$/.test(v) ? v : undefined;
}

function grau(valor: string | undefined, max: number): number | undefined {
  const v = valor?.trim();
  if (!v || !/^-?\d{1,3}(\.\d+)?$/.test(v)) return undefined;
  const n = Number(v);
  return Math.abs(n) <= max ? n : undefined;
}

/** Localização que o Cloudflare calculou. `XX` é desconhecido; `T1` (Tor) já cai por não ser duas letras. */
function geoDoCloudflare(h: IncomingHttpHeaders): GeoDoRequest {
  const pais = duasLetras(texto(h, "cf-ipcountry"));
  return {
    geoCountry: pais?.toUpperCase() === "XX" ? undefined : pais,
    geoRegion: curto(texto(h, "cf-region"), 64),
    geoRegionCode: curto(texto(h, "cf-region-code"), 8),
    geoCity: curto(texto(h, "cf-ipcity"), 128),
    geoContinent: duasLetras(texto(h, "cf-ipcontinent")),
    geoLat: grau(texto(h, "cf-iplatitude"), 90),
    geoLon: grau(texto(h, "cf-iplongitude"), 180),
    geoPostalCode: curto(texto(h, "cf-postal-code"), 16),
    geoTimezone: curto(texto(h, "cf-timezone"), 64),
  };
}

export function lerRequest(request: IncomingMessage): DadosDoRequest {
  const h = request.headers;
  const connIp = ipDaConexao(request);
  // Decisão: .specs/#81-seguranca-com-ip 01 §1 (olho-de-deus) — cabeçalho cf-* só vale se a conexão é do Cloudflare e
  // não é de um Worker.
  const cabecalhosValem = connIp !== undefined && ehDoCloudflare(connIp) && h["cf-worker"] === undefined;
  const visitante = cabecalhosValem ? normalizarIp(texto(h, "cf-connecting-ip")) : undefined;
  if (!visitante) return { clientIp: connIp, connIp };
  return { clientIp: visitante, connIp, ...geoDoCloudflare(h) };
}

/**
 * O `@vercel/otel` trata o primeiro span de um trace como raiz e, quando ele termina, chama `end()` nos que ainda estão
 * abertos no mesmo trace. Com o mesmo `traceparent` em dois requests simultâneos, o segundo terminaria sem status e
 * sumiria do registro. O HttpInstrumentation grava o status, ou o erro, antes de terminar o span: só esse `end()` vale.
 */
function terminaSoComDesfecho(span: Span): void {
  const lido = span as unknown as { attributes?: Record<string, unknown>; status?: { code?: SpanStatusCode } };
  const terminar = span.end.bind(span);
  span.end = (fim) => {
    const temStatus = lido.attributes?.["http.response.status_code"] ?? lido.attributes?.["http.status_code"];
    if (temStatus !== undefined || lido.status?.code === SpanStatusCode.ERROR) terminar(fim);
  };
}

/** `requestHook` do HttpInstrumentation: roda no span da linha de fora do request, com os cabeçalhos crus. */
export function godeyeRequestHook(span: Span, request: IncomingMessage | ClientRequest): void {
  if ((span as unknown as { kind?: SpanKind }).kind !== SpanKind.SERVER) return;
  if (!("headers" in request) || !("socket" in request)) return;

  const dados = lerRequest(request);
  // No próprio span, e não só no mapa por trace: dois requests podem ter o mesmo `traceparent`, e o mapa expira em 60 s.
  guardarNoSpan(span, dados);
  terminaSoComDesfecho(span);

  const { connIp: _soNaLinhaDeFora, ...paraAsEtapas } = dados;
  setTraceEnrichment(span.spanContext().traceId, {
    ...SEM_GEO,
    ...paraAsEtapas,
    userAgent: request.headers["user-agent"],
  });
}
