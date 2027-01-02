import { type Span } from "@opentelemetry/api";
import type { ClientRequest, IncomingMessage } from "node:http";
import { type DadosDoRequest } from "./request-data.js";
/** Tira espaço e porta, desfaz o IPv4 mapeado em IPv6. `undefined` para o que não é IP ou traz zona (`fe80::1%eth0`). */
export declare function normalizarIp(valor: string | undefined): string | undefined;
export declare function lerRequest(request: IncomingMessage): DadosDoRequest;
/** `requestHook` do HttpInstrumentation: roda no span da linha de fora do request, com os cabeçalhos crus. */
export declare function godeyeRequestHook(span: Span, request: IncomingMessage | ClientRequest): void;
