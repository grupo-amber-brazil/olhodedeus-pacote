// O que o requestHook descobriu sobre o request, guardado em atributos do próprio span até virar evento.
// Sem `node:net` aqui: o span-processor lê este módulo, e ele entra no bundle do Next.
import type { Span } from "@opentelemetry/api";
import type { ReadableSpan } from "@opentelemetry/sdk-trace-base";

import type { GeoDoRequest } from "./user-context.js";

export interface DadosDoRequest extends GeoDoRequest {
  clientIp?: string;
  /** Quem abriu a conexão com o balanceador. Só a linha de fora o leva: é o sinal de que `clientIp` não é forjável. */
  connIp?: string;
}

const PREFIXO = "godeye.request.";
const MARCA = "godeye.request";

export function guardarNoSpan(span: Span, dados: DadosDoRequest): void {
  span.setAttribute(MARCA, true);
  for (const [campo, valor] of Object.entries(dados)) {
    if (valor !== undefined) span.setAttribute(PREFIXO + campo, valor);
  }
}

/** `undefined` quando o hook não rodou neste span (etapa interna do Next). */
export function lerDoSpan(span: ReadableSpan): DadosDoRequest | undefined {
  if (span.attributes[MARCA] !== true) return undefined;
  const dados: Record<string, unknown> = {};
  for (const [chave, valor] of Object.entries(span.attributes)) {
    if (chave.startsWith(PREFIXO)) dados[chave.slice(PREFIXO.length)] = valor;
  }
  return dados as DadosDoRequest;
}
